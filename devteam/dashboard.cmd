@echo off
REM Live dev-team dashboard: http://127.0.0.1:7790  (localhost only, read-only)
REM Port 7790 — 7788 is the Learning Tool Dev Team's dashboard; 7789 was
REM amended away (Business Team collision). Both other dashboards may run at
REM the same time as this one.
cd /d "%~dp0"
if "%~1"=="--no-browser" goto server
start "" http://127.0.0.1:7790
:server
node dashboard\serve.mjs
