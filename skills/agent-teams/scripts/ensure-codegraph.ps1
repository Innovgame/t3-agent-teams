#Requires -Version 5.1

[CmdletBinding()]
param(
    [string]$RepoPath = '.',
    [switch]$Sync,
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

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

function Invoke-ProcessCapture(
    [string]$FilePath,
    [string[]]$Arguments,
    [string]$WorkingDirectory = $null,
    [hashtable]$EnvOverrides = $null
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
    try {
        [void]$proc.Start()
        $stderrTask = $proc.StandardError.ReadToEndAsync()
        $stdout = $proc.StandardOutput.ReadToEnd()
        $proc.WaitForExit()
        $stderr = $stderrTask.GetAwaiter().GetResult()
        return [pscustomobject]@{
            ExitCode = $proc.ExitCode
            StdOut   = $stdout.Trim()
            StdErr   = $stderr.Trim()
        }
    }
    catch {
        return [pscustomobject]@{
            ExitCode = -1
            StdOut   = ''
            StdErr   = $_.Exception.Message
        }
    }
    finally {
        $proc.Dispose()
    }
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
$hasAncestorGit = Test-HasAncestorGit $resolvedInput

if ($git) {
    $insideCheck = Invoke-ProcessCapture -FilePath $git -Arguments @('-C', $resolvedInput, '-c', 'core.quotepath=false', 'rev-parse', '--is-inside-work-tree')
    if ($insideCheck.ExitCode -eq 0 -and $insideCheck.StdOut -eq 'true') {
        $topResult = Invoke-ProcessCapture -FilePath $git -Arguments @('-C', $resolvedInput, '-c', 'core.quotepath=false', 'rev-parse', '--show-toplevel')
        if ($topResult.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($topResult.StdOut)) {
            $root = [IO.Path]::GetFullPath($topResult.StdOut)
        }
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
    elseif ($hasAncestorGit) {
        "CODEGRAPH=unavailable reason=git_exclude_unresolved root=$(Format-SingleLine $root)"
        exit 0
    }
}
elseif ($hasAncestorGit) {
    "CODEGRAPH=unavailable reason=git_not_found root=$(Format-SingleLine $root)"
    exit 0
}

$codeGraph = Find-ToolPath 'codegraph'
if (-not $codeGraph) {
    "CODEGRAPH=unavailable reason=cli_not_found root=$(Format-SingleLine $root)"
    exit 0
}

$dataDirName = Resolve-CodeGraphDirName $root
$hasIndex = Test-IndexInitialized -ProjectRoot $root -DataDirName $dataDirName
$safeRoot = Format-SingleLine $root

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

$action = 'existing'
if (-not $hasIndex) {
    $initResult = Invoke-ProcessCapture -FilePath $codeGraph -Arguments @('init', '--yes', '--local-only') -WorkingDirectory $root -EnvOverrides $initEnv
    $combined = ($initResult.StdOut + "`n" + $initResult.StdErr)
    if ($initResult.ExitCode -ne 0 -and $combined -match "(?m)unknown option\s+'?--local-only'?(?:\s|$)") {
        $initResult = Invoke-ProcessCapture -FilePath $codeGraph -Arguments @('init', '--yes') -WorkingDirectory $root -EnvOverrides $initEnv
    }
    if ($initResult.ExitCode -ne 0 -or -not (Test-IndexInitialized -ProjectRoot $root -DataDirName $dataDirName)) {
        "CODEGRAPH=unavailable reason=init_failed exit=$($initResult.ExitCode) dir=$dataDirName root=$safeRoot exclude=$excludeState"
        exit 0
    }
    $action = 'init'
}
elseif ($Sync) {
    $syncResult = Invoke-ProcessCapture -FilePath $codeGraph -Arguments @('sync', '--quiet') -WorkingDirectory $root
    $combined = ($syncResult.StdOut + "`n" + $syncResult.StdErr)
    if ($syncResult.ExitCode -ne 0 -and $combined -match "(?m)unknown option\s+'?--quiet'?(?:\s|$)") {
        $syncResult = Invoke-ProcessCapture -FilePath $codeGraph -Arguments @('sync') -WorkingDirectory $root
    }
    if ($syncResult.ExitCode -ne 0) {
        "CODEGRAPH=unavailable reason=sync_failed exit=$($syncResult.ExitCode) dir=$dataDirName root=$safeRoot exclude=$excludeState"
        exit 0
    }
    $action = 'sync'
}

$statusResult = Invoke-ProcessCapture -FilePath $codeGraph -Arguments @('status') -WorkingDirectory $root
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
