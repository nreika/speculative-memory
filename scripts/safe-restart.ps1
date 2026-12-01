# Safe restart of the Node server (port 3000), between captures only.
#   1) refuse unless the last line of logs\server.log is "[capture] completed|failed|cancelled"
#   2) refuse if the running server started less than 60 s ago (another session just restarted it)
#   3) start via Invoke-CimMethod Win32_Process Create (survives the calling shell), then stop the old PID
#   4) up to 150 s: HTTP answer on :3000 (/api/capture/status). Start again (once) ONLY if the started process has exited;
#      never a second server while the first is still starting (2026-11-06 17:07 duplicate-server incident).
# Prints stop time, recovery time and downtime seconds (put them in the report).
#   -WaitForGapSec N: in chain mode the gap between captures is about 1 s; wait (polling every 0.2 s) up to N s for it here,
#   so no extra process start sits between the check and the restart (2026-11-06 17:30: an outside check kept missing the gap).
param([int]$WaitForGapSec = 0)
$repo = Split-Path -Parent $PSScriptRoot
$log = Join-Path $repo 'logs\server.log'
# QA/logging can append after capture completion. The live manager is authoritative.
try {
  $gapDeadline = (Get-Date).AddSeconds($WaitForGapSec)
  do {
    $captureStatus = Invoke-RestMethod 'http://127.0.0.1:3000/api/capture/status' -TimeoutSec 3
    if (-not $captureStatus.active) { break }
    Start-Sleep -Milliseconds 200
  } while ((Get-Date) -lt $gapDeadline)
  if ($captureStatus.active) { "NOT RESTARTING: capture in progress: $($captureStatus.active.captureId)"; exit 1 }
} catch {
  $last = Get-Content $log -Tail 1
  if ($last -notmatch 'capture\] (completed|failed|cancelled)') { "NOT RESTARTING: capture state unknown. last line: $last"; exit 1 }
}
$c = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($c) {
  $p = Get-Process -Id $c.OwningProcess
  if (((Get-Date) - $p.StartTime).TotalSeconds -lt 60) { "NOT RESTARTING: server started $([int]((Get-Date) - $p.StartTime).TotalSeconds) s ago"; exit 1 }
}
$nodePath = (Get-Command node.exe -ErrorAction Stop).Source
$bootstrap = Join-Path $repo 'scripts\server-bootstrap.mjs'
$cmd = '"' + $nodePath + '" --import tsx "' + $bootstrap + '"'

# ShowWindow=0 (SW_HIDE): the server's console window stays hidden (stop it with stop-server.ps1 or taskkill)
$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
function Start-Server { Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd; CurrentDirectory = $repo; ProcessStartupInformation = $si } }
function Test-Up {
  try { (Invoke-WebRequest 'http://127.0.0.1:3000/api/capture/status' -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { $false }
}
$stopAt = Get-Date
if ($c) { Stop-Process -Id $c.OwningProcess -Force }
$started = Start-Server
"stopped at $($stopAt.ToString('HH:mm:ss')); start rc=$($started.ReturnValue) pid=$($started.ProcessId)"
# 2026-11-06 17:07: the new server took ~100 s to answer and the old "retry after 30 s" started a SECOND server (two capture
# loops; :3000 and :3443 ended up in different processes). A retry is made only when the started process has died; while it
# is alive, wait up to 150 s in total.
$up = $false
$deadline = (Get-Date).AddSeconds(150)
$retried = $false
while (-not $up -and (Get-Date) -lt $deadline) {
  if (Test-Up) { $up = $true; break }
  if (-not (Get-Process -Id $started.ProcessId -ErrorAction SilentlyContinue)) {
    if ($retried) { break }
    "server process $($started.ProcessId) exited before answering; err log tail:"; Get-Content (Join-Path $repo 'logs\server.err.log') -Tail 8
    $started = Start-Server; $retried = $true
    "retry start rc=$($started.ReturnValue) pid=$($started.ProcessId)"
  }
  Start-Sleep 2
}
$upAt = Get-Date
if ($up) { "up at $($upAt.ToString('HH:mm:ss')); downtime $([int]($upAt - $stopAt).TotalSeconds) s" } else { "STILL DOWN after retries; downtime so far $([int]($upAt - $stopAt).TotalSeconds) s"; exit 2 }
