// Журнал: всё выводится в командную строку с временем и пишется в файл logs/bot-<дата>.log
// Для каждого запуска — свой файл, его удобно отправить на разбор.
const fs = require('fs')
const path = require('path')
const util = require('util')

const DIR = path.join(__dirname, '..', 'logs')
try { fs.mkdirSync(DIR, { recursive: true }) } catch (_) {}

const pad = n => String(n).padStart(2, '0')
const d = new Date()
const FILE = path.join(DIR, `bot-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}.log`)

const time = () => {
  const t = new Date()
  return `${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}.${String(t.getMilliseconds()).padStart(3, '0')}`
}

const origLog = console.log.bind(console)
const origErr = console.error.bind(console)

function write (level, args) {
  const line = `[${time()}] ${level} ${util.format(...args)}`
  try { fs.appendFileSync(FILE, line + '\n') } catch (_) {}
  return line
}

console.log = (...a) => origLog(write('   ', a))
console.error = (...a) => origErr(write('ERR', a))

const log = (...a) => origLog(write('   ', a))

// Старые логи (старше 7 дней) удаляем
try {
  for (const name of fs.readdirSync(DIR)) {
    const p = path.join(DIR, name)
    if (Date.now() - fs.statSync(p).mtimeMs > 7 * 24 * 3600 * 1000) fs.unlinkSync(p)
  }
} catch (_) {}

module.exports = { log, FILE }
