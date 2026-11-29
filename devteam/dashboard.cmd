@echo off
REM Live dev-team dashboard: http://127.0.0.1:7788  (localhost only, read-only)
REM Stub until Task 6 delivers dashboard\serve.mjs — the server start will
REM fail until then; run.cmd tolerates that (it only starts the dashboard).
cd /d "%~dp0"
if "%~1"=="--no-browser" goto server
start "" http://127.0.0.1:7788
:server
node dashboard\serve.mjs
