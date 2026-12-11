#!/bin/sh
# Запуск бота на Linux-хостинге
cd "$(dirname "$0")"
[ -d node_modules ] || npm install --no-audit --no-fund
exec node index.js
