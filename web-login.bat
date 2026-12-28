@echo off
chcp 65001 >nul
title Вход в Dash и Tink
cd /d "%~dp0"

if not exist "node_modules" (
  call npm.cmd install --no-audit --no-fund
  if errorlevel 1 goto done
)

call npm.cmd run web:login
:done
pause
