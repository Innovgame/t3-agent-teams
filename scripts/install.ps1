#Requires -Version 5.1

[CmdletBinding()]
param(
    [string]$Source,
    [string[]]$Targets = @('gemini', 'claude', 'codex', 'agents'),
    [ValidateSet('Auto', 'Link', 'Copy')]
    [string]$Mode = 'Auto',
    [switch]$Force,
    [switch]$DryRun,
    [string[]]$Destination,
    [switch]$SkipCodeGraph
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-Entry([string]$Path) {
    try {
        Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    }
    catch [System.Management.Automation.ItemNotFoundException] {
        return $null
    }
}

function Resolve-DirectoryPath([string]$Path, [int]$LinkDepth = 0) {
    if ($LinkDepth -ge 40) { throw "Too many directory links while resolving '$Path'." }

    $parentPath = [IO.Path]::GetDirectoryName($Path)
    if (-not $parentPath) { return $Path }

    $physicalParent = Resolve-DirectoryPath $parentPath $LinkDepth
    $physicalPath = [IO.Path]::Combine($physicalParent, [IO.Path]::GetFileName($Path))
    $entry = Get-Entry $physicalPath
    if ($null -eq $entry) { return $physicalPath }
    if (-not [IO.Directory]::Exists($physicalPath)) {
        throw "Expected an accessible directory at '$physicalPath'."
    }
    if ($entry.LinkType -in @('Junction', 'SymbolicLink')) {
        $linkPath = [string](@($entry.Target)[0])
        if (-not $linkPath) { throw "Cannot read the target of '$physicalPath'." }
        $linkPath = [IO.Path]::GetFullPath([IO.Path]::Combine($physicalParent, $linkPath))
        return Resolve-DirectoryPath $linkPath ($LinkDepth + 1)
    }
    return $physicalPath
}

function Test-PathOverlap([string]$First, [string]$Second) {
    return $First -ieq $Second -or
        $First.StartsWith($Second.TrimEnd($separator) + $separator, $comparison) -or
        $Second.StartsWith($First.TrimEnd($separator) + $separator, $comparison)
}

function Get-Action([string]$Path, [string]$SourcePath, [string]$TargetMode) {
    $entry = Get-Entry $Path
    if ($null -eq $entry) { return 'Install' }

    $isLink = $entry.LinkType -in @('Junction', 'SymbolicLink')
    if ($TargetMode -eq 'Link' -and $isLink -and [IO.Directory]::Exists($Path)) {
        if ((Resolve-DirectoryPath $Path) -ieq $SourcePath) { return 'Linked' }
    }
    if (-not $isLink -and $entry -isnot [IO.DirectoryInfo]) { return 'FileConflict' }
    if ($Force) { return 'Replace' }
    return 'Conflict'
}

function Get-ConflictMessage([string]$Action, [string]$Path) {
    if ($Action -eq 'FileConflict') {
        return "A file already exists at '$Path'. Move it before installing."
    }
    return "'$Path' already exists. Use -Force to back it up before replacing it."
}

function Get-BackupRoot([string]$Parent) {
    $grandParent = [IO.Path]::GetDirectoryName($Parent)
    if ($grandParent) {
        $parentLeaf = [IO.Path]::GetFileName($Parent)
        $backupRoot = Join-Path $grandParent "$parentLeaf-backup"
    }
    else {
        $backupRoot = Join-Path $Parent '.agent-teams-backup'
    }
    if ((Resolve-DirectoryPath $backupRoot) -ine $backupRoot) {
        throw "Backup directory '$backupRoot' redirects outside its expected path."
    }
    if (Test-PathOverlap $backupRoot $sourcePath) {
        throw "Backup directory '$backupRoot' overlaps source '$sourcePath'."
    }
    foreach ($destination in $destinations) {
        if (Test-PathOverlap $backupRoot $destination) {
            throw "Backup directory '$backupRoot' overlaps install target '$destination'."
        }
    }
    return $backupRoot
}

function Get-BackupPath([string]$Root, [string]$Path) {
    $timestamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ', [Globalization.CultureInfo]::InvariantCulture)
    $leaf = [IO.Path]::GetFileName($Path)
    $backupBase = Join-Path $Root "$leaf.bak.$timestamp"
    $backupPath = $backupBase
    $suffix = 1
    while ($null -ne (Get-Entry $backupPath)) {
        $backupPath = "$backupBase.$suffix"
        $suffix++
    }
    return $backupPath
}

function Move-Entry([IO.FileSystemInfo]$Entry, [string]$Destination) {
    # Exact-path renames fail if a concurrent install has claimed the destination.
    if ($Entry -is [IO.DirectoryInfo]) {
        [IO.Directory]::Move($Entry.FullName, $Destination)
    }
    else {
        [IO.File]::Move($Entry.FullName, $Destination)
    }
}

function Assert-CopySource([IO.DirectoryInfo]$Directory) {
    if ($Directory.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Copy mode cannot use directory reparse point '$($Directory.FullName)' (junction or symlink)."
    }
    # Inspect each entry before enumerating its children, including on PowerShell 5.1.
    foreach ($child in $Directory.EnumerateDirectories()) {
        Assert-CopySource $child
    }
}

function Get-T3Destinations {
    $providerRoot = Join-Path $HOME '.t3/userdata/providers/antigravity'
    $configs = @(
        if ([IO.Directory]::Exists($providerRoot)) {
            foreach ($provider in Get-ChildItem -LiteralPath $providerRoot -Directory -Force) {
                $config = Join-Path $provider.FullName 'config'
                if ([IO.Directory]::Exists($config)) { $config }
            }
        }
    )
    if ($configs.Count -eq 0) { throw "No T3 Code Antigravity configs found under '$providerRoot'." }
    foreach ($config in $configs) { Join-Path $config 'skills/agent-teams' }
}

function Find-ToolPath([string]$Name) {
    $command = Get-Command -Name $Name -CommandType Application -TotalCount 1 -ErrorAction SilentlyContinue
    if ($null -eq $command) {
        $command = Get-Command -Name $Name -CommandType ExternalScript -TotalCount 1 -ErrorAction SilentlyContinue
    }
    if ($null -ne $command) { [string](@($command)[0].Source) }
}

function Install-CodeGraph([string]$TargetCsv) {
    $codeGraph = Find-ToolPath 'codegraph'
    if (-not $DryRun) { 'Skill installation succeeded.' }
    if (-not $codeGraph) {
        $npm = Find-ToolPath 'npm'
        if (-not $npm) {
            throw 'CodeGraph setup requires npm. Install Node.js with npm or rerun with -SkipCodeGraph.'
        }
    }
    if ($DryRun) {
        if ($codeGraph) { 'DRY RUN  CodeGraph is already on PATH.' }
        else { "DRY RUN  Run 'npm install -g @colbymchenry/codegraph'." }
        if ($TargetCsv) { "DRY RUN  Run 'codegraph install --target $TargetCsv --location global --yes'." }
        else { 'DRY RUN  No named targets selected for CodeGraph registration.' }
    }
    else {
        # Handle native exit codes explicitly on both Windows PowerShell and PowerShell 7.
        $PSNativeCommandUseErrorActionPreference = $false
        if (-not $codeGraph) {
            & $npm install -g '@colbymchenry/codegraph'
            if ($LASTEXITCODE -ne 0) {
                throw "CodeGraph npm install failed (exit $LASTEXITCODE). Check the npm output or rerun with -SkipCodeGraph."
            }
            $codeGraph = Find-ToolPath 'codegraph'
            if (-not $codeGraph) {
                $npmPrefix = & $npm prefix -g
                if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($npmPrefix)) {
                    throw 'Cannot resolve the npm global prefix. Check npm or rerun with -SkipCodeGraph.'
                }
                foreach ($shim in @('codegraph.cmd', 'codegraph.ps1', 'bin/codegraph')) {
                    $candidate = Join-Path $npmPrefix $shim
                    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
                        $codeGraph = $candidate
                        break
                    }
                }
                if (-not $codeGraph) {
                    throw 'Cannot find CodeGraph after installation. Check the npm global bin directory or rerun with -SkipCodeGraph.'
                }
                $codeGraphDirectory = Split-Path -LiteralPath $codeGraph
                "CodeGraph resolved to '$codeGraph'. Add '$codeGraphDirectory' to PATH for shell 'codegraph init' and T3 Code MCP launch."
            }
        }
        if ($TargetCsv) {
            & $codeGraph install --target $TargetCsv --location global --yes
            if ($LASTEXITCODE -ne 0) {
                $retryPath = $codeGraph.Replace("'", "''")
                'Retry CodeGraph registration with this command.'
                "& '$retryPath' install --target $TargetCsv --location global --yes"
                throw "CodeGraph agent registration failed (exit $LASTEXITCODE). Skill installation already succeeded."
            }
        }
    }
    'Register "codegraph serve --mcp --no-telemetry" in T3 Code MCP settings (t3_mcp_server_update). Run "codegraph init" in each project.'
}

if (-not $PSBoundParameters.ContainsKey('Source')) {
    $Source = Join-Path $PSScriptRoot '../skills/agent-teams'
}

$sourceItem = Get-Entry $Source
if ($sourceItem -isnot [IO.DirectoryInfo] -or -not [IO.Directory]::Exists($sourceItem.FullName)) {
    throw "Source directory '$Source' does not exist."
}
$sourcePath = Resolve-DirectoryPath $sourceItem.FullName
if (-not [IO.File]::Exists([IO.Path]::Combine($sourcePath, 'SKILL.md'))) {
    throw "Source directory '$sourcePath' must contain SKILL.md."
}

$skillRoots = @{
    gemini = '.gemini/config/skills'
    claude = '.claude/skills'
    codex = '.codex/skills'
    agents = '.agents/skills'
}
$namedTargets = [Collections.Generic.List[string]]::new()
$requests = @(
    if ($PSBoundParameters.ContainsKey('Targets') -or -not $PSBoundParameters.ContainsKey('Destination')) {
        foreach ($targetName in ($Targets -split ',')) {
            $targetName = $targetName.Trim().ToLowerInvariant()
            $namedTargets.Add($targetName)
            $targetMode = $Mode
            if ($Mode -eq 'Auto') {
                $targetMode = if ($targetName -in @('gemini', 't3-antigravity')) { 'Copy' } else { 'Link' }
            }
            if ($targetName -eq 't3-antigravity') {
                foreach ($path in Get-T3Destinations) {
                    [pscustomobject]@{ Path = $path; TargetMode = $targetMode }
                }
            }
            elseif ($skillRoots.ContainsKey($targetName)) {
                $path = Join-Path $HOME ($skillRoots[$targetName] + '/agent-teams')
                [pscustomobject]@{ Path = $path; TargetMode = $targetMode }
            }
            else {
                throw "Unknown target '$targetName'. Choose gemini, claude, codex, agents, or t3-antigravity."
            }
        }
    }
    $targetMode = if ($Mode -eq 'Auto') { 'Link' } else { $Mode }
    foreach ($path in $Destination) {
        [pscustomobject]@{ Path = $path; TargetMode = $targetMode }
    }
)
if ($requests.Count -eq 0) { throw 'Select at least one install target or destination.' }

if ($Mode -eq 'Link' -and ('gemini' -in $namedTargets -or 't3-antigravity' -in $namedTargets)) {
    Write-Warning 'Antigravity on Windows skips junction directories under config/skills/. Use -Mode Auto or -Mode Copy for Antigravity targets.'
}

$separator = [IO.Path]::DirectorySeparatorChar
$separators = [char[]]@($separator, [IO.Path]::AltDirectorySeparatorChar)
$comparison = [StringComparison]::OrdinalIgnoreCase
$destinations = [Collections.Generic.List[string]]::new()
$plansByPath = [Collections.Generic.Dictionary[string, object]]::new([StringComparer]::OrdinalIgnoreCase)
$planList = [Collections.Generic.List[object]]::new()
foreach ($request in $requests) {
    $requestedPath = $request.Path
    if ([string]::IsNullOrWhiteSpace($requestedPath)) { throw 'Pass a non-empty install destination.' }
    $providerInfo = $null
    $driveInfo = $null
    $absolutePath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath(
        $requestedPath, [ref]$providerInfo, [ref]$driveInfo)
    if ($providerInfo.Name -ne 'FileSystem') { throw "Expected a filesystem path at '$requestedPath'." }
    $pathRoot = [IO.Path]::GetPathRoot($absolutePath)
    $absolutePath = $absolutePath.TrimEnd($separators)
    if ($absolutePath -ieq $pathRoot.TrimEnd($separators)) {
        throw "Cannot use a filesystem root as an install target ('$requestedPath')."
    }
    $parent = Resolve-DirectoryPath ([IO.Path]::GetDirectoryName($absolutePath))
    $destinationPath = [IO.Path]::Combine($parent, [IO.Path]::GetFileName($absolutePath))
    if ($plansByPath.ContainsKey($destinationPath)) {
        if ($request.TargetMode -eq 'Copy' -and $plansByPath[$destinationPath].TargetMode -ne 'Copy') {
            $plansByPath[$destinationPath].TargetMode = 'Copy'
        }
        continue
    }
    if (Test-PathOverlap $sourcePath $destinationPath) {
        throw "Source '$sourcePath' overlaps install target '$destinationPath'. Use a separate source directory."
    }
    foreach ($otherDestination in $destinations) {
        if (Test-PathOverlap $destinationPath $otherDestination) {
            throw "Install targets '$otherDestination' and '$destinationPath' overlap. Select them separately."
        }
    }
    $destinations.Add($destinationPath)
    $plan = [pscustomobject]@{
        Parent = $parent
        Path = $destinationPath
        TargetMode = $request.TargetMode
        Action = $null
    }
    $plansByPath[$destinationPath] = $plan
    $planList.Add($plan)
}
foreach ($plan in $planList) {
    $plan.Action = Get-Action $plan.Path $sourcePath $plan.TargetMode
}
$plans = @($planList)
if ('Copy' -in $plans.TargetMode) { Assert-CopySource $sourceItem }

$conflicts = @($plans | Where-Object { $_.Action -in @('Conflict', 'FileConflict') })
if ($conflicts.Count -gt 0) {
    foreach ($plan in $conflicts) {
        $message = Get-ConflictMessage $plan.Action $plan.Path
        if ($DryRun) { Write-Warning "DRY RUN  Blocked. $message" }
        else { Write-Warning $message }
    }
    throw 'Resolve the install target conflicts or select a different set of targets.'
}

foreach ($plan in $plans) {
    if ($plan.Action -eq 'Replace') { Get-BackupRoot $plan.Parent | Out-Null }
}

foreach ($plan in $plans) {
    if ($plan.Action -eq 'Linked') {
        "Already linked '$($plan.Path)' -> '$sourcePath'."
        continue
    }
    if ($DryRun) {
        if (-not [IO.Directory]::Exists($plan.Parent)) { "DRY RUN  Create parent '$($plan.Parent)'." }
        if ($plan.Action -eq 'Replace') {
            $backupRoot = Get-BackupRoot $plan.Parent
            "DRY RUN  Move '$($plan.Path)' to '$(Get-BackupPath $backupRoot $plan.Path)'."
        }
        $operation = if ($plan.TargetMode -eq 'Link') { 'Create junction' } else { 'Copy skill to' }
        "DRY RUN  $operation '$($plan.Path)' from '$sourcePath'."
        continue
    }

    $destinationPath = $plan.Path
    [IO.Directory]::CreateDirectory($plan.Parent) | Out-Null
    $stagingPath = [IO.Path]::Combine($plan.Parent, ".agent-teams.stage.$([guid]::NewGuid().ToString('N'))")
    if ([IO.Path]::GetDirectoryName($stagingPath) -ine $plan.Parent) {
        throw "Staging directory must be inside '$($plan.Parent)'."
    }

    [IO.Directory]::CreateDirectory($stagingPath) | Out-Null
    $candidate = [IO.Path]::Combine($stagingPath, 'agent-teams')
    $backupPath = $null
    try {
        if ($plan.TargetMode -eq 'Link') {
            $junctionTarget = $sourcePath
            if ($PSVersionTable.PSEdition -eq 'Desktop') {
                # Windows PowerShell expands wildcards in the junction target.
                $junctionTarget = [Management.Automation.WildcardPattern]::Escape($sourcePath)
            }
            New-Item -ItemType Junction -Path $candidate -Target $junctionTarget | Out-Null
        }
        else {
            Copy-Item -LiteralPath $sourcePath -Destination $candidate -Recurse -Force
        }

        $action = Get-Action $destinationPath $sourcePath $plan.TargetMode
        if ($action -eq 'Linked') {
            "Already linked '$destinationPath' -> '$sourcePath'."
            continue
        }
        if ($action -in @('Conflict', 'FileConflict')) { throw (Get-ConflictMessage $action $destinationPath) }
        if ($action -eq 'Replace') {
            $backupRoot = Get-BackupRoot $plan.Parent
            $backup = Get-BackupPath $backupRoot $destinationPath
            [IO.Directory]::CreateDirectory($backupRoot) | Out-Null
            Move-Entry (Get-Entry $destinationPath) $backup
            $backupPath = $backup
            "Moved '$destinationPath' to '$backupPath'."
        }
        [IO.Directory]::Move($candidate, $destinationPath)
        if ($plan.TargetMode -eq 'Link') { "Linked '$destinationPath' -> '$sourcePath'." }
        else { "Copied '$sourcePath' to '$destinationPath'." }
    }
    catch {
        if ($backupPath -and $null -eq (Get-Entry $destinationPath)) {
            Move-Entry (Get-Entry $backupPath) $destinationPath
        }
        throw
    }
    finally {
        if ($plan.TargetMode -eq 'Link' -and $null -ne (Get-Entry $candidate)) {
            [IO.Directory]::Delete($candidate)
        }
        [IO.Directory]::Delete($stagingPath, $true)
    }
}

if (-not $SkipCodeGraph) {
    $codeGraphTargets = switch ($namedTargets) {
        { $_ -in @('claude', 'codex', 'gemini') } { $_ }
        't3-antigravity' { 'antigravity' }
    }
    Install-CodeGraph (($codeGraphTargets | Select-Object -Unique) -join ',')
}
