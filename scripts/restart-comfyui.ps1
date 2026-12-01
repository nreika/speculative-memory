# Restart the turbo ComfyUI (port 8001) after a hang: a job stuck inside a kernel keeps the queue blocked and neither
# POST /interrupt nor POST /queue {"clear":true} removes it (2026-10-17: 7 h of failed captures).
#   1) stop the python.exe that LISTENs on :8001 and its parent python.exe (the venv launcher)
#   2) start it again with scripts\start-comfy8001.ps1 (hidden; logs in qwen21-turbo-lab\runtime\comfy8001-autostart*.log)
#   3) wait up to 75 s for GET /queue; exit 0 = answering, 2 = still down
# The Node server calls this itself (server/generation/comfyWatchdog.ts) and never while a capture is running.
# 2026-11-12: this used to start Comfy Desktop on :8000, which the system no longer uses.
param([int]$Port = 8001, [int]$WaitSec = 75, [switch]$DryRun)
$starter = Join-Path $PSScriptRoot 'start-comfy8001.ps1'

$conn = if ($DryRun) { $null } else { Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 }
$stopAt = Get-Date
if ($conn) {
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($conn.OwningProcess)"
  $parent = if ($proc) { Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.ParentProcessId)" } else { $null }
  if ($proc -and $proc.Name -eq 'python.exe') { Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue; "stopped python $($proc.ProcessId)" }
  if ($parent -and $parent.Name -eq 'python.exe') { Stop-Process -Id $parent.ProcessId -Force -ErrorAction SilentlyContinue; "stopped parent python $($parent.ProcessId)" }
  for ($i = 0; $i -lt 20; $i++) {
    if (-not (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 500
  }
} else { "nothing listening on :$Port" }

if ($DryRun) { "DRY RUN: would run $starter"; exit 0 }
& $starter

for ($i = 0; $i -lt $WaitSec; $i++) {
  try {
    if ((Invoke-WebRequest "http://127.0.0.1:$Port/queue" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200) {
      "ComfyUI answering after $([int]((Get-Date) - $stopAt).TotalSeconds) s"; exit 0
    }
  } catch {}
  Start-Sleep 1
}
"ComfyUI still not answering after $WaitSec s (see qwen21-turbo-lab\runtime\comfy8001-autostart.err.log)"; exit 2
