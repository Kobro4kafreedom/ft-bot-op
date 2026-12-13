// Все тексты сообщений Telegram-бота
const LINE = '━━━━━━━━━━━━━━'

const pad = n => String(n).padStart(2, '0')
const time = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}` }

function duration (ms) {
  const min = Math.floor(ms / 60000)
  if (min < 1) return 'меньше минуты'
  const h = Math.floor(min / 60)
  return h ? `${h} ч ${min % 60} мин` : `${min} мин`
}

const cut = (s, n = 300) => (String(s).length > n ? String(s).slice(0, n) + '…' : String(s))

const formatAmount = value => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')

function trapSale ({ count, remaining, attempted }, price) {
  return [
    '✅ Трапки выставлены на аукцион',
    `Количество: ${count} шт.`,
    `Цена за штуку: ${formatAmount(price)} $`,
    `Общая стоимость: ${formatAmount(BigInt(price) * BigInt(count))} $`,
    `Осталось в инвентаре: ${remaining} шт.`,
    ...(attempted ? [`Выставлено ${count} из ${attempted} лотов.`] : [])
  ].join('\n')
}

function potionSale ({ count, remaining, attempted }, price) {
  return [
    '✅ Скрещённые зелья выставлены на аукцион',
    `Количество: ${count} лот. × 8 шт. (${count * 8} зелий)`,
    `Цена за лот: ${formatAmount(price)} $`,
    `Общая стоимость: ${formatAmount(BigInt(price) * BigInt(count))} $`,
    `Осталось в инвентаре: ${remaining} шт.`,
    ...(attempted ? [`Выставлено ${count} из ${attempted} лотов.`] : [])
  ].join('\n')
}

module.exports = {
  trapSale,
  potionSale,
  LINE,

  connecting: '🔄 Подключаюсь…',
  captcha: name => `🧩 Капча (стена перед прицелом, ${name}).\nНапиши номер сюда — отправлю в чат.`,

  ready: ({ username, anarchy, sec }) =>
    `✅ Бот на сервере\n${LINE}\n🎮 Аккаунт: ${username}\n🌍 Анархия: ${anarchy || '—'}\n⏱ Вход занял: ${sec} сек`,

  switchStart: num => `🔀 Перехожу на анархию ${num}…`,
  switched: ({ num, sec }) => `✅ Ты на анархии ${num}\n${LINE}\n⏱ Переход занял: ${sec} сек`,
  switchFailed: ({ num, current }) =>
    `⚠️ Не удалось подтвердить переход на анархию ${num}${current ? `\nТекущая анархия: ${current}` : ''}`,

  // Карточка игрока
  card: nick => `👤 Игрок: ${nick}\n${LINE}\nВыбери действие:`,
  askReason: (nick, action) => `${action === 'warn' ? '⚠️ Варн' : '🔨 Бан'} игрока ${nick}\n${LINE}\n✍️ Напиши причину следующим сообщением`,
  banned: (nick, reason) => `[♨] ${nick} — выдан бан по причине ${reason}`,
  unbanned: nick => `[♨] ${nick} разбанен`,
  warned: (nick, reason) => `[♨] ${nick} выдано предупреждение по причине ${reason}`,
  unwarned: nick => `[♨] ${nick} предупреждение снято`,
  modName: action => ({ ban: 'Бан', unban: 'Разбан', warn: 'Варн', unwarn: 'Анварн' })[action],
  cancelled: nick => `↩️ Действие с ${nick} отменено`,
  failed: (what, nick, err) => `⚠️ ${what} ${nick} не выполнен\n${LINE}\n${err}`,

  // Итог команды по действию
  result (action, nick, reason) {
    if (action === 'ban') return this.banned(nick, reason)
    if (action === 'unban') return this.unbanned(nick)
    if (action === 'warn') return this.warned(nick, reason)
    return this.unwarned(nick)
  },

  wantedChecking: nick => `🔎 Проверяю розыск: ${nick}…`,
  wanted (nick, res) {
    if (res.error) return `⚠️ Розыск ${nick} не проверен\n${LINE}\n${res.error}`
    if (!res.lines.length) return `🔎 ${nick}: сервер не ответил`
    return `🔎 ${res.lines.join('\n')}`
  },

  histChecking: nick => `📜 Загружаю историю: ${nick}…`,
  // История:
  //   активно: «[дата] ник <причина> + Выдал: кто»   (кто выдал — из всплывающей подсказки)
  //   снято:   «[дата] ник <причина> - Разбанил: кто» (кто снял — из строки истории)
  hist (nick, res) {
    if (res.error) return `⚠️ История ${nick} не получена\n${LINE}\n${res.error}`
    if (!res.entries.length) {
      if (res.other.length) return `📜 История: ${nick}\n${LINE}\n${res.other.join('\n')}`
      return res.header ? `📜 История: ${nick}\n${LINE}\nНаказаний нет` : `📜 ${nick}: сервер не ответил`
    }
    const line = e => {
      // 🟢 — наказание активно, 🔴 — снято. Для варнов/мутов показываем тип: «ВАРН»
      const type = e.type && e.type !== 'БАН' ? `${e.type} ` : ''
      const head = `${e.active ? '🟢' : '🔴'} [${e.date}] ${type}${e.nick} <${e.reason}> ${e.active ? '+' : '-'}`
      if (e.active) {
        const m = e.hover && /Выдал:\s*(\S+)/i.exec(e.hover)
        return `${head} Выдал: ${m ? m[1] : '?'}`
      }
      const m = /^\s*([^:]+):\s*(\S+)/.exec(e.status) // «Разбанен: Bobrila», «Снят: Bobrila»
      const who = m ? m[2] : e.status
      const verb = /разбан/i.test(e.status) ? 'Разбанил' : /размут/i.test(e.status) ? 'Размутил' : 'Снял'
      return m ? `${head} ${verb}: ${who}` : `${head} ${who}`
    }
    return `📜 История: ${nick}\n${LINE}\n${res.entries.map(line).join('\n')}`
  },

  dupeipChecking: nick => `👥 Ищу мультиаккаунты: ${nick}…`,
  dupeip (nick, res) {
    if (res.error) return `⚠️ Мультиаккаунты ${nick} не проверены\n${LINE}\n${res.error}`
    if (!res.lines.length) return `👥 ${nick}: сервер не ответил`
    const accs = res.accounts
    if (!accs.length) return `👥 Мультиаккаунты: ${nick}\n${LINE}\n${res.lines.join('\n')}`
    const ICON = { online: '🟢', offline: '⚪', banned: '🔴', ipban: '🟡', shadow: '⚫' }
    const NAME = { online: 'онлайн', offline: 'оффлайн', banned: 'в бане', ipban: 'бан IP', shadow: 'теневой IP' }
    const icon = a => ICON[a.status] || '⚪'
    const me = a => (a.name.toLowerCase() === nick.toLowerCase() ? ' (проверяемый)' : '')
    // сверху — незаблокированные, ниже отдельно — в бане и бан IP
    const isBanned = a => a.status === 'banned' || a.status === 'ipban'
    const free = accs.filter(a => !isBanned(a))
    const banned = accs.filter(isBanned)
    const list = free.length ? free.map((a, i) => `${i + 1}. ${icon(a)} ${a.name}${me(a)}`).join('\n') : '- Нет других аккаунтов'
    const blist = banned.length
      ? banned.map(a => `- ${icon(a)} ${a.name}${me(a)}${a.status === 'ipban' ? ' (бан IP)' : ''}`).join('\n')
      : '- Нет заблокированных аккаунтов'
    const used = [...new Set(accs.map(a => a.status).filter(Boolean))]
    const legend = used.map(st => `${ICON[st]} ${NAME[st]}`).join(' · ')
    return `👥 Мультиаккаунты: ${nick} (${accs.length})\n${LINE}\n${list}\n\n» Заблокированные аккаунты:\n${blist}` +
      (legend ? `\n\n${legend}` : '')
  },

  help: [
    '📖 Команды бота',
    LINE,
    '👤 ник — карточка игрока с кнопками',
    '🔎 wanted ник — проверить розыск',
    '📜 хист ник — история наказаний',
    '👥 дюпайпи ник — мультиаккаунты (/dupeip)',
    '⛔ бан ник причина',
    '✅ разбан ник',
    '⚠️ варн ник причина',
    '🧹 анварн ник',
    '📕 /report menu — репорты',
    '🌍 505 / an505 / /an505 — перейти на анархию',
    LINE,
    '👮 выдать Telegram_ID — дать доступ помощнику',
    '🚫 забрать Telegram_ID — забрать доступ',
    '📋 дб — помощники (кнопкой можно забрать доступ)',
    LINE,
    '📊 статус — состояние бота',
    '🔁 /farm — включить или выключить /ah resell каждые 61 секунду',
    '🧩 капча — найти и прислать капчу',
    '🔑 логин — ввести пароль',
    '⏹ кик — выйти с сервера',
    '▶️ зайти — зайти на сервер',
    LINE,
    'Слеш не обязателен, можно по-русски или по-английски (status, kick, captcha, login, ban…).',
    'Любой другой текст уходит в игровой чат.'
  ].join('\n'),

  // Доступ помощников
  granted: u => `👮 Доступ выдан: ${u.name}\n${LINE}\ntg://user?id=${u.id}\nТеперь он может писать ник игрока и пользоваться карточкой.`,
  alreadyGranted: u => `👮 У ${u.name} уже есть доступ`,
  revoked: u => `🚫 Доступ забран: ${u.name}`,
  notGranted: u => `У ${u.name} и так нет доступа`,
  accessPanel: (list, note) => (note ? `${note}\n\n` : '') + (list.length
    ? `📋 Помощники (${list.length})\n${LINE}\n${list.map((u, i) => `${i + 1}. ${u.name} — tg://user?id=${u.id}`).join('\n')}\n\nНажми на помощника, чтобы забрать доступ.`
    : `📋 Помощников нет\n${LINE}\nВыдать доступ: выдать Telegram_ID`),
  accessList: list => list.length
    ? `📋 Помощники (${list.length})\n${LINE}\n${list.map((u, i) => `${i + 1}. ${u.name} — tg://user?id=${u.id}`).join('\n')}`
    : `📋 Помощников нет\n${LINE}\nВыдать доступ: выдать Telegram_ID`,
  helperWelcome: '👋 Тебе выдан доступ к боту.\nНапиши ник игрока — появятся кнопки действий.',
  helperRevoked: '🚫 Твой доступ к боту забран.',
  helperHint: '✍️ Напиши ник игрока — появятся кнопки действий.',
  helperAction: (name, text) => `👮 Помощник ${name}:\n${text}`,

  kicked: reason => `❌ Бот отключён от сервера\n${LINE}\n📄 Причина: ${cut(reason)}\n🔄 Подключусь снова автоматически.\n🕒 ${time()}`,
  stopped: () => `⏹ Бот вышел с сервера\n${LINE}\n🕒 ${time()}`,

  status (info) {
    let head
    if (!info.online) head = '🔴 Не на сервере'
    else if (info.state === 'working') head = `🟢 На сервере · анархия ${info.anarchy || '—'}`
    else head = `🟡 ${info.stateName}`
    let s = `📊 Статус бота\n${LINE}\n${head}`
    if (info.pos) s += `\n📍 Координаты: ${info.pos.x} ${info.pos.y} ${info.pos.z}`
    if (info.health != null) s += `\n❤️ Здоровье: ${info.health}/20`
    if (info.uptimeMs != null) s += `\n⏱ В сети: ${duration(info.uptimeMs)}`
    if (info.farmEnabled) s += '\n🔁 Фарм включён'
    return s
  },

  buttons: {
    ban: '⛔ Бан',
    warn: '⚠️ Варн',
    reports: '📕 Репорты',
    unban: '✅ Разбан',
    unwarn: '🧹 Анварн',
    wanted: '🔎 Розыск',
    hist: '📜 История',
    dupeip: '👥 Дюпайпи',
    cancel: '✖️ Отмена',
    reconnect: '🔄 Перезайти'
  }
}
