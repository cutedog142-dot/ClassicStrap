@echo off
setlocal
cd /d "%~dp0"

REM Preferred path: ClassicStrap.exe is our own shell. It starts the local backend
REM and opens the ClassicStrap UI without touching Voidstrap.exe.
if exist "%~dp0ClassicStrap.exe" (
  start "" "%~dp0ClassicStrap.exe"
  exit /b 0
)

REM Fallback if ClassicStrap.exe is missing: start the backend manually and open the UI.
powershell -NoProfile -WindowStyle Hidden -Command ^
  "$ok = $false; try { $r = Invoke-RestMethod 'http://127.0.0.1:38475/api/ping' -TimeoutSec 1; if ($r.ok) { $ok = $true } } catch {}; if (-not $ok) { Start-Process -FilePath 'node' -ArgumentList 'server.js' -WorkingDirectory (Get-Location).Path -WindowStyle Hidden; for ($i=0; $i -lt 60; $i++) { Start-Sleep -Milliseconds 200; try { $r = Invoke-RestMethod 'http://127.0.0.1:38475/api/ping' -TimeoutSec 1; if ($r.ok) { break } } catch {} } }"

set "URL=http://127.0.0.1:38475"
set "EDGE86=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
set "EDGE64=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"

if exist "%EDGE86%" (
  start "" "%EDGE86%" --app=%URL% --window-size=1240,790
  exit /b 0
)
if exist "%EDGE64%" (
  start "" "%EDGE64%" --app=%URL% --window-size=1240,790
  exit /b 0
)
if exist "%CHROME%" (
  start "" "%CHROME%" --app=%URL% --window-size=1240,790
  exit /b 0
)

start "" "%URL%"
