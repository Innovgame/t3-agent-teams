#Requires -Version 5.1
# Usage: audit-worktrees.ps1 [-RepoPath PATH] -BaseRef REF [-BranchPrefix PREFIX] [-PathPrefix DIR] [-Json]
# Parse explicitly so missing values return 2 even under Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'
$names = @{
    '-RepoPath' = '--repo'
    '-BaseRef' = '--base-ref'
    '-BranchPrefix' = '--branch-prefix'
    '-PathPrefix' = '--path-prefix'
    '-Json' = '--json'
}
$options = @()
for ($i = 0; $i -lt $args.Count; ++$i) {
    $key = $names[[string]$args[$i]]
    if (!$key) {
        [Console]::Error.WriteLine("Unknown argument: $($args[$i])")
        exit 2
    }
    $options += $key
    if ($key -eq '--json') { continue }
    ++$i
    if ($i -ge $args.Count -or !$args[$i] -or $args[$i] -like '-*') {
        [Console]::Error.WriteLine("Missing value for $($args[$i - 1])")
        exit 2
    }
    $options += [string]$args[$i]
}

# Avoid Windows PowerShell 5.1 native quoting rules for quotes and trailing
# backslashes. Keep native stdout untouched to preserve UTF-8 JSON.
$entry = Join-Path $PSScriptRoot 'audit-worktrees.sh'
$previous = $env:NODE_DISABLE_COMPILE_CACHE, $env:NODE_V8_COVERAGE, $env:NODE_OPTIONS
$previousPayload = $env:T3_AUDIT_WORKTREES_PAYLOAD
try {
    $env:NODE_DISABLE_COMPILE_CACHE = '1'
    $env:NODE_V8_COVERAGE = $null
    $env:NODE_OPTIONS = $null
    $env:T3_AUDIT_WORKTREES_PAYLOAD = ConvertTo-Json -InputObject $options -Compress
    & node -- $entry
    exit $LASTEXITCODE
} finally {
    $env:T3_AUDIT_WORKTREES_PAYLOAD = $previousPayload
    $env:NODE_DISABLE_COMPILE_CACHE, $env:NODE_V8_COVERAGE, $env:NODE_OPTIONS = $previous
}
