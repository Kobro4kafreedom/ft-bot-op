@echo off
chcp 65001 >nul
title Бот FunTime
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js не установлен. Скачай с https://nodejs.org и запусти этот файл снова.
  pause
  exit /b 1
)

if not exist ".env" (
  echo Нет файла .env — скопируй .env.example в .env и заполни.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Устанавливаю библиотеки...
  call npm.cmd install --no-audit --no-fund
  if errorlevel 1 (
    echo Не удалось установить библиотеки.
    pause
    exit /b 1
  )
)

:loop
echo.
echo ===== Запуск бота %date% %time% =====
node index.js
echo.
echo Бот остановился. Перезапуск через 5 секунд... (закрой окно, чтобы выйти)
timeout /t 5 /nobreak >nul
goto loop
