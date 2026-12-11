// Распознавание команд владельца. Слеш не обязателен, есть русские варианты.
//   статус / status                  — статус бота
//   кик / kick                       — бот выходит с сервера
//   зайти / connect                  — бот заходит на сервер
//   капча / captcha                  — найти и прислать капчу
//   логин / login                    — ввести /login с паролем из конфига
//   помощь / help / start / начать   — список команд
//   wanted ник / розыск ник          — /wanted check ник, ответ сервера присылается в чат
//   хист / hist ник [число]          — /hist ник 2 (история наказаний)
//   дюпайпи / dupeip ник             — /dupeip ник (мультиаккаунты)
//   /grant @username / /revoke @username — управление доступом по Telegram-тегу
//   дб / db / доступы                — список помощников с кнопками «забрать доступ»
//   бан / ban ник причина            — /ban ник причина -s
//   разбан / unban ник               — /unban ник -s
//   анварн / unwarn ник              — /unwarn ник -s

const SIMPLE = {
  status: ['status', 'статус'],
  quit: ['kick', 'кик', 'quit', 'выйти'],
  connect: ['connect', 'зайти', 'войти', 'подключись', 'подключиться'],
  farm: ['farm'],
  captcha: ['captcha', 'капча'],
  login: ['login', 'логин'],
  help: ['help', 'start', 'помощь', 'начать', 'команды']
}
const WANTED = ['wanted', 'розыск']
const GRANT = ['grant', 'выдать', 'доступ']
const REVOKE = ['revoke', 'забрать', 'отозвать']
const WEB_ACCESS = new Map([['выдатьа', 'web_grant'], ['забратьа', 'web_revoke']])
const ACCESS_LIST = ['access', 'доступы', 'дб', 'db']
const HIST = ['hist', 'хист', 'история']
const DUPEIP = ['dupeip', 'дюпайпи', 'дюпайп', 'дюп']
const MOD = new Map(Object.entries({ ban: 'ban', бан: 'ban', unban: 'unban', разбан: 'unban', warn: 'warn', варн: 'warn', unwarn: 'unwarn', анварн: 'unwarn' }))

function split (text) {
  const parts = String(text).trim().replace(/^\//, '').split(/\s+/).filter(Boolean)
  return { word: (parts[0] || '').toLowerCase(), args: parts.slice(1) }
}

// Модераторские команды → команда на сервер (всегда с -s)
// Возвращает { command, action, nick, reason } или { error }, либо null.
function modCommand (text) {
  const { word, args: raw } = split(text)
  const action = MOD.get(word)
  if (!action) return null
  const args = raw.join(' ').replace(/\s+-s$/i, '').split(/\s+/).filter(Boolean)
  const nick = args[0]
  if (nick && !/^[A-Za-z0-9_]{3,16}$/.test(nick)) return { error: 'Проверь ник игрока.' }

  if (action === 'ban' || action === 'warn') {
    const reason = args.slice(1).join(' ')
    if (!nick) return { error: `Напиши так: ${word} ник причина` }
    if (!reason) return { action, nick, needsReason: true }
    return { action, nick, reason, command: `/${action} ${nick} ${reason} -s` }
  }
  const ru = action === 'unban' ? 'разбан' : 'анварн'
  if (!nick) return { error: `Напиши так: ${ru} ник` }
  if (args.length > 1) return { error: `Для «${ru}» нужен только ник: ${ru} ник` }
  return { action, nick, command: `/${action} ${nick} -s` }
}

// Общий разбор. Возвращает { type, ... } или null (не команда бота).
function parseCommand (text) {
  const { word, args } = split(text)
  if (!word) return null

  if (word === 'report' && args[0]?.toLowerCase() === 'menu') {
    if (args.length === 1) return { type: 'reports', nick: null }
    if (/^[A-Za-z0-9_]{3,16}$/.test(args[1]) && (args.length === 2 || (args.length === 3 && /^cheat$/i.test(args[2])))) {
      return { type: 'reports', nick: args[1] }
    }
    return { type: 'error', error: 'Напиши так: /report menu или /report menu ник cheat' }
  }
  if (!args.length && ['stst', 'статистика', 'стат', 'stats'].includes(word)) return { type: 'stats' }
  if (!args.length && ['фильтр', 'фильтры', 'filter', 'filters'].includes(word)) return { type: 'filters' }

  if (args.length === 0 && ACCESS_LIST.includes(word)) return { type: 'access_list' }
  if (WEB_ACCESS.has(word)) {
    return { type: WEB_ACCESS.get(word), who: String(text).trim().replace(/^\/?\S+\s*/, '') }
  }
  if (GRANT.includes(word) || REVOKE.includes(word)) {
    // Кому: Telegram @username (пользователь предварительно должен открыть бота через /start).
    const who = String(text).trim().replace(/^\/?\S+\s*/, '')
    if (!who) return { type: 'error', error: `Напиши так: /${word === 'выдать' || word === 'доступ' ? 'grant' : 'revoke'} @username` }
    return { type: GRANT.includes(word) ? 'grant' : 'revoke', who }
  }

  if (args.length === 0) {
    for (const [type, words] of Object.entries(SIMPLE)) {
      if (words.includes(word)) return { type }
    }
  }

  if (WANTED.includes(word)) {
    const rest = args[0] && args[0].toLowerCase() === 'check' ? args.slice(1) : args
    if (rest.length !== 1) return { type: 'error', error: 'Напиши так: wanted ник' }
    return { type: 'wanted', nick: rest[0] }
  }

  if (DUPEIP.includes(word)) {
    if (args.length !== 1) return { type: 'error', error: 'Напиши так: дюпайпи ник' }
    return { type: 'dupeip', nick: args[0] }
  }

  if (HIST.includes(word)) {
    if (!args[0] || args.length > 2 || (args[1] && !/^\d+$/.test(args[1]))) return { type: 'error', error: 'Напиши так: хист ник' }
    return { type: 'hist', nick: args[0], limit: args[1] ? Number(args[1]) : null }
  }

  const mod = modCommand(text)
  if (mod) {
    if (mod.error) return { type: 'error', error: mod.error }
    return { type: mod.needsReason ? 'mod_reason' : 'mod', ...mod }
  }

  return null
}

module.exports = { parseCommand, modCommand }
