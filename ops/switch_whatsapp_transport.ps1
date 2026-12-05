[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("queue", "bridge", "meta", "off")]
    [string]$Transport,
    [string]$BridgeUrl = "",
    [string]$MetaPhoneNumberId = "",
    [string]$MetaTemplateName = "",
    [string]$MetaTemplateLang = "",
    [switch]$SetSecrets
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$WorkerDir = Join-Path $RepoRoot "worker"
$WranglerPath = Join-Path $WorkerDir "wrangler.jsonc"

$cfg = Get-Content -Raw $WranglerPath | ConvertFrom-Json
$cfg.vars.WHATSAPP_TRANSPORT = $Transport
if ($MetaTemplateName) { $cfg.vars.META_WHATSAPP_TEMPLATE_NAME = $MetaTemplateName }
if ($MetaTemplateLang) { $cfg.vars.META_WHATSAPP_TEMPLATE_LANG = $MetaTemplateLang }
$jsonOut = $cfg | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText($WranglerPath, $jsonOut + "`r`n", (New-Object System.Text.UTF8Encoding($false)))

$env:NODE_OPTIONS = "--dns-result-order=ipv4first"
$env:CI = "true"
$env:WRANGLER_SEND_METRICS = "false"

Push-Location $WorkerDir
try {
    if ($Transport -eq "bridge" -and $BridgeUrl) {
        $BridgeUrl | npx wrangler secret put WHATSAPP_BRIDGE_URL
    }
    if ($SetSecrets -and $Transport -eq "bridge") {
        npx wrangler secret put WHATSAPP_BRIDGE_TOKEN
    }
    if ($Transport -eq "meta" -and $MetaPhoneNumberId) {
        $MetaPhoneNumberId | npx wrangler secret put META_WHATSAPP_PHONE_NUMBER_ID
    }
    if ($SetSecrets -and $Transport -eq "meta") {
        npx wrangler secret put META_WHATSAPP_ACCESS_TOKEN
    }

    Push-Location (Join-Path $RepoRoot "web")
    try {
        npm run build
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
        Pop-Location
    }

    npx wrangler deploy
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
