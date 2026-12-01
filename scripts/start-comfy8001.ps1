# Starts turbo ComfyUI :8001 hidden, unless it is already listening. Used by the desktop icon (launch-main.ps1), the log-on
# task (install-autostart.ps1), restart-comfyui.ps1 and the Node watchdog (server/comfyWatchdog.ts).
# Do not run launch-comfy8001.ps1 through `-Command "& ... *>> log"`: it sets $ErrorActionPreference='Stop',
# and PowerShell 5.1 turns ComfyUI's first stderr INFO line into a terminating error, so it dies at once
# (ComfyUI stayed down after the 2026-11-07 reboot). Here cmd.exe redirects, so stderr stays plain text.
# 2026-11-12: created through Win32_Process.Create, so ComfyUI is NOT a child of the caller: stop-server.ps1 kills the
# Node tree (taskkill /T), and a ComfyUI started by the Node watchdog must survive that.
$ErrorActionPreference = 'Continue'
$labRoot = 'C:\Users\nmrei\claude-code\qwen21-turbo-lab'
$comfyLaunch = Join-Path $labRoot 'launch-comfy8001.ps1'
$outLog = Join-Path $labRoot 'runtime\comfy8001-autostart.log'
$errLog = Join-Path $labRoot 'runtime\comfy8001-autostart.err.log'
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

if (Get-NetTCPConnection -LocalPort 8001 -State Listen -ErrorAction SilentlyContinue) { 'ComfyUI 8001 already running'; exit 0 }
if (-not (Test-Path $comfyLaunch)) { "missing $comfyLaunch"; exit 1 }
New-Item -ItemType Directory -Path (Split-Path $outLog) -Force | Out-Null
foreach ($f in $outLog, $errLog) { if (Test-Path $f) { Move-Item $f "$f.prev" -Force -ErrorAction SilentlyContinue } }
# A log still held by a dying process cannot be rotated: write to a fresh name instead of failing to start.
if (Test-Path $errLog) { $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'; $outLog = $outLog -replace '\.log$', ".$stamp.log"; $errLog = $errLog -replace '\.err\.log$', ".$stamp.err.log" }
$cmd = "cmd.exe /c `"`"$ps`" -NoProfile -ExecutionPolicy Bypass -File `"$comfyLaunch`" > `"$outLog`" 2> `"$errLog`"`""
# ShowWindow=0 (SW_HIDE): no console window over the full-screen output pages.
$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd; CurrentDirectory = $labRoot; ProcessStartupInformation = $si }
if ($r.ReturnValue -ne 0) { "start failed (Win32_Process.Create rc=$($r.ReturnValue))"; exit 1 }
"starting ComfyUI 8001 (pid $($r.ProcessId), log $errLog)"
