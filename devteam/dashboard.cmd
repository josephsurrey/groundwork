@echo off
REM Live dev-team dashboard: http://127.0.0.1:7789  (localhost only, read-only)
REM Port 7789 — 7788 is the Learning Tool Dev Team's dashboard; both may run
REM at the same time.
cd /d "%~dp0"
if "%~1"=="--no-browser" goto server
start "" http://127.0.0.1:7789
:server
node dashboard\serve.mjs
