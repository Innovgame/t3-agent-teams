#Requires -Version 5.1

<#
.SYNOPSIS
Install the agent-teams skill for named targets or custom destinations.
.PARAMETER InstallRoutingRules
Opt in to global T3 Code routing rules for Codex, Claude and Gemini (including
t3-antigravity). Works with -SkipCodeGraph. Use -DryRun to preview changes.
#>
[CmdletBinding()]
param(
    [string]$Source,
    [string[]]$Targets = @('gemini', 'claude', 'codex', 'agents'),
    [ValidateSet('Auto', 'Link', 'Copy')]
    [string]$Mode = 'Auto',
    [switch]$Force,
    [switch]$DryRun,
    [string[]]$Destination,
    [switch]$SkipCodeGraph,
    [switch]$InitConfig,
    [switch]$InstallRoutingRules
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

# Expand existing 8.3 names without replacing a link's own name with its target.
function Resolve-LogicalPath([string]$Path) {
    $parentPath = [IO.Path]::GetDirectoryName($Path)
    if (-not $parentPath) { return $Path }

    $parent = Resolve-LogicalPath $parentPath
    $leaf = [IO.Path]::GetFileName($Path)
    if (-not $leaf) { return $parent }
    $entry = Get-Entry ([IO.Path]::Combine($parent, $leaf))
    if ($null -ne $entry) { $leaf = $entry.Name }
    return [IO.Path]::Combine($parent, $leaf)
}

function Resolve-DirectoryPath([string]$Path, [int]$LinkDepth = 0, [switch]$CheckOverlap) {
    if ($LinkDepth -ge 40) { throw "Too many directory links while resolving '$Path'." }

    $parentPath = [IO.Path]::GetDirectoryName($Path)
    if (-not $parentPath) { return $Path }

    $physicalParent = Resolve-DirectoryPath $parentPath $LinkDepth -CheckOverlap:$CheckOverlap
    $leaf = [IO.Path]::GetFileName($Path)
    if (-not $leaf) { return $physicalParent }
    $physicalPath = [IO.Path]::Combine($physicalParent, $leaf)
    $entry = Get-Entry $physicalPath
    if ($null -ne $entry) { $physicalPath = [IO.Path]::Combine($physicalParent, $entry.Name) }
    # Check the directory entry before following a junction or symlink.
    if ($CheckOverlap -and $ruleProtectedPaths.Contains($physicalPath)) {
        throw "Routing rule directory '$physicalPath' overlaps source or install target."
    }
    if ($null -eq $entry) { return $physicalPath }
    if (-not [IO.Directory]::Exists($physicalPath)) {
        throw "Expected an accessible directory at '$physicalPath'."
    }
    if ($entry.LinkType -in @('Junction', 'SymbolicLink')) {
        $linkPath = [string](@($entry.Target)[0])
        if (-not $linkPath) { throw "Cannot read the target of '$physicalPath'." }
        $linkPath = [IO.Path]::GetFullPath([IO.Path]::Combine($physicalParent, $linkPath))
        return Resolve-DirectoryPath $linkPath ($LinkDepth + 1) -CheckOverlap:$CheckOverlap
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

function Get-HostDirectory([string]$Target) {
    $custom = switch ($Target) {
        'codex' { $env:CODEX_HOME }
        'claude' { $env:CLAUDE_CONFIG_DIR }
    }
    if ([string]::IsNullOrWhiteSpace($custom)) { return Resolve-LogicalPath (Join-Path $HOME ".$Target") }
    return Resolve-LogicalPath ($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($custom.Trim()))
}

function Get-GlobalRuleFiles([string[]]$TargetNames, [switch]$Routing) {
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($name in $TargetNames) {
        $path = switch ($name) {
            { $_ -in @('gemini', 'antigravity', 't3-antigravity') } { Join-Path $HOME '.gemini/GEMINI.md' }
            'claude' { Join-Path (Get-HostDirectory 'claude') 'CLAUDE.md' }
            'codex' { Join-Path (Get-HostDirectory 'codex') 'AGENTS.md' }
        }
        if (-not $path) { continue }
        if ($Routing) { $path = Resolve-RuleFileTarget $path -CheckOverlap }
        if ($seen.Add($path)) { $path }
    }
}

function Assert-RulePathDisjoint([string]$Path) {
    if ($InitConfig -and ((Test-PathOverlap $Path $configPath) -or
        (Test-PathOverlap $Path $physicalConfigPath))) {
        throw "Routing rule file '$Path' overlaps user config '$configPath'."
    }
    foreach ($protected in $ruleProtectedPaths) {
        if (Test-PathOverlap $Path $protected) {
            throw "Routing rule file '$Path' overlaps source or install target '$protected'."
        }
    }
}

function Resolve-RuleFileTarget([string]$Path, [int]$Depth = 0, [switch]$CheckOverlap) {
    if ($Depth -ge 40) { throw "Too many symlink hops while resolving '$Path'." }
    $Path = Resolve-LogicalPath ([IO.Path]::GetFullPath($Path))
    $parent = [IO.Path]::GetDirectoryName($Path)
    if ($CheckOverlap) {
        Assert-RulePathDisjoint $Path
        $parent = Resolve-DirectoryPath $parent -CheckOverlap
        $Path = [IO.Path]::Combine($parent, [IO.Path]::GetFileName($Path))
        Assert-RulePathDisjoint $Path
    }
    $entry = Get-Entry $Path
    if ($null -eq $entry) { return $Path }
    if ($entry.LinkType -eq 'SymbolicLink') {
        $target = [string](@($entry.Target)[0])
        if (-not $target) { throw "Cannot read the target of '$Path'." }
        $next = [IO.Path]::GetFullPath([IO.Path]::Combine($parent, $target))
        return Resolve-RuleFileTarget $next ($Depth + 1) -CheckOverlap:$CheckOverlap
    }
    return $Path
}

function Write-RuleFile([string]$WriteTarget, [string]$Updated, [Text.Encoding]$Encoding, [switch]$Create, [byte[]]$ExpectedBytes) {
    if ($Create) {
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($WriteTarget))
    }
    $parent = [IO.Path]::GetDirectoryName($WriteTarget)
    $tempFile = [IO.Path]::Combine($parent, ".$([IO.Path]::GetFileName($WriteTarget)).tmp.$([guid]::NewGuid().ToString('N'))")
    try {
        [IO.File]::WriteAllText($tempFile, $Updated, $Encoding)
        if ($PSBoundParameters.ContainsKey('ExpectedBytes')) {
            $entry = Get-Entry $WriteTarget
            if (($Create -and $null -ne $entry) -or
                (-not $Create -and ($null -eq $entry -or $entry.PSIsContainer -or $entry.LinkType -eq 'SymbolicLink' -or
                    -not [Linq.Enumerable]::SequenceEqual($ExpectedBytes, [IO.File]::ReadAllBytes($WriteTarget))))) {
                throw "Routing rule file changed since preflight at '$WriteTarget'."
            }
        }
        if ($Create) { [IO.File]::Move($tempFile, $WriteTarget) }
        else { [IO.File]::Replace($tempFile, $WriteTarget, [NullString]::Value) }
    }
    catch {
        if ([IO.File]::Exists($tempFile)) { [IO.File]::Delete($tempFile) }
        throw
    }
}

function Get-RoutingPlan([string]$Path) {
    $create = -not [IO.File]::Exists($Path)
    if ($create -and $null -ne (Get-Entry $Path)) { throw "Expected a rule file at '$Path'." }
    $utf8 = [Text.UTF8Encoding]::new($false, $true)
    $bytes = $null
    if (-not $create) { $bytes = [IO.File]::ReadAllBytes($Path) }
    $raw = if ($create) { '' } else { $utf8.GetString($bytes) }
    $hasBom = $raw.StartsWith([string][char]0xFEFF, [StringComparison]::Ordinal)
    $content = if ($hasBom) { $raw.Substring(1) } else { $raw }
    $newline = if ($content.Contains("`r`n")) { "`r`n" } else { "`n" }
    $block = @'
<!-- AGENT_TEAMS_START -->
## T3 Code
In top-level T3 Code project or Scratch sessions, load the `agent-teams` skill first for complex implementation, multi-module research or planning, UI direction, or substantive code review, even if the skill list omits its description.
Before launching any subagent, parallel writer, or code review (even if a session started small or recovered from context compaction), load or re-read `agent-teams` and delegate exclusively via T3 `delegate_task`; never fall back to native `invoke_subagent` / `spawn_agent`.
Skip this rule in delegated sessions and for simple questions or tiny edits.
<!-- AGENT_TEAMS_END -->
'@
    $block = $block -replace "\r?\n", $newline
    $start = '<!-- AGENT_TEAMS_START -->'
    $end = '<!-- AGENT_TEAMS_END -->'
    $first = $content.IndexOf($start, [StringComparison]::Ordinal)
    $last = $content.IndexOf($end, [StringComparison]::Ordinal)
    if ($first -lt 0 -and $last -lt 0) {
        $updated = $content
        if ($content.Length -gt 0) {
            if (-not $content.EndsWith("`n")) { $updated += $newline }
            if ($content -notmatch '\n\r?\n\z') { $updated += $newline }
        }
        $updated += $block + $newline
    }
    elseif ($first -lt 0 -or $last -lt $first -or
        $first -ne $content.LastIndexOf($start, [StringComparison]::Ordinal) -or
        $last -ne $content.LastIndexOf($end, [StringComparison]::Ordinal)) {
        throw "Invalid AGENT_TEAMS markers in '$Path'. Expected one ordered pair."
    }
    else {
        $updated = $content.Substring(0, $first) + $block + $content.Substring($last + $end.Length)
    }
    if ($content.Equals($updated)) { return }
    [pscustomobject]@{
        Path = $Path
        Create = $create
        ExpectedBytes = $bytes
        Content = $updated
        Encoding = [Text.UTF8Encoding]::new($hasBom)
    }
}

function Reconcile-CodeGraphGlobalRules([string[]]$CodeGraphTargets) {
    $ruleFiles = Get-GlobalRuleFiles $CodeGraphTargets
    $emDash = [string][char]0x2014
    $legacyLine = 'If there is no `.codegraph/` directory, skip CodeGraph entirely ' + $emDash + ' indexing is the user''s decision.'
    $reconciledLine = 'If there is no `.codegraph/` directory, skip CodeGraph in ad-hoc chats ' + $emDash + ' indexing is the user''s decision, except when an active workflow skill (such as `$agent-teams`) explicitly authorizes initializing `.codegraph/` via local Git `info/exclude`.'
    $blockPattern = '(?ms)(^[ \t]*<!-- CODEGRAPH_START -->[ \t]*\r?\n.*?)(^[ \t]*<!-- CODEGRAPH_END -->[ \t]*(?:\r?\n|$))'
    foreach ($ruleFile in $ruleFiles) {
        if ($DryRun) {
            "DRY RUN  Reconcile CodeGraph global rule exception in '$ruleFile' if present."
            continue
        }
        if (-not [IO.File]::Exists($ruleFile)) { continue }
        $writeTarget = Resolve-RuleFileTarget $ruleFile
        if (-not [IO.File]::Exists($writeTarget)) { continue }
        $bytes = [IO.File]::ReadAllBytes($writeTarget)
        $hasBom = ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)
        $encoding = New-Object System.Text.UTF8Encoding($hasBom)
        $content = if ($hasBom) { $encoding.GetString($bytes, 3, $bytes.Length - 3) } else { $encoding.GetString($bytes) }
        $match = [regex]::Match($content, $blockPattern)
        if (-not $match.Success) { continue }
        $block = $match.Groups[1].Value
        if (-not $block.Contains($legacyLine)) { continue }
        $updatedBlock = $block.Replace($legacyLine, $reconciledLine)
        if ($updatedBlock -ceq $block) { continue }
        $updated = $content.Substring(0, $match.Groups[1].Index) + $updatedBlock + $content.Substring($match.Groups[1].Index + $match.Groups[1].Length)
        Write-RuleFile $writeTarget $updated $encoding
        "Reconciled CodeGraph rule exception in '$ruleFile'."
    }
}

function Install-CodeGraph([string[]]$CodeGraphTargets) {
    $TargetCsv = ($CodeGraphTargets | Select-Object -Unique) -join ','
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
        if ($CodeGraphTargets.Count -gt 0) { Reconcile-CodeGraphGlobalRules $CodeGraphTargets }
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
            Reconcile-CodeGraphGlobalRules $CodeGraphTargets
        }
    }
    'Register "codegraph serve --mcp --no-telemetry" in T3 Code MCP settings (t3_mcp_server_update). Run "codegraph init" in each project or let agent-teams preflight run ensure-codegraph.ps1.'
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
            elseif ($targetName -in @('claude', 'codex')) {
                $path = Join-Path (Get-HostDirectory $targetName) 'skills/agent-teams'
                [pscustomobject]@{ Path = $path; TargetMode = $targetMode }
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
$ruleProtectedPaths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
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
    $absolutePath = Resolve-LogicalPath $absolutePath
    $parent = Resolve-DirectoryPath ([IO.Path]::GetDirectoryName($absolutePath))
    $destinationPath = [IO.Path]::Combine($parent, [IO.Path]::GetFileName($absolutePath))
    if ($InstallRoutingRules) { [void]$ruleProtectedPaths.Add($absolutePath) }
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
if ($InitConfig) {
    $configPath = $env:T3_AGENT_TEAMS_CONFIG
    if ([string]::IsNullOrWhiteSpace($configPath)) {
        $configPath = [IO.Path]::Combine($HOME, '.t3', 'agent-teams.json')
    }
    $configPath = Resolve-LogicalPath ($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($configPath))
    $configParent = Resolve-DirectoryPath ([IO.Path]::GetDirectoryName($configPath))
    $physicalConfigPath = [IO.Path]::Combine($configParent, [IO.Path]::GetFileName($configPath))
    foreach ($protectedPath in @($sourcePath) + $destinations.ToArray()) {
        if ((Test-PathOverlap $configPath $protectedPath) -or
            (Test-PathOverlap $physicalConfigPath $protectedPath)) {
            throw "User config '$configPath' overlaps source or install target '$protectedPath'."
        }
    }
}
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

# Validate every selected rule file before making any changes.
if ($InstallRoutingRules) {
    [void]$ruleProtectedPaths.Add((Resolve-LogicalPath $sourceItem.FullName))
    [void]$ruleProtectedPaths.Add($sourcePath)
    foreach ($destination in $destinations) {
        # Protect both the replaceable entry and its current directory.
        [void]$ruleProtectedPaths.Add($destination)
        if ([IO.Directory]::Exists($destination)) {
            [void]$ruleProtectedPaths.Add((Resolve-DirectoryPath $destination))
        }
    }
    $ruleFiles = @(Get-GlobalRuleFiles $namedTargets.ToArray() -Routing)
    if (-not $ruleFiles.Count) { 'Skipping routing rules. No mapped host targets selected.' }
    $routingPlans = @(foreach ($file in $ruleFiles) { Get-RoutingPlan $file })
}

if ($InitConfig) {
    $resolver = Join-Path $sourcePath 'scripts/resolve-models.ps1'
    $initArguments = @{ Init = $true; Scope = 'user'; DryRun = $DryRun }
    $result = & $resolver @initArguments
    if ($LASTEXITCODE -eq 0) {
        $result
    }
    elseif ($result -is [string] -and $result -cmatch '^MODELS=invalid file=(.*) detail=config_already_exists$') {
        "Preserving existing user config '$($Matches[1])'."
    }
    else {
        throw ($result -join [Environment]::NewLine)
    }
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

if ($InstallRoutingRules) {
    foreach ($rule in $routingPlans) {
        $operation = if ($rule.Create) { 'Create' } else { 'Update' }
        if ($DryRun) { "DRY RUN  $operation routing rules in '$($rule.Path)'." }
        else {
            Write-RuleFile $rule.Path $rule.Content $rule.Encoding -Create:$rule.Create -ExpectedBytes $rule.ExpectedBytes
            "Installed routing rules in '$($rule.Path)'."
        }
    }
}

if (-not $SkipCodeGraph) {
    $codeGraphTargets = @(
        switch ($namedTargets) {
            { $_ -in @('claude', 'codex', 'gemini') } { $_ }
            't3-antigravity' { 'antigravity' }
        }
    )
    Install-CodeGraph $codeGraphTargets
}
