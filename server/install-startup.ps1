# Installs a hidden at-startup + 5-minute watchdog task that runs whether or not anyone is signed in.
# Self-elevates: Windows only lets an administrator register that kind of task.
$ErrorActionPreference = 'Stop'

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]$identity
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  $self = $MyInvocation.MyCommand.Path
  $setup = Start-Process powershell.exe -Verb RunAs -ArgumentList "-ExecutionPolicy Bypass -File `"$self`"" -Wait -PassThru
  if ($setup.ExitCode -ne 0) { Write-Host "Setup failed (exit code $($setup.ExitCode))." } else { Write-Host 'Setup finished.' }
  exit $setup.ExitCode
}

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbs = Join-Path $root 'start-hidden.vbs'
$taskName = 'ClearNine Leaderboard'

$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "//B //nologo `"$vbs`"" -WorkingDirectory $root

$startup = New-ScheduledTaskTrigger -AtStartup
$watch = New-ScheduledTaskTrigger -Once -At (Get-Date).Date.AddMinutes(1)
$watch.Repetition = (
  New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
).Repetition

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -DontStopOnIdleEnd `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 2) `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -Hidden

$taskPrincipal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType S4U -RunLevel Limited

# -Force replaces an earlier version, so a failure here leaves that one in place.
Register-ScheduledTask -Force `
  -TaskName $taskName `
  -Action $action `
  -Trigger @($startup, $watch) `
  -Settings $settings `
  -Principal $taskPrincipal `
  -Description 'Hidden ClearNine leaderboard. Starts with Windows and again every 5 minutes if port 45589 is down.' | Out-Null

# Not schtasks: with ErrorActionPreference Stop, its "not found" message ends this script.
Unregister-ScheduledTask -TaskName 'ClearNine Board Hidden' -Confirm:$false -ErrorAction SilentlyContinue

try {
  New-NetFirewallRule -DisplayName 'ClearNine leaderboard 45589' -Direction Inbound -Protocol TCP -LocalPort 45589 -Action Allow -Profile Private -ErrorAction Stop | Out-Null
} catch {
  Write-Host "Firewall rule skipped: $_"
}

Write-Host "Scheduled task '$taskName' is hidden, at startup, and every 5 minutes."
Write-Host "Starting now (no window)..."
# A server that is already running may have older code, and one started at sign-in stops at sign-out.
foreach ($id in @(Get-NetTCPConnection -LocalPort 45589 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)) {
  if ((Get-CimInstance Win32_Process -Filter "ProcessId=$id").CommandLine -match 'index\.mjs') {
    Stop-Process -Id $id -Force
    Wait-Process -Id $id -Timeout 10 -ErrorAction SilentlyContinue
  }
}
# Through the task, so the server does not inherit this window's administrator rights.
Start-ScheduledTask -TaskName $taskName
Start-Sleep -Seconds 3
Write-Host "Done. Check https://c9.heezynet.com/health"
