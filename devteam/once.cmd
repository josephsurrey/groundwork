@echo off
REM One pipeline pass: processes exactly one feature to a terminal state.
cd /d "%~dp0"
node scripts\run.mjs --once
