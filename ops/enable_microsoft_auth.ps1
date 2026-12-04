<#
.SYNOPSIS
  Enable Microsoft Entra ID (Azure AD) single sign-on on https://issues.variqo.in (zero OTP/passcode).

.DESCRIPTION
  1. Writes MICROSOFT_TENANT_ID and MICROSOFT_CLIENT_ID into worker/wrangler.jsonc.
  2. Sets Worker secret MICROSOFT_CLIENT_SECRET (prompted securely if -ClientSecret is omitted).
  3. Rebuilds web/ assets and deploys worker/ to https://issues.variqo.in.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$TenantId,
    [Parameter(Mandatory)][string]$ClientId,
    [string]$ClientSecret = "",
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$TenantClean = $TenantId.Trim()
$ClientClean = $ClientId.Trim()
if ($TenantClean -notmatch '^[0-9A-Za-z-]+$') {
    throw "Invalid TenantId format."
}
if ($ClientClean -notmatch '^[0-9A-Za-z-]+$') {
    throw "Invalid ClientId format."
}

if (-not $ClientSecret -and -not $DryRun) {
    $sec = Read-Host -Prompt "Microsoft Entra Client Secret Value (hidden)" -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    try { $ClientSecret = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$WranglerPath = Join-Path $RepoRoot "worker\wrangler.jsonc"
$WebDir = Join-Path $RepoRoot "web"
$WorkerDir = Join-Path $RepoRoot "worker"

Write-Output "=== Enable Microsoft Entra ID SSO on https://issues.variqo.in ==="
Write-Output "TenantId    : $TenantClean"
Write-Output "ClientId    : $ClientClean"
Write-Output "RedirectURI : https://issues.variqo.in/api/v2/auth/microsoft/callback"

if ($DryRun) {
    Write-Output "DryRun: no files, secrets, or deployments modified."
    exit 0
}
if (-not $ClientSecret.Trim()) {
    throw "MICROSOFT_CLIENT_SECRET cannot be empty."
}

$raw = [System.IO.File]::ReadAllText($WranglerPath)
$raw = [regex]::Replace($raw, '"MICROSOFT_TENANT_ID":\s*"[^"]*"', "`"MICROSOFT_TENANT_ID`": `"$TenantClean`"")
$raw = [regex]::Replace($raw, '"MICROSOFT_CLIENT_ID":\s*"[^"]*"', "`"MICROSOFT_CLIENT_ID`": `"$ClientClean`"")
[System.IO.File]::WriteAllText($WranglerPath, $raw, [System.Text.UTF8Encoding]::new($false))

$psi = [System.Diagnostics.ProcessStartInfo]::new("cmd.exe", "/c npx wrangler secret put MICROSOFT_CLIENT_SECRET")
$psi.WorkingDirectory = $WorkerDir
$psi.RedirectStandardInput = $true
$psi.UseShellExecute = $false
$p = [System.Diagnostics.Process]::Start($psi)
$p.StandardInput.Write($ClientSecret.Trim())
$p.StandardInput.Close()
$p.WaitForExit()
if ($p.ExitCode -ne 0) { exit $p.ExitCode }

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
