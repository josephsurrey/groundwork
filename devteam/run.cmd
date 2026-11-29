@echo off
REM Groundwork dev team - continuous unattended operation.
REM Runs the orchestrator forever; safe to restart (state is on disk).
title Groundwork Dev Team
:restart
cd /d "%~dp0"
REM keep the live dashboard up (no-op if already running; --no-browser = headless)
start "" /min cmd /c ""%~dp0dashboard.cmd" --no-browser"
node scripts\run.mjs --loop
echo.
echo Orchestrator exited (%date% %time%). Restarting in 60 seconds...
timeout /t 60 /nobreak >nul
goto restart
