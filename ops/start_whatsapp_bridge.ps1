[CmdletBinding()]
param(
    [string]$ApiUrl = "https://tools.variqo.in/api/issues",
    [int]$PollIntervalMs = 5000,
    [int]$HttpPort = 0,
    [switch]$ListGroups
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$BridgeDir = Join-Path $RepoRoot "bridge"

function Resolve-RunnerToken {
    $envTok = [Environment]::GetEnvironmentVariable("VARIQO_RUNNER_TOKEN", "Process")
    if ($envTok) { return $envTok.Trim() }
    $userTok = [Environment]::GetEnvironmentVariable("VARIQO_RUNNER_TOKEN", "User")
    if ($userTok) { return $userTok.Trim() }

    $candidates = @(
        (Join-Path $env:LOCALAPPDATA "variqo-site-issues\runner_token.txt"),
        (Join-Path $env:TEMP "variqo_runner_secret_local.txt")
    )
    foreach ($p in $candidates) {
        if (Test-Path $p) {
            $raw = (Get-Content -Raw $p).TrimStart([char]0xFEFF).Trim()
            if ($raw -match '^[A-Za-z0-9_]+=(.+)$') {
                return $Matches[1].Trim()
            }
            if ($raw) { return $raw }
        }
    }
    throw "Runner token not found. Set VARIQO_RUNNER_TOKEN or save it to $env:LOCALAPPDATA\variqo-site-issues\runner_token.txt."
}

if (-not $ListGroups) {
    $env:VARIQO_RUNNER_TOKEN = Resolve-RunnerToken
    if (-not $env:VARIQO_ACCESS_CLIENT_ID) {
        $env:VARIQO_ACCESS_CLIENT_ID = [Environment]::GetEnvironmentVariable("VARIQO_ACCESS_CLIENT_ID", "User")
    }
    if (-not $env:VARIQO_ACCESS_CLIENT_SECRET) {
        $env:VARIQO_ACCESS_CLIENT_SECRET = [Environment]::GetEnvironmentVariable("VARIQO_ACCESS_CLIENT_SECRET", "User")
    }
}

$env:API_URL = $ApiUrl
$env:POLL_INTERVAL_MS = "$PollIntervalMs"
if ($HttpPort -gt 0) {
    $env:BRIDGE_HTTP_PORT = "$HttpPort"
}

Push-Location $BridgeDir
try {
    if (-not (Test-Path (Join-Path $BridgeDir "node_modules"))) {
        npm install
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    if ($ListGroups) {
        node src/index.mjs --list-groups
    } else {
        node src/index.mjs
    }
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
