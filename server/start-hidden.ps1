# Starts the leaderboard with no console window. Safe to run repeatedly.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
if (-not (Test-Path $node)) {
  $found = Get-Command node -ErrorAction SilentlyContinue
  if (-not $found) { exit 1 }
  $node = $found.Source
}

function Test-Listening {
  try {
    return [bool](Get-NetTCPConnection -LocalPort 45589 -State Listen -ErrorAction Stop)
  } catch {
    return [bool](netstat -ano | Select-String ':45589\s' | Select-String 'LISTENING')
  }
}

if (Test-Listening) { exit 0 }

# Cloudflare is the only public path; trust the client address its tunnel appends.
$env:C9_TRUST_PROXY = '1'

$logDir = Join-Path $root 'logs'
if (-not (Test-Path $logDir)) {
  New-Item -ItemType Directory -Path $logDir | Out-Null
}
# Append through cmd: Start-Process redirection empties the log, so a restart would erase why the last run stopped.
$log = Join-Path $logDir 'server.log'
if ((Test-Path $log) -and (Get-Item $log).Length -gt 1MB) {
  # A log open in another program must not keep the server down.
  Move-Item -Force $log (Join-Path $logDir 'server.old.log') -ErrorAction SilentlyContinue
}
Start-Process -FilePath $env:ComSpec -ArgumentList "/d /s /c `"`"$node`" index.mjs >> `"$log`" 2>&1`"" -WorkingDirectory $root -WindowStyle Hidden
exit 0
