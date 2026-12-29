#Requires -Version 5.1

[CmdletBinding()]
param(
    [string]$RepoPath = '.',
    [switch]$AstraOnly,
    [switch]$NeonOnly,
    [string]$Profile,
    [switch]$AllowSameFamilyReview,
    [switch]$Json,
    [switch]$Check,
    [switch]$Init,
    [ValidateSet('user', 'project', 'local')][string]$Scope = 'user',
    [switch]$Force,
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Test-ValidProfile($Value) {
    return $Value -is [string] -and (
        [StringComparer]::Ordinal.Equals($Value, 'astra-only') -or
        [StringComparer]::Ordinal.Equals($Value, 'neon-only')
    )
}

if ($Check -and $Init) {
    'MODELS=invalid file=cli detail=conflicting_flags'
    exit 1
}
$cliProfile = $null
if ($PSBoundParameters.ContainsKey('Profile')) {
    if (-not (Test-ValidProfile $Profile)) {
        'MODELS=invalid file=cli detail=invalid_profile'
        exit 1
    }
    $cliProfile = $Profile
}
if ($AstraOnly -and $NeonOnly) {
    'MODELS=invalid file=cli detail=conflicting_flags'
    exit 1
}
if ($AstraOnly) {
    if ($null -ne $cliProfile -and -not [StringComparer]::Ordinal.Equals($cliProfile, 'astra-only')) {
        'MODELS=invalid file=cli detail=conflicting_flags'
        exit 1
    }
    $cliProfile = 'astra-only'
}
if ($NeonOnly) {
    if ($null -ne $cliProfile -and -not [StringComparer]::Ordinal.Equals($cliProfile, 'neon-only')) {
        'MODELS=invalid file=cli detail=conflicting_flags'
        exit 1
    }
    $cliProfile = 'neon-only'
}

$schemaUrl = 'https://raw.githubusercontent.com/Innovgame/t3-agent-teams/main/skills/agent-teams/schemas/models.schema.json'
$localName = '.t3-agent-teams.local.json'
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$nonWhitespace = '[^\x09-\x0D\x20\x85\xA0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]'

function New-Map {
    return [Collections.Specialized.OrderedDictionary]::new([StringComparer]::Ordinal)
}

# Tokenize strict JSON before interpreting configuration values. PowerShell's
# JSON cmdlets differ in their handling of comments, key casing, and dates.
$jsonToken = [regex]'\G[ \t\r\n]*(?<token>"(?:[^"\\\x00-\x1F]|\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4}))*"|[{}\[\],:]|true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)'
$jsonEscape = [regex]'\\(u[0-9A-Fa-f]{4}|.)'
$escapeChars = @{
    '"' = '"'; '\' = '\'; '/' = '/'; 'b' = [char]8; 'f' = [char]12
    'n' = [char]10; 'r' = [char]13; 't' = [char]9
}

function Read-Token($Reader) {
    $match = $jsonToken.Match($Reader.Text, $Reader.Offset)
    if (-not $match.Success) { throw 'invalid_json' }
    $Reader.Offset += $match.Length
    return $match.Groups['token'].Value
}

function Read-JsonString([string]$Token) {
    return $jsonEscape.Replace($Token.Substring(1, $Token.Length - 2), {
        param($match)
        $escape = $match.Groups[1].Value
        if ($escape.Length -eq 1) { return [string]$escapeChars[$escape] }
        return [string][char][Convert]::ToInt32($escape.Substring(1), 16)
    })
}

function Read-JsonValue($Reader, [string]$Token, [int]$Depth) {
    if ($Depth -gt 16) { throw 'invalid_json' }
    switch -CaseSensitive ($Token) {
        '{' {
            $map = New-Map
            $keys = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
            $token = Read-Token $Reader
            if ($token -ceq '}') { return $map }
            while ($true) {
                if (-not $token.StartsWith('"')) { throw 'invalid_json' }
                $key = Read-JsonString $token
                $folded = [regex]::Replace($key, '[A-Z]', { param($m) $m.Value.ToLowerInvariant() })
                if (-not $keys.Add($folded)) { throw 'duplicate_key' }
                if ((Read-Token $Reader) -cne ':') { throw 'invalid_json' }
                $map.Add($key, (Read-JsonValue $Reader (Read-Token $Reader) ($Depth + 1)))
                $token = Read-Token $Reader
                if ($token -ceq '}') { return $map }
                if ($token -cne ',') { throw 'invalid_json' }
                $token = Read-Token $Reader
            }
        }
        '[' {
            $items = [Collections.Generic.List[object]]::new()
            $token = Read-Token $Reader
            if ($token -ceq ']') { return ,($items.ToArray()) }
            while ($true) {
                $items.Add((Read-JsonValue $Reader $token ($Depth + 1)))
                $token = Read-Token $Reader
                if ($token -ceq ']') { return ,($items.ToArray()) }
                if ($token -cne ',') { throw 'invalid_json' }
                $token = Read-Token $Reader
            }
        }
        'true' { return $true }
        'false' { return $false }
        'null' { return $null }
        default {
            if ($Token.StartsWith('"')) { return (Read-JsonString $Token) }
            if ($Token -cmatch '^-?[0-9]') { return 0 } # Numbers are rejected by validation.
            throw 'invalid_json'
        }
    }
}

function Read-ModelJson([string]$Text) {
    $reader = @{ Text = $Text; Offset = 0 }
    $value = Read-JsonValue $reader (Read-Token $reader) 0
    if ($Text.Substring($reader.Offset) -cnotmatch '\A[ \t\r\n]*\z') { throw 'invalid_json' }
    return ,$value
}

function Read-Utf8([string]$Path) {
    $content = $utf8.GetString([IO.File]::ReadAllBytes($Path))
    if ($content.StartsWith([string][char]0xFEFF, [StringComparison]::Ordinal)) {
        return $content.Substring(1)
    }
    return $content
}

function Assert-Object($Value, [string]$Location, [string[]]$Allowed) {
    if ($Value -isnot [Collections.IDictionary]) { throw "$Location must be an object" }
    if ($PSBoundParameters.ContainsKey('Allowed')) {
        foreach ($key in $Value.get_Keys()) {
            if ([Array]::IndexOf($Allowed, [string]$key) -lt 0) { throw "$Location has an unknown key: $key" }
        }
    }
}

function Assert-String($Value, [string]$Location) {
    if ($Value -isnot [string] -or $Value -cnotmatch $nonWhitespace) {
        throw "$Location must be a nonblank string"
    }
}

function Assert-Options($Value, [string]$Location) {
    Assert-Object $Value $Location
    foreach ($key in $Value.get_Keys()) {
        if ($Value[$key] -isnot [bool] -and
            ($Value[$key] -isnot [string] -or $Value[$key] -cnotmatch $nonWhitespace)) {
            throw "$Location.$key must be a nonblank string or boolean"
        }
    }
}

function Assert-Role($Value, [string]$Location, [string[]]$Modes, [bool]$Fallback) {
    $fields = @('providerInstanceId', 'model', 'options', 'modes')
    if (-not $Fallback) { $fields += 'fallbacks' }
    Assert-Object $Value $Location $fields
    if ($Fallback -or $Value.Contains('providerInstanceId')) {
        Assert-String $Value['providerInstanceId'] "$Location.providerInstanceId"
        Assert-String $Value['model'] "$Location.model"
    }
    elseif ($Value.Contains('model')) { Assert-String $Value['model'] "$Location.model" }
    if ($Value.Contains('options')) { Assert-Options $Value['options'] "$Location.options" }
    if ($Value.Contains('modes')) {
        Assert-Object $Value['modes'] "$Location.modes" $Modes
        foreach ($mode in $Value['modes'].get_Keys()) {
            Assert-Options $Value['modes'][$mode] "$Location.modes.$mode"
        }
    }
    if ($Value.Contains('fallbacks')) {
        if ($Value['fallbacks'] -isnot [array]) { throw "$Location.fallbacks must be an array" }
        for ($index = 0; $index -lt $Value['fallbacks'].Length; $index++) {
            Assert-Role $Value['fallbacks'][$index] "$Location.fallbacks[$index]" $Modes $true
        }
    }
}

function Merge-Options($Target, $Changes) {
    foreach ($key in $Changes.get_Keys()) { $Target[$key] = $Changes[$key] }
}

function Merge-Role($Role, $Changes, [string]$Source) {
    if ($Changes.Contains('providerInstanceId') -and
        -not [string]::Equals($Changes['providerInstanceId'], $Role['providerInstanceId'], [StringComparison]::Ordinal)) {
        $Role['providerInstanceId'] = $Changes['providerInstanceId']
        $Role['options'] = New-Map
        $Role['modes'] = New-Map
    }
    if ($Changes.Contains('model')) { $Role['model'] = $Changes['model'] }
    if ($Changes.Contains('options')) { Merge-Options $Role['options'] $Changes['options'] }
    if ($Changes.Contains('modes')) {
        foreach ($mode in $Changes['modes'].get_Keys()) {
            if (-not $Role['modes'].Contains($mode)) { $Role['modes'][$mode] = New-Map }
            Merge-Options $Role['modes'][$mode] $Changes['modes'][$mode]
        }
    }
    if ($Changes.Contains('fallbacks')) {
        foreach ($fallback in $Changes['fallbacks']) { Expand-Modes $fallback }
        $Role['fallbacks'] = $Changes['fallbacks']
        $Role['fallbacksSource'] = $Source
        if ($Source -eq 'user') { $Role['trustedFallbacks'] = $Changes['fallbacks'] }
    }
    $Role['source'] = $Source
    if ($Source -in @('project', 'local')) { $Role['needsApproval'] = $true }
}

function Expand-Modes($Target) {
    if (-not $Target.Contains('options')) { $Target['options'] = New-Map }
    if (-not $Target.Contains('modes')) { $Target['modes'] = New-Map }
    foreach ($mode in @($Target['modes'].get_Keys())) {
        $expanded = New-Map
        Merge-Options $expanded $Target['options']
        Merge-Options $expanded $Target['modes'][$mode]
        $Target['modes'][$mode] = $expanded
    }
}

$modelRefPattern = '\A[^\x00-\x20\x7F\x85\xA0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000/]+/[^\x00-\x20\x7F\x85\xA0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000/]+\z'

function Assert-ModelRef($Value, [string]$Location) {
    if ($Value -isnot [string] -or $Value -cnotmatch $modelRefPattern) {
        throw "$Location must be in provider/model format"
    }
}

function Read-TemporaryPolicy($Value) {
    Assert-Object $Value 'temporary' @('profile','disabledProviders','disabledModels','expiresAt','allowSameFamilyReview')
    if ($Value.Contains('profile') -and -not (Test-ValidProfile $Value['profile'])) {
        throw 'invalid temporary.profile'
    }
    if ($Value.Contains('allowSameFamilyReview') -and $Value['allowSameFamilyReview'] -isnot [bool]) {
        throw 'invalid temporary.allowSameFamilyReview'
    }
    if ($Value.Contains('disabledProviders')) {
        if ($Value['disabledProviders'] -isnot [array]) { throw 'invalid temporary.disabledProviders' }
        foreach ($id in $Value['disabledProviders']) { Assert-String $id 'temporary.disabledProviders[]' }
    }
    if ($Value.Contains('disabledModels')) {
        if ($Value['disabledModels'] -isnot [array]) { throw 'invalid temporary.disabledModels' }
        foreach ($id in $Value['disabledModels']) { Assert-ModelRef $id 'temporary.disabledModels[]' }
    }
    if ($Value.Contains('expiresAt')) {
        $stamp = $Value['expiresAt']
        Assert-String $stamp 'temporary.expiresAt'
        $date = [DateTimeOffset]::MinValue
        if (-not [DateTimeOffset]::TryParseExact($stamp, "yyyy-MM-dd'T'HH:mm:ss'Z'",
            [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$date)) {
            throw 'invalid temporary.expiresAt'
        }
        if ($date -le [DateTimeOffset]::UtcNow) { return @{ Policy = (New-Map); Expired = $true } }
    }
    return @{ Policy = $Value; Expired = $false }
}

function Get-AstraEffort($Options) {
    if ($Options.Contains('reasoningEffort')) { return $Options['reasoningEffort'] }
    return $Options['thought_level']
}

function Get-NeonEffort($Options) {
    $raw = Get-AstraEffort $Options
    if ([StringComparer]::Ordinal.Equals($raw, 'max')) { return 'xhigh' }
    return $raw
}

function Get-ModelFamily($Role) {
    if ($Role.Contains('blocked') -and $Role['blocked']) { return $null }
    if ($null -eq $Role['providerInstanceId'] -or $null -eq $Role['model']) { return $null }
    $provider = ([string]$Role['providerInstanceId']).Trim().ToLowerInvariant()
    $model = ([string]$Role['model']).Trim().ToLowerInvariant()
    if ($model -match 'claude' -or $provider -match 'claude|anthropic') { return 'claude' }
    if ($model -match 'gemini') { return 'gemini' }
    if ($model -match '^(?:gpt|o[1-9]|codex)' -or $provider -match 'codex|openai') { return 'openai' }
    if ($provider -match 'antigravity|google') { return 'gemini' }
    return $provider
}

function Compare-RoleFamilies($First, $Second) {
    $a = Get-ModelFamily $First
    $b = Get-ModelFamily $Second
    if ($null -eq $a -or $null -eq $b) { return $null }
    return (-not [StringComparer]::Ordinal.Equals($a, $b))
}

function Test-TargetDisabled($Target, $Policy) {
    $disabled = $Policy['disabledProviders']
    if ([Array]::IndexOf($disabled, $Target['providerInstanceId']) -ge 0) { return $true }
    $disabledModels = $Policy['disabledModels']
    $ref = $Target['providerInstanceId'] + '/' + $Target['model']
    return [Array]::IndexOf($disabledModels, $ref) -ge 0
}

function Set-TemporaryTarget($Name, $Role, $Default, $Policy) {
    if ([StringComparer]::Ordinal.Equals($Policy['profile'], 'astra-only')) {
        $Role['providerInstanceId'] = 'codex'
        $Role['model'] = 'gpt-6.3-astra'
        $Role['options'] = @{reasoningEffort = (Get-AstraEffort $Default['options'])}
        if ($Name -eq 'global_reviewer') { $Role['options']['reasoningEffort'] = 'xhigh' }
        $Role['modes'] = New-Map
        foreach ($mode in $Default.modes.Keys) {
            $Role['modes'][$mode] = @{reasoningEffort = (Get-AstraEffort $Default['modes'][$mode])}
        }
        $Role['source'] = 'temporary'
        $Role['fallbacksSource'] = 'temporary'
        $Role['fallbacks'] = @()
        $Role['trustedFallbacks'] = @()
    }
    elseif ([StringComparer]::Ordinal.Equals($Policy['profile'], 'neon-only')) {
        $Role['providerInstanceId'] = 'antigravity'
        $Role['model'] = 'gemini-4-neon'
        $Role['options'] = @{thought_level = (Get-NeonEffort $Default['options'])}
        if ($Name -eq 'logic_reviewer') { $Role['options']['thought_level'] = 'xhigh' }
        $Role['modes'] = New-Map
        foreach ($mode in $Default.modes.Keys) {
            $Role['modes'][$mode] = @{thought_level = (Get-NeonEffort $Default['modes'][$mode])}
        }
        $Role['source'] = 'temporary'
        $Role['fallbacksSource'] = 'temporary'
        $Role['fallbacks'] = @()
        $Role['trustedFallbacks'] = @()
    }
    foreach ($key in 'fallbacks','trustedFallbacks') {
        $Role[$key] = @($Role[$key] | Where-Object { -not (Test-TargetDisabled $_ $Policy) })
    }
    if (-not (Test-TargetDisabled $Role $Policy)) { return }
    if ($Role['trustedFallbacks'].Length) {
        $target = $Role['trustedFallbacks'][0]
        $Role['trustedFallbacks'] = @($Role['trustedFallbacks'] | Select-Object -Skip 1)
        foreach ($key in 'providerInstanceId','model','options','modes') { $Role[$key] = $target[$key] }
        $Role['source'] = 'user'
        $Role['fallbackPromoted'] = $true
    } else {
        $Role['blocked'] = $true
        $Role['model'] = $Role['providerInstanceId'] = $null
        $Role['options'] = New-Map
        $Role['modes'] = New-Map
        $Role['source'] = 'temporary'
    }
    $Role['fallbacks'] = $Role['trustedFallbacks']
    $Role['fallbacksSource'] = 'user'
}

function Resolve-AbsolutePath([string]$Path) {
    return $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
}

function Invoke-ModelGit([string]$Directory, [string[]]$Arguments) {
    if ($null -eq $gitCommand) { return @{ Code = 127; Output = '' } }
    $ErrorActionPreference = 'Continue'
    $PSNativeCommandUseErrorActionPreference = $false
    $previousEncoding = [Console]::OutputEncoding
    try {
        [Console]::OutputEncoding = [Text.Encoding]::UTF8
        $output = & $gitCommand.Source -C $Directory @Arguments 2>$null
        $code = if ($?) { 0 } else { 1 }
        return @{ Code = $code; Output = ($output -join [Environment]::NewLine) }
    }
    finally {
        [Console]::OutputEncoding = $previousEncoding
    }
}

function Get-PathAttributes([string]$Path) {
    try { return [IO.File]::GetAttributes($Path) }
    catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] { return $null }
}

function Find-GitAncestor([string]$Directory) {
    while ($Directory) {
        if ($null -ne (Get-PathAttributes ([IO.Path]::Combine($Directory, '.git')))) {
            return $Directory
        }
        $Directory = [IO.Path]::GetDirectoryName($Directory)
    }
}

function Assert-WritePath([string]$Path) {
    $parent = [IO.Path]::GetDirectoryName($Path)
    if (-not $parent) { throw 'target_must_be_a_regular_file' }
    # Check from the filesystem root down, before inspecting the target.
    $parents = [Collections.Generic.Stack[string]]::new()
    while ($parent) {
        $parents.Push($parent)
        $parent = [IO.Path]::GetDirectoryName($parent)
    }
    foreach ($parent in $parents) {
        $attributes = Get-PathAttributes $parent
        if ($null -eq $attributes) { continue }
        if ($attributes -band [IO.FileAttributes]::ReparsePoint) { throw "unsafe_parent_link: $parent" }
        if (-not ($attributes -band [IO.FileAttributes]::Directory)) { throw "parent_must_be_a_directory: $parent" }
    }
    $attributes = Get-PathAttributes $Path
    if ($null -eq $attributes) { return $false }
    if ($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Device)) {
        throw 'target_must_be_a_regular_file'
    }
    return $true
}

function Test-TrackedLocal([string]$Root) {
    $tracked = Invoke-ModelGit $Root @('ls-files', '--', $localName)
    if ($tracked.Code -ne 0) {
        if ($null -ne (Get-PathAttributes ([IO.Path]::Combine($Root, $localName)))) {
            throw 'git_tracking_unverified'
        }
        throw 'git_ls_files_failed'
    }
    if ($tracked.Output) { throw 'reason=local_config_tracked_in_git' }
}

function Write-NewFile([string]$Path, [byte[]]$Bytes) {
    $stream = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try { $stream.Write($Bytes, 0, $Bytes.Length) }
    finally { $stream.Dispose() }
}

$errorFile = $RepoPath
try {
    # User initialization needs no repository access.
    $inGit = $false
    $repoRoot = $null
    if (-not ($Init -and $Scope -eq 'user')) {
        $repoRoot = Resolve-AbsolutePath $RepoPath
        if (-not [IO.Directory]::Exists($repoRoot)) { throw 'repo_must_be_a_directory' }
        $gitCommand = Get-Command git -CommandType Application -TotalCount 1 -ErrorAction SilentlyContinue
        $gitRoot = Invoke-ModelGit $repoRoot @('rev-parse', '--show-toplevel')
        $inGit = $gitRoot.Code -eq 0 -and $gitRoot.Output
        if ($inGit) { $repoRoot = [IO.Path]::GetFullPath($gitRoot.Output) }
        else {
            $gitAncestor = Find-GitAncestor $repoRoot
            if ($gitAncestor) {
                foreach ($candidate in @($repoRoot, $gitAncestor)) {
                    $localPath = [IO.Path]::Combine($candidate, $localName)
                    if ($null -ne (Get-PathAttributes $localPath)) {
                        $errorFile = $localPath
                        throw 'git_tracking_unverified'
                    }
                }
            }
        }
    }
    $userPath = $env:T3_AGENT_TEAMS_CONFIG
    if ($userPath -cnotmatch $nonWhitespace) {
        $userPath = [IO.Path]::Combine($HOME, '.t3', 'agent-teams.json')
    }
    $errorFile = $userPath
    $files = [ordered]@{ user = (Resolve-AbsolutePath $userPath) }
    if ($repoRoot) {
        $files['project'] = [IO.Path]::Combine($repoRoot, '.t3-agent-teams.json')
        $files['local'] = [IO.Path]::Combine($repoRoot, $localName)
    }

    if ($Init) {
        $scopeName = $Scope.ToLowerInvariant()
        $target = $files[$scopeName]
        $errorFile = $target
        if ($scopeName -eq 'local') {
            if (-not $inGit) { throw 'local_scope_requires_git_worktree; use project or user scope' }
            Test-TrackedLocal $repoRoot
        }
        $exists = Assert-WritePath $target
        if ($exists -and -not $Force) { throw 'config_already_exists' }

        if ($scopeName -eq 'local') {
            $gitExclude = Invoke-ModelGit $repoRoot @('rev-parse', '--git-path', 'info/exclude')
            if ($gitExclude.Code -ne 0 -or -not $gitExclude.Output) { throw 'git_exclude_path_unavailable' }
            $exclude = [IO.Path]::GetFullPath([IO.Path]::Combine($repoRoot, $gitExclude.Output))
            $errorFile = $exclude
            $excludeExists = Assert-WritePath $exclude
            $rule = "/$localName"
            if ($DryRun) {
                "DRY RUN  Ensure '$rule' is ignored via '$exclude'."
            }
            else {
                [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($exclude))
                [void](Assert-WritePath $exclude)
                $existing = if ($excludeExists) { Read-Utf8 $exclude } else { '' }
                if ($rule -cnotin ($existing -split '\r?\n')) {
                    $prefix = if ($existing -and -not $existing.EndsWith([string][char]10)) { [string][char]10 } else { '' }
                    [IO.File]::AppendAllText($exclude, ($prefix + $rule + [char]10), $utf8)
                }
                $ignore = Invoke-ModelGit $repoRoot @('check-ignore', '-q', '--no-index', '--', $localName)
                if ($ignore.Code -ne 0) { throw 'local_config_ignore_not_effective' }
                $errorFile = $target
                Test-TrackedLocal $repoRoot
            }
        }
        if ($DryRun) {
            "DRY RUN  Initialize $scopeName config '$target'."
            exit 0
        }

        $targetParent = [IO.Path]::GetDirectoryName($target)
        [void][IO.Directory]::CreateDirectory($targetParent)
        $targetExists = Assert-WritePath $target
        $template = '{' + [char]10 + '  "$schema": "' + $schemaUrl + '",' + [char]10 + '  "roles": {}' + [char]10 + '}' + [char]10
        $bytes = $utf8.GetBytes($template)
        if ($Force -and $targetExists) {
            $staged = [IO.Path]::Combine($targetParent, ".agent-teams.$([guid]::NewGuid().ToString('N')).tmp")
            Write-NewFile $staged $bytes
            try { [IO.File]::Replace($staged, $target, [NullString]::Value) }
            finally { [IO.File]::Delete($staged) }
        }
        else {
            Write-NewFile $target $bytes
        }
        "Initialized $scopeName config '$target'."
        exit 0
    }

    if ($inGit) {
        $errorFile = $files['local']
        Test-TrackedLocal $repoRoot
    }

    $defaults = @'
{
  "orchestrator": {"providerInstanceId":"antigravity","model":"gemini-4-neon","options":{"thought_level":"high"},"modes":{},"fallbacks":[]},
  "builder": {"providerInstanceId":"codex","model":"gpt-6.3-astra","options":{"reasoningEffort":"high"},"modes":{"hard_coding":{"reasoningEffort":"xhigh"}},"fallbacks":[]},
  "researcher": {"providerInstanceId":"antigravity","model":"gemini-4-neon","options":{"thought_level":"high"},"modes":{"deep":{"thought_level":"xhigh"}},"fallbacks":[]},
  "logic_reviewer": {"providerInstanceId":"codex","model":"gpt-6.3-astra","options":{"reasoningEffort":"xhigh"},"modes":{"routine_review":{"reasoningEffort":"high"},"plan_critique":{"reasoningEffort":"high"},"plan_critique_high_risk":{"reasoningEffort":"xhigh"},"code_review_max":{"reasoningEffort":"max"}},"fallbacks":[]},
  "global_reviewer": {"providerInstanceId":"antigravity","model":"gemini-4-neon","options":{"thought_level":"high"},"modes":{"deep":{"thought_level":"xhigh"}},"fallbacks":[]},
  "designer": {"providerInstanceId":"antigravity","model":"gemini-4-neon","options":{"thought_level":"high"},"modes":{"deep":{"thought_level":"xhigh"}},"fallbacks":[]},
  "visual_reviewer": {"providerInstanceId":"codex","model":"gpt-6.3-astra","options":{"reasoningEffort":"high"},"modes":{"deep":{"reasoningEffort":"xhigh"}},"fallbacks":[]}
}
'@
    $roles = Read-ModelJson $defaults
    $base = Read-ModelJson $defaults
    $temporary = New-Map
    $temporaryFromUser = $false
    $temporaryExpired = $false
    $roleNames = @($roles.get_Keys())
    $allowedModes = @{}
    foreach ($name in $roleNames) {
        $allowedModes[$name] = @($roles[$name]['modes'].get_Keys())
        $roles[$name]['source'] = 'default'
        $roles[$name]['fallbacksSource'] = 'default'
        $roles[$name]['trustedFallbacks'] = @()
        $roles[$name]['needsApproval'] = $false
    }
    $found = [ordered]@{}
    foreach ($layer in $files.Keys) {
        $errorFile = $files[$layer]
        if ($null -eq (Get-PathAttributes $errorFile)) { continue }
        if (-not [IO.File]::Exists($errorFile)) { throw 'config_must_be_a_regular_file' }
        $config = Read-ModelJson (Read-Utf8 $errorFile)
        Assert-Object $config 'config' @('$schema', 'roles', 'temporary')
        if ($config.Contains('temporary')) {
            if ($layer -ne 'user') { throw 'temporary is user-only' }
            $parsedTemporary = Read-TemporaryPolicy $config['temporary']
            $temporary = $parsedTemporary.Policy
            $temporaryExpired = $parsedTemporary.Expired
            $temporaryFromUser = $temporary.Count -gt 0
        }
        if ($config.Contains('$schema')) { Assert-String $config['$schema'] 'config.$schema' }
        if ($config.Contains('roles')) {
            $changes = $config['roles']
            Assert-Object $changes 'roles' $roleNames
            foreach ($name in $changes.get_Keys()) {
                Assert-Role $changes[$name] "roles.$name" $allowedModes[$name] $false
                Merge-Role $roles[$name] $changes[$name] $layer
            }
        }
        $found[$layer] = $errorFile
    }

    if ($null -ne $cliProfile) { $temporary['profile'] = $cliProfile }
    if ($AllowSameFamilyReview) { $temporary['allowSameFamilyReview'] = $true }
    $temporaryNoExpiry = $false
    if ($temporary.Count) {
        if (!$temporary.Contains('allowSameFamilyReview')) { $temporary['allowSameFamilyReview'] = $false }
        if (!$temporary.Contains('disabledProviders')) { $temporary['disabledProviders'] = @() }
        if (!$temporary.Contains('disabledModels')) { $temporary['disabledModels'] = @() }
        if ($temporaryFromUser -and !$temporary.Contains('expiresAt')) {
            $temporaryNoExpiry = $true
            $temporary['noExpiry'] = $true
        }
    }
    $blocked = @()
    $approvalRequired = $false
    foreach ($name in $roleNames) {
        $role = $roles[$name]
        Expand-Modes $role
        if ($temporary.Count) { Set-TemporaryTarget $name $role $base[$name] $temporary }
        if ($role['blocked']) { $blocked += $name }
        if ($role['needsApproval']) { $approvalRequired = $true }
    }
    $crossFamily = [ordered]@{
        dualReview = (Compare-RoleFamilies $roles['logic_reviewer'] $roles['global_reviewer'])
        builderVsLogicReview = (Compare-RoleFamilies $roles['builder'] $roles['logic_reviewer'])
        builderVsGlobalReview = (Compare-RoleFamilies $roles['builder'] $roles['global_reviewer'])
        designVsVisualReview = (Compare-RoleFamilies $roles['designer'] $roles['visual_reviewer'])
    }
    $warningsList = [Collections.Generic.List[string]]::new()
    if ($temporaryExpired) { $warningsList.Add('temporary_expired') }
    if ($crossFamily['dualReview'] -eq $false) { $warningsList.Add('same_family_dual_review') }
    if ($crossFamily['builderVsLogicReview'] -eq $false -and $crossFamily['builderVsGlobalReview'] -eq $false) {
        $warningsList.Add('same_family_all_reviewers_as_builder')
    }
    if ($crossFamily['designVsVisualReview'] -eq $false) { $warningsList.Add('same_family_ui_review') }
    $warnings = @($warningsList.ToArray())
    $status = if ($found.Count) { 'configured' } else { 'default' }
    $approval = if ($approvalRequired) { 'required' } else { 'none' }
    $sources = @($found.Keys)
    $sourceSummary = if ($sources.Length) { $sources -join ',' } else { 'none' }

    if ($temporary.Count) {
        $sourceSummary += " temporary=active sameFamily=$($temporary['allowSameFamilyReview'].ToString().ToLowerInvariant())"
        if ($temporaryNoExpiry) { $sourceSummary += ' noExpiry=true' }
        if ($blocked.Count) { $sourceSummary += " blocked=$($blocked -join ',')" }
    }
    if ($warnings.Length) { $sourceSummary += " warnings=$($warnings -join ',')" }
    if ($Check) { "MODELS=valid approval=$approval sources=$sourceSummary" }
    elseif ($Json) {
        $result = [ordered]@{
            status = $status
            approvalRequired = $approvalRequired
            sources = $sources
            files = $found
            crossFamily = $crossFamily
            warnings = $warnings
            roles = $roles
        }
        if ($temporary.Count) { $result['temporary'] = $temporary }
        # Preserve provider IDs when a Windows caller reads JSON from a pipe.
        $encoding = [Console]::OutputEncoding
        try {
            if ([Console]::IsOutputRedirected) { [Console]::OutputEncoding = $utf8 }
            ConvertTo-Json -Depth 16 -InputObject $result
        }
        finally {
            if ([Console]::IsOutputRedirected) { [Console]::OutputEncoding = $encoding }
        }
    }
    else {
        "MODELS=$status approval=$approval sources=$sourceSummary"
        foreach ($name in $roleNames) {
            $role = $roles[$name]
            $optionsSummary = ConvertTo-Json -Compress -Depth 16 -InputObject $role['options']
            $modesSummary = ConvertTo-Json -Compress -Depth 16 -InputObject $role['modes']
            $suffix = if ($role['needsApproval']) { ' approval=required' } else { '' }
            if ($role['blocked']) { "${name}: blocked$suffix"; continue }
            $targetSummary = ($role['providerInstanceId'] + '/' + $role['model']).Replace([string][char]13, '\r').Replace([string][char]10, '\n')
            "${name}: $targetSummary options=$optionsSummary modes=$modesSummary fallbacks=$($role['fallbacks'].Length) source=$($role['source'])$suffix"
        }
    }
    exit 0
}
catch {
    $file = $errorFile -replace '[\r\n]+', ' '
    $detail = $_.Exception.Message -replace '[\r\n]+', ' '
    "MODELS=invalid file=$file detail=$detail"
    exit 1
}
