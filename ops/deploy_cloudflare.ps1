<#
.SYNOPSIS
  Provision or deploy the standalone variqo-site-issues Cloudflare D1 database, Web assets, and Worker.
  Dry-run by default: prints exact commands unless -Execute is supplied.
#>
[CmdletBinding()]
param(
    [switch]$Execute,
    [switch]$CreateDatabase,
    [switch]$SkipSmokeTest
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

if (-not $SkipSmokeTest) {
    Write-Output "=== Post-Deploy Live Smoke Probes (tools.variqo.in) ==="
    $checks = @(
        @{ Name = "WhatsApp webhook Access bypass"; Url = "https://tools.variqo.in/api/issues/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=smoke&hub.challenge=1"; Expected = "403" },
        @{ Name = "Signed attachment HMAC route"; Url = "https://tools.variqo.in/api/issues/attachments/smoke?sig=smoke&exp=1"; Expected = "401" },
        @{ Name = "Internal API Access gate"; Url = "https://tools.variqo.in/api/issues/forms/site_issues"; Expected = "302" }
    )
    foreach ($chk in $checks) {
        $code = (& curl.exe -s -o NUL -w "%{http_code}" $chk.Url).Trim()
        if ($code -ne $chk.Expected) {
            Write-Error "Smoke check failed for $($chk.Name): expected HTTP $($chk.Expected), got HTTP $code ($($chk.Url))"
            exit 1
        }
        Write-Output "ok       $($chk.Name) -> HTTP $code"
    }
}
