#Requires -Version 5.1

<#
.SYNOPSIS
Prepare or check a CodeGraph index.
.PARAMETER ReadOnly
Check an existing index without updating Git excludes, initializing or syncing.
.PARAMETER TimeoutSec
Positive seconds per invocation. Defaults to 120 for init/sync and 30 for status.
#>
[CmdletBinding()]
param(
    [string]$RepoPath = '.',
    [switch]$Sync,
    [switch]$DryRun,
    [switch]$ReadOnly,
    # Validate before conversion. PowerShell rounds fractions for [int] parameters
    # and exits 1 on binding errors before the script can report usage errors.
    $TimeoutSec = 0
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($ReadOnly -and $Sync) {
    [Console]::Error.WriteLine('ensure-codegraph.ps1: -ReadOnly and -Sync are mutually exclusive.')
    exit 2
}
[int]$TimeoutSec = 0
if ($PSBoundParameters.ContainsKey('TimeoutSec')) {
    $value = [string]$PSBoundParameters['TimeoutSec']
    if ($value -notmatch '^[1-9][0-9]*\z' -or -not [int]::TryParse($value, [ref]$TimeoutSec)) {
        [Console]::Error.WriteLine('ensure-codegraph.ps1: -TimeoutSec requires a positive integer.')
        exit 2
    }
}

function Find-ToolPath([string]$Name) {
    $command = Get-Command -Name $Name -CommandType Application -TotalCount 1 -ErrorAction SilentlyContinue
    if ($null -eq $command) {
        $command = Get-Command -Name $Name -CommandType ExternalScript -TotalCount 1 -ErrorAction SilentlyContinue
    }
    if ($null -ne $command) { [string](@($command)[0].Source) }
}

function Format-Win32Arg([string]$Arg) {
    if ($null -eq $Arg -or $Arg.Length -eq 0) { return '""' }
    if ($Arg -notmatch '[\s"]') { return $Arg }
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('"')
    $backslashes = 0
    foreach ($ch in $Arg.ToCharArray()) {
        if ($ch -eq '\') {
            $backslashes++
        }
        elseif ($ch -eq '"') {
            [void]$sb.Append('\', $backslashes * 2 + 1)
            [void]$sb.Append('"')
            $backslashes = 0
        }
        else {
            if ($backslashes -gt 0) {
                [void]$sb.Append('\', $backslashes)
                $backslashes = 0
            }
            [void]$sb.Append($ch)
        }
    }
    if ($backslashes -gt 0) {
        [void]$sb.Append('\', $backslashes * 2)
    }
    [void]$sb.Append('"')
    return $sb.ToString()
}

function Format-CmdArg([string]$Arg) {
    if ($null -eq $Arg -or $Arg.Length -eq 0) { return '""' }
    if ($Arg -notmatch '[\s"&|^<>()%]') { return $Arg }
    return Format-Win32Arg $Arg
}

$captureJobsAvailable = [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT

function New-CaptureJob {
    if (-not $script:captureJobsAvailable) { return }
    try {
        if (-not ('CodeGraphCaptureJob' -as [type])) {
            Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

public sealed class CodeGraphCaptureJob : IDisposable {
    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits {
        public long ProcessTime, JobTime;
        public uint LimitFlags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits {
        public BasicLimits Basic;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32.dll", ExactSpelling = true)]
    static extern IntPtr CreateJobObjectW(IntPtr attributes, IntPtr name);
    [DllImport("kernel32.dll")]
    static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimits info, int size);
    [DllImport("kernel32.dll")]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")]
    static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    IntPtr job;

    public CodeGraphCaptureJob() {
        const int JobObjectExtendedLimitInformation = 9;
        const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
        var limits = new ExtendedLimits();
        limits.Basic.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
        if (job != IntPtr.Zero && !SetInformationJobObject(job, JobObjectExtendedLimitInformation,
                ref limits, Marshal.SizeOf(limits))) Dispose();
    }

    // Keep Start and assignment together, without a PowerShell pipeline in between.
    public void Start(Process process) {
        process.Start();
        if (job == IntPtr.Zero) return;
        try {
            if (AssignProcessToJobObject(job, process.Handle)) return;
        } catch (InvalidOperationException) { } // Already gone.
        Dispose(); // A host job may forbid nested jobs.
    }

    public void Terminate() {
        if (job != IntPtr.Zero) TerminateJobObject(job, 1);
        Dispose();
    }

    public void Dispose() {
        if (job != IntPtr.Zero) CloseHandle(job);
        job = IntPtr.Zero;
    }
}
'@
        }
        return [CodeGraphCaptureJob]::new()
    }
    catch {
        # Constrained hosts can disable Add-Type. Keep the existing tree fallback.
        $script:captureJobsAvailable = $false
    }
}

function Stop-ProcessTree([Diagnostics.Process]$Process) {
    try {
        $Process.Kill($true)
        return
    }
    catch {
        # Windows PowerShell 5.1 lacks Kill(entireProcessTree).
        if ($Process.HasExited) { return }
    }
    $killer = [Diagnostics.Process]::new()
    try {
        $killer.StartInfo.FileName = Join-Path ([Environment]::SystemDirectory) 'taskkill.exe'
        $killer.StartInfo.Arguments = "/T /F /PID $($Process.Id)"
        $killer.StartInfo.UseShellExecute = $false
        $killer.StartInfo.CreateNoWindow = $true
        $killer.StartInfo.RedirectStandardOutput = $true
        $killer.StartInfo.RedirectStandardError = $true
        [void]$killer.Start()
        if (-not $killer.WaitForExit(2000)) { $killer.Kill() }
    }
    catch { } # Fall back to terminating the direct child.
    finally { $killer.Dispose() }
    if (-not $Process.HasExited) {
        try { $Process.Kill() } catch [InvalidOperationException] { }
    }
}

function Invoke-ProcessCapture(
    [string]$FilePath,
    [string[]]$Arguments,
    [string]$WorkingDirectory = $null,
    [hashtable]$EnvOverrides = $null,
    [int]$TimeoutSec = 120
) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $ext = [IO.Path]::GetExtension($FilePath).ToLowerInvariant()
    if ($ext -in @('.cmd', '.bat')) {
        $psi.FileName = 'cmd.exe'
        $innerParts = [Collections.Generic.List[string]]::new()
        $innerParts.Add((Format-Win32Arg $FilePath))
        foreach ($arg in $Arguments) { $innerParts.Add((Format-CmdArg $arg)) }
        $innerCommand = $innerParts -join ' '
        # Outer quotes keep cmd.exe /c from splitting executable paths containing '&' or spaces.
        $psi.Arguments = '/d /c "' + $innerCommand + '"'
    }
    elseif ($ext -eq '.ps1') {
        $psi.FileName = if ($PSVersionTable.PSEdition -eq 'Core') { 'pwsh' } else { 'powershell.exe' }
        $psArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $FilePath) + $Arguments
        $psi.Arguments = ($psArgs | ForEach-Object { Format-Win32Arg $_ }) -join ' '
    }
    else {
        $psi.FileName = $FilePath
        $psi.Arguments = ($Arguments | ForEach-Object { Format-Win32Arg $_ }) -join ' '
    }
    if ($WorkingDirectory) { $psi.WorkingDirectory = $WorkingDirectory }
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
    $psi.CreateNoWindow = $true
    if ($EnvOverrides) {
        foreach ($k in $EnvOverrides.Keys) {
            $val = $EnvOverrides[$k]
            if ($null -eq $val) {
                $psi.EnvironmentVariables.Remove($k)
            }
            else {
                $psi.EnvironmentVariables[$k] = [string]$val
            }
        }
    }

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    $timedOut = $false
    $job = New-CaptureJob
    try {
        if ($null -ne $job) { $job.Start($proc) }
        else { [void]$proc.Start() }
        $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
        $stderrTask = $proc.StandardError.ReadToEndAsync()
        # WaitForExit takes signed 32-bit milliseconds.
        $remaining = [long]$TimeoutSec * 1000
        do {
            $wait = [int][Math]::Min($remaining, [long][int]::MaxValue)
            $exited = $proc.WaitForExit($wait)
            $remaining -= $wait
        } while (-not $exited -and $remaining -gt 0)
        # A descendant may still hold an inherited pipe after its parent exits.
        $tasks = [Threading.Tasks.Task[]]@($stdoutTask, $stderrTask)
        $drained = $exited -and [Threading.Tasks.Task]::WaitAll($tasks, 2000)
        if (-not $drained) {
            $timedOut = $true
            if ($null -ne $job) { $job.Terminate() }
            Stop-ProcessTree $proc
            return [pscustomobject]@{ TimedOut = $true; ExitCode = -1; StdOut = ''; StdErr = '' }
        }
        return [pscustomobject]@{
            TimedOut = $false
            ExitCode = $proc.ExitCode
            StdOut   = $stdoutTask.Result.Trim()
            StdErr   = $stderrTask.Result.Trim()
        }
    }
    catch {
        return [pscustomobject]@{
            TimedOut = $timedOut
            ExitCode = -1
            StdOut   = ''
            StdErr   = $_.Exception.Message
        }
    }
    finally {
        if ($null -ne $job) { $job.Dispose() }
        $proc.Dispose()
    }
}

function Invoke-CodeGraph([string[]]$Arguments, [hashtable]$EnvOverrides = $null) {
    $stage = $Arguments[0]
    $seconds = if ($TimeoutSec) { $TimeoutSec } elseif ($stage -eq 'status') { 30 } else { 120 }
    $result = Invoke-ProcessCapture -FilePath $codeGraph -Arguments $Arguments -WorkingDirectory $root -EnvOverrides $EnvOverrides -TimeoutSec $seconds
    if ($result.TimedOut) {
        throw [TimeoutException]::new("CODEGRAPH=unavailable reason=timeout stage=$stage timeout=$seconds dir=$dataDirName root=$safeRoot exclude=$excludeState")
    }
    return $result
}

function Test-HasAncestorGit([string]$Directory) {
    $current = $Directory
    while ($current) {
        $dotGit = [IO.Path]::Combine($current, '.git')
        if ([IO.Directory]::Exists($dotGit) -or [IO.File]::Exists($dotGit)) {
            return $true
        }
        $parent = [IO.Path]::GetDirectoryName($current)
        if (-not $parent -or $parent -ieq $current) { break }
        $current = $parent
    }
    return $false
}

function Resolve-CodeGraphDirName([string]$ProjectRoot) {
    $raw = $env:CODEGRAPH_DIR
    if (-not [string]::IsNullOrWhiteSpace($raw)) {
        $trimmed = $raw.Trim()
        $invalid = ($trimmed -eq '.') -or
            $trimmed.Contains('..') -or
            $trimmed.Contains('/') -or
            $trimmed.Contains('\') -or
            [IO.Path]::IsPathRooted($trimmed)
        if (-not $invalid) { return $trimmed }
    }
    return '.codegraph'
}

function Format-GitIgnoreRootPattern([string]$DirName) {
    $escaped = [regex]::Replace($DirName, '([\\*?\[\]#!])', '\$1')
    return "/$escaped/"
}

function Test-IndexInitialized([string]$ProjectRoot, [string]$DataDirName) {
    $dbPath = [IO.Path]::Combine([IO.Path]::Combine($ProjectRoot, $DataDirName), 'codegraph.db')
    if (-not [IO.File]::Exists($dbPath)) { return $false }
    $info = New-Object System.IO.FileInfo($dbPath)
    return $info.Length -gt 0
}

function Test-GitIgnored([string]$GitPath, [string]$ProjectRoot, [string]$DataDirName) {
    foreach ($probe in @("$DataDirName/probe", "$DataDirName/.gitignore")) {
        $res = Invoke-ProcessCapture -FilePath $GitPath -Arguments @('-C', $ProjectRoot, 'check-ignore', '-q', '--no-index', '--', $probe)
        if ($res.ExitCode -ne 0) { return $false }
    }
    return $true
}

function Test-IndexTrackedInGit([string]$GitPath, [string]$ProjectRoot, [string]$DataDirName) {
    $res = Invoke-ProcessCapture -FilePath $GitPath -Arguments @('-C', $ProjectRoot, '-c', 'core.quotepath=false', 'ls-files', '--', $DataDirName)
    return ($res.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($res.StdOut))
}

function Ensure-GitLocalExclude([string]$ExcludePath, [string]$GitPath, [string]$ProjectRoot, [string]$DataDirName) {
    if ([IO.File]::Exists($ExcludePath)) {
        $entry = Get-Item -LiteralPath $ExcludePath -Force
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Refusing to modify symlinked exclude file '$ExcludePath'."
        }
    }
    if (Test-GitIgnored -GitPath $GitPath -ProjectRoot $ProjectRoot -DataDirName $DataDirName) {
        return 'existing'
    }
    $parent = [IO.Path]::GetDirectoryName($ExcludePath)
    if ($parent -and -not [IO.Directory]::Exists($parent)) {
        [IO.Directory]::CreateDirectory($parent) | Out-Null
    }
    $existing = if ([IO.File]::Exists($ExcludePath)) { [IO.File]::ReadAllText($ExcludePath) } else { '' }
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $prefix = if ($existing.Length -gt 0 -and -not $existing.EndsWith("`n")) { "`n" } else { '' }
    $pattern = Format-GitIgnoreRootPattern $DataDirName
    [IO.File]::AppendAllText($ExcludePath, ($prefix + "$pattern`n"), $utf8NoBom)
    if (-not (Test-GitIgnored -GitPath $GitPath -ProjectRoot $ProjectRoot -DataDirName $DataDirName)) {
        throw "Failed to verify Git ignore for '$DataDirName/' after updating '$ExcludePath'."
    }
    return 'added'
}

function Format-SingleLine([string]$Value) {
    if ($null -eq $Value) { return '' }
    return ($Value -replace "[\r\n]+", ' ').Trim()
}

if ([string]::IsNullOrWhiteSpace($RepoPath)) {
    throw 'RepoPath must not be empty.'
}

$resolvedInput = (Resolve-Path -LiteralPath $RepoPath -ErrorAction Stop).ProviderPath
if (-not [IO.Directory]::Exists($resolvedInput)) {
    throw "RepoPath '$RepoPath' must be an existing directory."
}
$pathRoot = [IO.Path]::GetPathRoot($resolvedInput)
if ($resolvedInput.Length -gt $pathRoot.Length) {
    $resolvedInput = $resolvedInput.TrimEnd('\', '/')
}

$root = $resolvedInput
$excludePath = $null
$git = Find-ToolPath 'git'
$hasAncestorGit = -not $ReadOnly -and (Test-HasAncestorGit $resolvedInput)

if ($git) {
    $worktree = Invoke-ProcessCapture -FilePath $git -Arguments @('-C', $resolvedInput, '-c', 'core.quotepath=false', 'rev-parse', '--is-inside-work-tree', '--show-toplevel')
    if ($worktree.ExitCode -eq 0 -and $worktree.StdOut -cmatch '\Atrue\r?\n([\s\S]+)\z') {
        $root = [IO.Path]::GetFullPath($Matches[1])
        if (-not $ReadOnly) {
            $excludeResult = Invoke-ProcessCapture -FilePath $git -Arguments @('-C', $root, '-c', 'core.quotepath=false', 'rev-parse', '--git-path', 'info/exclude')
            if ($excludeResult.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($excludeResult.StdOut)) {
                $rawExclude = $excludeResult.StdOut
                $excludePath = if ([IO.Path]::IsPathRooted($rawExclude)) {
                    [IO.Path]::GetFullPath($rawExclude)
                }
                else {
                    [IO.Path]::GetFullPath([IO.Path]::Combine($root, $rawExclude))
                }
            }
            else {
                "CODEGRAPH=unavailable reason=git_exclude_unresolved root=$(Format-SingleLine $root)"
                exit 0
            }
        }
    }
    elseif ($hasAncestorGit) {
        "CODEGRAPH=unavailable reason=git_exclude_unresolved root=$(Format-SingleLine $root)"
        exit 0
    }
}
elseif ($hasAncestorGit) {
    "CODEGRAPH=unavailable reason=git_not_found root=$(Format-SingleLine $root)"
    exit 0
}

$dataDirName = Resolve-CodeGraphDirName $root
$hasIndex = Test-IndexInitialized -ProjectRoot $root -DataDirName $dataDirName
$safeRoot = Format-SingleLine $root

if ($ReadOnly) {
    if ($DryRun) {
        $plannedAction = if ($hasIndex) { 'readonly' } else { 'missing_index_readonly' }
        "CODEGRAPH=dry-run action=$plannedAction dir=$dataDirName root=$safeRoot exclude=skipped"
        exit 0
    }
    if (-not $hasIndex) {
        "CODEGRAPH=unavailable reason=missing_index_readonly dir=$dataDirName root=$safeRoot exclude=skipped"
        exit 0
    }
}

$codeGraph = Find-ToolPath 'codegraph'
if (-not $codeGraph) {
    "CODEGRAPH=unavailable reason=cli_not_found root=$(Format-SingleLine $root)"
    exit 0
}

if ($excludePath -and (Test-IndexTrackedInGit -GitPath $git -ProjectRoot $root -DataDirName $dataDirName)) {
    "CODEGRAPH=unavailable reason=index_tracked_in_git dir=$dataDirName root=$safeRoot"
    exit 0
}

if ($DryRun) {
    $plannedExclude = if ($excludePath) { "ensure:$(Format-SingleLine $excludePath)" } else { 'skipped' }
    $plannedAction = if (-not $hasIndex) { 'init' } elseif ($Sync) { 'sync' } else { 'existing' }
    "CODEGRAPH=dry-run action=$plannedAction dir=$dataDirName root=$safeRoot exclude=$plannedExclude"
    exit 0
}

$excludeState = 'skipped'
if ($excludePath) {
    try {
        $excludeState = Ensure-GitLocalExclude -ExcludePath $excludePath -GitPath $git -ProjectRoot $root -DataDirName $dataDirName
    }
    catch {
        "CODEGRAPH=unavailable reason=exclude_write_failed root=$safeRoot detail=$(Format-SingleLine $_.Exception.Message)"
        exit 0
    }
}

# Prevent codegraph init --yes from installing Git hooks in watch-disabled environments.
$initEnv = @{
    CODEGRAPH_NO_WATCH    = $null
    CODEGRAPH_FORCE_WATCH = '1'
}

try {
    $action = 'existing'
    if ($ReadOnly) {
        $action = 'readonly'
    }
    elseif (-not $hasIndex) {
        $initResult = Invoke-CodeGraph -Arguments @('init', '--yes', '--local-only') -EnvOverrides $initEnv
        $combined = ($initResult.StdOut + "`n" + $initResult.StdErr)
        if ($initResult.ExitCode -ne 0 -and $combined -match "(?m)unknown option\s+'?--local-only'?(?:\s|$)") {
            $initResult = Invoke-CodeGraph -Arguments @('init', '--yes') -EnvOverrides $initEnv
        }
        if ($initResult.ExitCode -ne 0 -or -not (Test-IndexInitialized -ProjectRoot $root -DataDirName $dataDirName)) {
            "CODEGRAPH=unavailable reason=init_failed exit=$($initResult.ExitCode) dir=$dataDirName root=$safeRoot exclude=$excludeState"
            exit 0
        }
        $action = 'init'
    }
    elseif ($Sync) {
        $lockPattern = '(?i)could not acquire.*file lock|file lock|database is locked|SQLITE_BUSY'
        $retryMs = 1500
        if ($env:CODEGRAPH_SYNC_RETRY_MS -cmatch '\A[0-9]+\z') {
            $trimmedRetry = $env:CODEGRAPH_SYNC_RETRY_MS.TrimStart('0')
            $parsedRetry = 0
            if (-not $trimmedRetry) {
                $retryMs = 0
            }
            elseif ($trimmedRetry.Length -gt 4 -or -not [int]::TryParse($trimmedRetry, [ref]$parsedRetry)) {
                $retryMs = 5000
            }
            else {
                $retryMs = [Math]::Min(5000, $parsedRetry)
            }
        }
        $syncArgs = @('sync', '--quiet')
        $syncLocked = $false
        for ($attempt = 0; $attempt -le 2; $attempt++) {
            $syncResult = Invoke-CodeGraph -Arguments $syncArgs
            $combined = ($syncResult.StdOut + "`n" + $syncResult.StdErr)
            if ($syncResult.ExitCode -ne 0 -and $syncArgs.Length -gt 1 -and $combined -match "(?m)unknown option\s+'?--quiet'?(?:\s|$)") {
                $syncArgs = @('sync')
                $syncResult = Invoke-CodeGraph -Arguments $syncArgs
                $combined = ($syncResult.StdOut + "`n" + $syncResult.StdErr)
            }
            if ($syncResult.ExitCode -eq 0) {
                $syncLocked = $false
                break
            }
            $syncLocked = ($combined -match $lockPattern)
            if (-not $syncLocked -or $attempt -eq 2) { break }
            if ($retryMs -gt 0) { Start-Sleep -Milliseconds $retryMs }
        }
        if ($syncResult.ExitCode -ne 0) {
            $reason = if ($syncLocked) { 'sync_locked' } else { 'sync_failed' }
            "CODEGRAPH=unavailable reason=$reason exit=$($syncResult.ExitCode) dir=$dataDirName root=$safeRoot exclude=$excludeState"
            exit 0
        }
        $action = 'sync'
    }

    $statusResult = Invoke-CodeGraph -Arguments @('status')
}
catch [TimeoutException] {
    $_.Exception.Message
    exit 0
}
if ($statusResult.ExitCode -ne 0) {
    "CODEGRAPH=unavailable reason=status_failed exit=$($statusResult.ExitCode) action=$action dir=$dataDirName root=$safeRoot exclude=$excludeState"
    exit 0
}
$ansiCsiPattern = [char]27 + '\[[0-9:;<=>?]*[ -/]*[@-~]'
$statusText = $statusResult.StdOut -replace $ansiCsiPattern, ''
$statusText = $statusText -replace "`r`n?", "`n"
$projectMatch = [regex]::Match($statusText, '(?m)^[^\S\r\n]*Project:[^\S\r\n]*(.+?)[^\S\r\n]*$')
if ($projectMatch.Success) {
    $statusProject = [IO.Path]::GetFullPath($projectMatch.Groups[1].Value.Trim()).TrimEnd('\', '/')
    $expectedProject = $root.TrimEnd('\', '/')
    if ($statusProject -ine $expectedProject) {
        "CODEGRAPH=unavailable reason=status_project_mismatch action=$action dir=$dataDirName root=$safeRoot exclude=$excludeState"
        exit 0
    }
}
$filesMatch = [regex]::Match($statusText, '(?m)^[^\S\r\n]*Files:[^\S\r\n]+((?:[0-9]{1,3}(?<sep>[,._ \u00A0\u202F])[0-9]{3}(?:\k<sep>[0-9]{3})*|[0-9]+))[^\S\r\n]*$')
if (-not $filesMatch.Success) {
    "CODEGRAPH=unavailable reason=status_unverified action=$action dir=$dataDirName root=$safeRoot exclude=$excludeState"
    exit 0
}
$indexedFilesText = $filesMatch.Groups[1].Value -replace '[^0-9]', ''
if ($indexedFilesText -match '^0+$') {
    "CODEGRAPH=unavailable reason=no_indexed_files action=$action dir=$dataDirName root=$safeRoot exclude=$excludeState"
    exit 0
}

"CODEGRAPH=ready action=$action dir=$dataDirName root=$safeRoot exclude=$excludeState"
exit 0
