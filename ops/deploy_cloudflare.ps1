<#
.SYNOPSIS
  Provision or deploy the standalone variqo-site-issues Cloudflare D1 database, Web assets, and Worker.
  Dry-run by default: prints exact commands unless -Execute is supplied.
#>
[CmdletBinding()]
param(
    [switch]$Execute,
    [switch]$CreateDatabase
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$WebDir = Join-Path $RepoRoot "web"
$WorkerDir = Join-Path $RepoRoot "worker"

$Steps = @()
if ($CreateDatabase) {
    $Steps += "Push-Location '$WorkerDir'; npx wrangler d1 create variqo-site-issues; Pop-Location"
}
$Steps += @(
    "Push-Location '$WebDir'; npm run build; Pop-Location",
    "Push-Location '$WorkerDir'; npx wrangler d1 migrations apply variqo-site-issues --remote; Pop-Location",
    "Push-Location '$WorkerDir'; npx wrangler deploy; Pop-Location"
)

Write-Output "=== Variqo Site Issues Cloudflare Deploy Plan ==="
foreach ($s in $Steps) { Write-Output "  $s" }
Write-Output ""
Write-Output "Reminder: configure secrets once on the Worker before first live use:"
Write-Output "  npx wrangler secret put RUNNER_TOKEN"
Write-Output "  npx wrangler secret put ACCESS_RUNNER_CLIENT_ID   (if protected by Cloudflare Access)"
Write-Output "And ensure database_id + ACCESS_TEAM_DOMAIN + ACCESS_AUD are set in worker/wrangler.jsonc."

if (-not $Execute) {
    Write-Output "DryRun: pass -Execute to run these steps."
    exit 0
}

foreach ($s in $Steps) {
    Invoke-Expression $s
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
