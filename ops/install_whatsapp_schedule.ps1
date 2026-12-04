<#
.SYNOPSIS
  Register or remove daily Windows Scheduled Tasks for Variqo Site Issues WhatsApp updates.
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [switch]$Live,
    [switch]$AttachPdf,
    [switch]$Force,
    [switch]$Uninstall,
    [string]$ChaserIst = "18:05",
    [string]$DigestIst = "19:00",
    [string]$ChaserTaskName = "Variqo Site Issues Chaser",
    [string]$DigestTaskName = "Variqo Site Issues Digest"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$RunnerScript = Join-Path $RepoRoot "ops\run_whatsapp_daily.ps1"
if (-not (Test-Path -LiteralPath $RunnerScript -PathType Leaf)) {
    Write-Error "Runner script not found at $RunnerScript."
    exit 1
}

function ConvertFrom-Ist {
    param([Parameter(Mandatory)][string]$Time)
    $india = [TimeZoneInfo]::FindSystemTimeZoneById("India Standard Time")
    $parts = $Time.Split(":")
    $inIndia = [datetime]::SpecifyKind([datetime]::Today.AddHours([int]$parts[0]).AddMinutes([int]$parts[1]), "Unspecified")
    [TimeZoneInfo]::ConvertTime($inIndia, $india, [TimeZoneInfo]::Local)
}

if ($Uninstall) {
    foreach ($name in @($ChaserTaskName, $DigestTaskName)) {
        if ($DryRun) {
            Write-Output "DryRun   : Would unregister '$name'"
        } elseif (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
            Unregister-ScheduledTask -TaskName $name -Confirm:$false
            Write-Output "removed  Scheduled task '$name'"
        } else {
            Write-Output "missing  Scheduled task '$name' not found"
        }
    }
    exit 0
}

$liveFlag = if ($Live) { " -Live" } else { "" }
$pdfFlag = if ($AttachPdf) { " -AttachPdf" } else { "" }
$chaserCmd = "& '$RunnerScript' -Mode tracker-chaser$liveFlag"
$digestCmd = "& '$RunnerScript' -Mode tracker-send$pdfFlag$liveFlag"
$chaserLocal = ConvertFrom-Ist $ChaserIst
$digestLocal = ConvertFrom-Ist $DigestIst

Write-Output "=== Variqo Site Issues Daily Schedule ==="
Write-Output "RepoRoot : $RepoRoot"
Write-Output "Chaser   : $ChaserIst IST ($($chaserLocal.ToString('HH:mm')) local) -> $chaserCmd"
Write-Output "Digest   : $DigestIst IST ($($digestLocal.ToString('HH:mm')) local) -> $digestCmd"

if ($DryRun) {
    Write-Output "DryRun   : No scheduled tasks modified."
    exit 0
}

$specs = @(
    @{ Name = $ChaserTaskName; Time = $chaserLocal; Cmd = $chaserCmd; Desc = "Variqo Site Issues missing-site chaser ($ChaserIst IST)." },
    @{ Name = $DigestTaskName; Time = $digestLocal; Cmd = $digestCmd; Desc = "Variqo Site Issues isolated CEO/GM digest ($DigestIst IST)." }
)

$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
foreach ($spec in $specs) {
    $existing = Get-ScheduledTask -TaskName $spec.Name -ErrorAction SilentlyContinue
    if ($existing -and -not $Force) {
        Write-Output "exists   Scheduled task '$($spec.Name)' already registered (pass -Force to replace)."
        continue
    }
    $arg = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command `"$($spec.Cmd)`""
    $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $arg -WorkingDirectory $RepoRoot
    $trigger = New-ScheduledTaskTrigger -Daily -At $spec.Time
    $settings = New-ScheduledTaskSettingsSet -WakeToRun -StartWhenAvailable -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $spec.Name -Action $action -Trigger $trigger -Settings $settings `
        -Principal $principal -Description $spec.Desc -Force | Out-Null
    Write-Output "created  Scheduled task '$($spec.Name)' at $($spec.Time.ToString('HH:mm')) local."
}
exit 0
