<#
.SYNOPSIS
  Switch https://issues.variqo.in from built-in Team Passcode to Cloudflare Zero Trust (@variqo.in One-time PIN).

.DESCRIPTION
  1. Sets ACCESS_TEAM_DOMAIN and ACCESS_AUD in worker/wrangler.jsonc.
  2. If User env var VARIQO_ACCESS_CLIENT_ID is present on this PC, uploads it as Worker secret ACCESS_RUNNER_CLIENT_ID
     so the daily Python WhatsApp/merger runner passes through Zero Trust Service Auth automatically.
  3. Rebuilds web assets and deploys worker/ to https://issues.variqo.in.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$AccessAud,
    [string]$TeamDomain = "https://rohit-rajak.cloudflareaccess.com",
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$TeamClean = $TeamDomain.Trim().TrimEnd("/")
if ($TeamClean -notmatch '^https://[a-z0-9-]+\.cloudflareaccess\.com$') {
    throw "Invalid TeamDomain format: expected https://<team>.cloudflareaccess.com"
}
if ($AccessAud.Trim() -notmatch '^[A-Za-z0-9]{16,}$') {
    throw "Invalid AccessAud format: expected alphanumeric string >= 16 chars"
}

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$WranglerPath = Join-Path $RepoRoot "worker\wrangler.jsonc"
$WebDir = Join-Path $RepoRoot "web"
$WorkerDir = Join-Path $RepoRoot "worker"

Write-Output "=== Enable Cloudflare Zero Trust on issues.variqo.in ==="
Write-Output "TeamDomain : $TeamClean"
Write-Output "AccessAud  : $($AccessAud.Trim())"

if ($DryRun) {
    Write-Output "DryRun: no files, secrets, or deployments changed."
    exit 0
}

$raw = [System.IO.File]::ReadAllText($WranglerPath)
$raw = [regex]::Replace($raw, '"ACCESS_TEAM_DOMAIN":\s*"[^"]*"', "`"ACCESS_TEAM_DOMAIN`": `"$TeamClean`"")
$raw = [regex]::Replace($raw, '"ACCESS_AUD":\s*"[^"]*"', "`"ACCESS_AUD`": `"$($AccessAud.Trim())`"")
[System.IO.File]::WriteAllText($WranglerPath, $raw, [System.Text.UTF8Encoding]::new($false))

$runnerClientId = [Environment]::GetEnvironmentVariable("VARIQO_ACCESS_CLIENT_ID", "User")
if ($runnerClientId) {
    $psi = [System.Diagnostics.ProcessStartInfo]::new("cmd.exe", "/c npx wrangler secret put ACCESS_RUNNER_CLIENT_ID")
    $psi.WorkingDirectory = $WorkerDir
    $psi.RedirectStandardInput = $true
    $psi.UseShellExecute = $false
    $p = [System.Diagnostics.Process]::Start($psi)
    $p.StandardInput.Write($runnerClientId.Trim())
    $p.StandardInput.Close()
    $p.WaitForExit()
    if ($p.ExitCode -ne 0) { exit $p.ExitCode }
    Write-Output "Uploaded Worker secret ACCESS_RUNNER_CLIENT_ID from VARIQO_ACCESS_CLIENT_ID."
} else {
    Write-Output "Note: VARIQO_ACCESS_CLIENT_ID not set on this PC; set ACCESS_RUNNER_CLIENT_ID manually if using a service token."
}

Push-Location $WebDir
npm run build
$code = $LASTEXITCODE
Pop-Location
if ($code -ne 0) { exit $code }

Push-Location $WorkerDir
npx wrangler deploy
$code = $LASTEXITCODE
Pop-Location
if ($code -ne 0) { exit $code }
