[CmdletBinding()]
param(
    [ValidateSet(
        "validate", "chaser", "digest", "status", "init-template",
        "tracker-init", "tracker-preview", "tracker-send", "tracker-chaser"
    )]
    [string]$Mode = "digest",
    [string]$Date = "",
    [string]$Group = "",
    [string]$Person = "",
    [string]$TrackerFile = "",
    [string]$WebJson = "",
    [string]$ApiUrl = "",
    [switch]$AttachPdf,
    [switch]$Live,
    [string]$Config = "",
    [string]$DbPath = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$PythonCandidates = @(
    (Join-Path $RepoRoot ".venv\Scripts\python.exe"),
    (Join-Path $env:LOCALAPPDATA "variqo-antigravity\venv\Scripts\python.exe")
)
$PythonExe = $PythonCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $PythonExe) {
    $cmd = Get-Command python -ErrorAction SilentlyContinue
    if (-not $cmd) { throw "Python interpreter not found (.venv, shared venv, or PATH)." }
    $PythonExe = $cmd.Source
}

if (-not $DbPath) {
    $DbPath = Join-Path $env:LOCALAPPDATA "variqo-site-issues\data\whatsapp_ops.sqlite"
}

$IsTracker = $Mode -like "tracker-*"
if (-not $Config) {
    $RelCfg = if ($IsTracker) { "whatsapp_tracker_routing.yaml" } else { "whatsapp_routing.yaml" }
    $LocalCfg = Join-Path $RepoRoot "local\config\$RelCfg"
    $Config = if (Test-Path $LocalCfg) { $LocalCfg } else { Join-Path $RepoRoot "config\$RelCfg" }
}

$SubCmd = if ($Mode -eq "digest") { "send-digest" } else { $Mode }
$ArgsList = @("-m", "site_issues_whatsapp", $SubCmd, "--db", $DbPath, "--base-dir", $RepoRoot)
if ($IsTracker) {
    $ArgsList += @("--tracker-config", $Config)
    if ($TrackerFile) { $ArgsList += @("--tracker-file", $TrackerFile) }
    if ($WebJson) { $ArgsList += @("--web-json", $WebJson) }
    if ($ApiUrl) { $ArgsList += @("--api-url", $ApiUrl) }
    if ($Person -and ($Mode -in @("tracker-preview", "tracker-send"))) {
        $ArgsList += @("--person", $Person)
    }
    if ($Mode -in @("tracker-preview", "tracker-send")) {
        $ArgsList += @(
            "--html-dir", (Join-Path $RepoRoot "output\whatsapp\boards"),
            "--pdf-dir", (Join-Path $RepoRoot "output\whatsapp\pdfs")
        )
        if ($AttachPdf) { $ArgsList += "--attach-pdf" }
    }
} else {
    $ArgsList += @("--config", $Config)
    if ($Group -and $Mode -eq "digest") { $ArgsList += @("--group", $Group) }
    if ($Mode -eq "digest") {
        $ArgsList += @("--html-dir", (Join-Path $RepoRoot "output\whatsapp\boards"), "--preview")
    }
}

if ($Date) { $ArgsList += @("--date", $Date) }
if ($Live -and ($Mode -in @("chaser", "digest", "tracker-send", "tracker-chaser"))) {
    $ArgsList += "--live"
}

$env:PYTHONPATH = Join-Path $RepoRoot "python\src"
& $PythonExe @ArgsList
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
