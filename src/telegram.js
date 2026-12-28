// Основной интерфейс проекта — Telegram.
const { randomUUID } = require('node:crypto')
const fs = require('fs')
const path = require('path')
const { Telegraf, Markup, Input } = require('telegraf')
const { Panel } = require('./panel')
const { parseCommand } = require('./commands')
const fmt = require('./messages')
const { auctionSalesText, parseAuctionSale, creditAuctionBatch, auctionBatchesText } = require('./auctionSales')
const { TRAP_SALE, POTION_SALE } = require('./trapSale')
const { reportPhotos } = require('./reports')
const { createWebLogin } = require('./webLogin')
const { createWebLoginPortal } = require('./webLoginPortal')
const { createRustDeskCheck, parseId } = require('./rustdeskCheck')

const HELP = [
  'Команды бота:', '/status — состояние и координаты', '/connect — подключиться', '/quit — отключиться',
  '/captcha — найти капчу', '/login — повторить авторизацию', '/farm — включить/выключить фарм',
  '/report menu ник — скриншоты репортов', '/ah — снимок аукциона Kobro4ka_freedom', 'stst — изображение скорборда', 'фильтры — фильтры игрового чата',
  '/ec, ec, ек — забрать трапки из эндер-сундука',
  '/скрин, скрин — вид от первого лица или открытое меню',
  'ID или /rustdesk ID — проверить подключение RustDesk (например, 123 456 789)',
  '/rustdesk_status — проверить готовность хоста к работе с RustDesk',
  '312 или /an312 — перейти на анархию (укажи нужный номер)',
  '/убрать — снять с аукциона трапки или скрещёнки',
  '/партии — история выставлений и выручка',
  'трапки / trap — выставить «Трапки» по одной штуке',
  'скрещ / скрещенки / зелья — выставить зелья лотами по 8 шт.',
  'wanted ник / hist ник / dupeip ник — проверки игрока',
  'Бан/варн запрашивают причину; разбан/анварн выполняются сразу.',
  'Просто отправь ник игрока — откроется карточка с действиями.',
  'Главный админ: /dash, /tink, /web_status; /grant @username, /revoke @username, /access.',
  'Помощники получают доступ к карточкам и модерации; действия помощников видит главный админ.'
].join('\n')

function makeAgent (url) {
  if (!url) return undefined
  if (url.startsWith('socks')) {
    const { SocksProxyAgent } = require('socks-proxy-agent')
    return new SocksProxyAgent(url)
  }
  const { HttpsProxyAgent } = require('https-proxy-agent')
  return new HttpsProxyAgent(url)
}

async function reportRustDeskCheck (ctx, rustDesk, value) {
  const id = parseId(value)
  if (!id) return ctx.reply('Укажи один числовой ID RustDesk.')
  const label = id.length > 40 ? `${id.slice(0, 24)}…${id.slice(-8)}` : id
  const progressText = frame => `🔎 RustDesk ${label}\nПроверяю подключение${'.'.repeat(frame + 1)}`
  const progressRequest = ctx.reply(progressText(0)).catch(() => null)
  // Launch the connection while Telegram delivers the progress message.
  const checking = Promise.resolve().then(() => rustDesk.check(id)).catch(error => {
    console.error('[rustdesk] ошибка проверки:', error.code || error.name)
    return { error: 'Не удалось завершить проверку подключения.' }
  })
  const progress = await progressRequest
  const edit = text => ctx.telegram.editMessageText(ctx.chat.id, progress.message_id, undefined, text)
  let frame = 0
  let pendingEdit = null
  const animation = setInterval(() => {
    if (!progress || pendingEdit) return
    frame = (frame + 1) % 3
    pendingEdit = edit(progressText(frame)).catch(() => {}).finally(() => { pendingEdit = null })
  }, 1500)
  animation.unref()
  let result
  try {
    result = await checking
  } finally {
    clearInterval(animation)
  }
  const finish = async text => {
    if (pendingEdit) await pendingEdit
    return progress ? edit(text).catch(() => ctx.reply(text)) : ctx.reply(text)
  }
  if (result.error) return finish(`⚠️ RustDesk ${label}\n${result.error}`)
  const statuses = {
    ready: '✅ ID доступен. RustDesk ожидает подтверждения или пароль.',
    unavailable: '❌ Устройство не найдено или недоступно.',
    error: '⚠️ Ошибка подключения RustDesk.'
  }
  const caption = `RustDesk ${label}\n${statuses[result.status]}`
  try {
    try {
      await ctx.replyWithPhoto(Input.fromBuffer(result.png, 'rustdesk-status.png'), { caption })
    } catch (error) {
      await ctx.replyWithDocument(Input.fromBuffer(result.png, 'rustdesk-status.png'), { caption })
    }
    if (pendingEdit) await pendingEdit
    if (progress) return ctx.telegram.deleteMessage(ctx.chat.id, progress.message_id).catch(() => finish(caption))
  } catch (error) {
    return finish(`${caption}\n⚠️ Не удалось отправить снимок.`)
  }
}

function createTelegram (cfg, mc) {
  const tg = new Telegraf(cfg.tgToken, { telegram: { agent: makeAgent(cfg.tgProxy) } })
  const rustDesk = createRustDeskCheck(cfg)
  const OWNER_FILE = path.join(__dirname, '..', 'owner.json')
  const ACCESS_FILE = path.join(__dirname, '..', 'access_tg.json')
  const FILTER_FILE = path.join(__dirname, '..', 'filters_tg.json')
  const USERS_FILE = path.join(__dirname, '..', 'telegram_users.json')
  const raw = String(cfg.ownerId).trim()
  const ownerUsername = raw.startsWith('@') ? raw.slice(1).toLowerCase() : null
  let owner = ownerUsername ? null : raw
  if (ownerUsername) {
    try {
      const saved = JSON.parse(fs.readFileSync(OWNER_FILE, 'utf8'))
      if (saved.username === ownerUsername && saved.id) owner = String(saved.id)
    } catch (_) {}
  }
  let helpers = []
  let webUsers = new Set()
  let knownUsers = {}
  try {
    const saved = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'))
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) knownUsers = saved
  } catch (_) {}
  try {
    const a = JSON.parse(fs.readFileSync(ACCESS_FILE, 'utf8'))
    helpers = Array.isArray(a.users) ? a.users : []
    webUsers = new Set(Array.isArray(a.webUsers) ? a.webUsers.map(String) : [])
  } catch (_) {}
  try {
    const saved = JSON.parse(fs.readFileSync(FILTER_FILE, 'utf8'))
    if (Array.isArray(saved)) mc.chatFilters = saved.filter(x => typeof x === 'string' && x.trim())
  } catch (_) {}
  const saveAccess = () => {
    const tmp = ACCESS_FILE + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify({ users: helpers, webUsers: [...webUsers] }, null, 2))
    fs.renameSync(tmp, ACCESS_FILE)
  }
  const saveUsers = () => {
    const tmp = USERS_FILE + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(knownUsers, null, 2))
    fs.renameSync(tmp, USERS_FILE)
  }
  const saveFilters = () => {
    const tmp = FILTER_FILE + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(mc.chatFilters || [], null, 2))
    fs.renameSync(tmp, FILTER_FILE)
  }
  const isOwner = id => String(id) === String(owner)
  const helperOf = id => helpers.find(x => String(x.id) === String(id))
  const userByUsername = username => {
    const key = String(username || '').replace(/^@/, '').toLowerCase()
    if (!key) return null
    const entry = Object.values(knownUsers).find(x => String(x.username || '').toLowerCase() === key)
    return entry || helpers.find(x => String(x.username || '').toLowerCase() === key) || null
  }
  const resolveTarget = who => {
    const value = String(who || '').trim()
    if (/^\d{5,15}$/.test(value)) return { id: value, username: knownUsers[value]?.username || null }
    const user = userByUsername(value)
    return user ? { id: String(user.id), username: user.username || null } : null
  }
  const canUseWeb = id => isOwner(id) || webUsers.has(String(id))
  const pending = []
  const deliver = fn => {
    if (owner) return fn(owner).catch(e => console.error('[tg] send:', e.message))
    pending.push(fn)
    if (pending.length > 30) pending.shift()
    return Promise.resolve()
  }
  const send = (text, extra) => deliver(id => tg.telegram.sendMessage(id, text, extra))
  const webLogin = createWebLogin(cfg)
  const webLoginPortal = createWebLoginPortal(cfg, webLogin, id => owner !== null && isOwner(id), send)
  const panels = new Map()
  const ref = (chat, message) => ({ chat: String(chat), id: message.message_id, cmid: message.message_id, peer: String(chat) })
  const keyboard = buttons => {
    if (!buttons?.length) return undefined
    const rows = buttons.map(row => (Array.isArray(row) ? row : [row]).map(b => Markup.button.callback(b.label, b.data)))
    return Markup.inlineKeyboard(rows)
  }
  const uiFor = userId => ({
    reportsOnly: !isOwner(userId) && !helperOf(userId),
    sendCard: async (text, buttons = []) => {
      const m = await tg.telegram.sendMessage(userId, text, keyboard(buttons))
      return ref(userId, m)
    },
    editCard: async (r, text, buttons = []) => {
      try {
        await tg.telegram.editMessageText(r.chat, r.id, undefined, text, keyboard(buttons))
      } catch (e) {
        if (!/message is not modified/i.test(e.message)) throw e
      }
    },
    deleteCard: r => tg.telegram.deleteMessage(r.chat, r.id),
    deleteUserMessage: r => tg.telegram.deleteMessage(r.chat, r.id),
    sendReportImages: async (menu, active, onSent) => {
      if (!active()) return
      const photos = reportPhotos(menu, 10)
      for (let i = 0; i < photos.length; i += 10) {
        if (!active()) return
        const media = await Promise.all(photos.slice(i, i + 10).map(async (p, j) => ({
          type: 'photo', media: Input.fromBuffer(p.toBuffer('image/png'), `report-${i + j + 1}.png`),
          ...(i === 0 && j === 0 ? { caption: `📕 Репорты на игрока ${menu.nick}` } : {})
        })))
        const sent = await tg.telegram.sendMediaGroup(userId, media)
        for (const m of sent) await onSent(ref(userId, m))
      }
    }
  })
  function panelFor (id) {
    if (!panels.has(String(id))) {
      panels.set(String(id), new Panel(mc, uiFor(id), {
        notify: isOwner(id) ? null : text => send(`👤 Действие помощника ${helperOf(id)?.name || id}:\n${text}`)
      }))
    }
    return panels.get(String(id))
  }

  // Bind owner securely; an @username is only used to verify the first /start.
  tg.use(async (ctx, next) => {
    if (!ctx.from) return
    const id = String(ctx.from.id)
    const username = String(ctx.from.username || '').replace(/^@/, '').toLowerCase() || null
    knownUsers[id] = { id, username, firstName: ctx.from.first_name || '' }
    const helperRecord = helperOf(id)
    if (helperRecord) { helperRecord.username = username; helperRecord.name = username ? `@${username}` : (ctx.from.first_name || id) }
    try { saveUsers() } catch (error) {
      console.error('[tg] не удалось сохранить список пользователей:', error.message)
    }
    if (!owner) {
      if (!ownerUsername || String(ctx.from.username || '').toLowerCase() !== ownerUsername) return
      owner = id
      try { fs.writeFileSync(OWNER_FILE, JSON.stringify({ username: ownerUsername, id })) } catch (e) { console.error('[tg] owner save:', e.message) }
      for (const fn of pending.splice(0)) await fn(owner).catch(e => console.error('[tg] send:', e.message))
    }
    if (!isOwner(id) && !helperOf(id)) {
      // /start is accepted from a newly granted helper so the bot can message them.
      if (ctx.message?.text?.split(' ')[0] === '/start') return ctx.reply('Профиль зарегистрирован. Доступ пока не выдан. Попроси администратора добавить тебя командой /grant @твой_тег.')
      return
    }
    return next()
  })

  const liveMenus = new Map()
  const sendLiveMenu = (chat, value) => Buffer.isBuffer(value)
    ? tg.telegram.sendPhoto(chat, Input.fromBuffer(value, 'scoreboard.png'))
    : tg.telegram.sendMessage(chat, value)
  async function updateLiveMenu (menu, replace = false) {
    const { chat, type } = menu
    const value = type === 'status' ? mc.statusText() : mc.scoreboardImage() || 'Скорборд сейчас недоступен.'
    const isPhoto = Buffer.isBuffer(value)
    if (!replace && (value === menu.value || (isPhoto && Buffer.isBuffer(menu.value) && value.equals(menu.value)))) return
    if (replace || !menu.id || isPhoto !== Buffer.isBuffer(menu.value)) {
      const previous = menu.id
      const message = await sendLiveMenu(chat, value)
      menu.id = message.message_id
      menu.value = value
      if (previous) await tg.telegram.deleteMessage(chat, previous).catch(e => {
        if (!/message to delete not found/i.test(e.message)) console.error('[tg] delete menu:', e.message)
      })
      return
    }
    try {
      if (isPhoto) {
        await tg.telegram.editMessageMedia(chat, menu.id, undefined, {
          type: 'photo', media: Input.fromBuffer(value, 'scoreboard.png')
        })
      } else {
        await tg.telegram.editMessageText(chat, menu.id, undefined, value)
      }
      menu.value = value
    } catch (e) {
      if (/message to edit not found/i.test(e.message)) {
        menu.id = null
        menu.value = null
      } else if (/message is not modified/i.test(e.message)) {
        menu.value = value
      } else {
        throw e
      }
    }
  }
  function queueLiveMenu (menu, replace) {
    const job = Promise.resolve(menu.job).catch(() => {}).then(() => updateLiveMenu(menu, replace))
    menu.job = job
    return job.catch(e => console.error('[tg] live menu:', e.message)).finally(() => {
      if (menu.job === job) menu.job = null
    })
  }
  function openLiveMenu (ctx, type) {
    const chat = ctx.chat.id
    const key = `${chat}:${type}`
    let menu = liveMenus.get(key)
    if (!menu) {
      menu = { chat, type }
      liveMenus.set(key, menu)
    }
    return queueLiveMenu(menu, true)
  }
  const liveMenuTimer = setInterval(() => {
    for (const menu of liveMenus.values()) {
      if (menu.id && !menu.job) queueLiveMenu(menu, false)
    }
  }, 5000)
  liveMenuTimer.unref()

  tg.start(ctx => ctx.reply(HELP))
  tg.command('help', ctx => ctx.reply(HELP))
  tg.command('status', ctx => isOwner(ctx.from.id) ? openLiveMenu(ctx, 'status') : undefined)
  tg.command('farm', ctx => isOwner(ctx.from.id) ? ctx.reply(mc.toggleFarm()) : undefined)
  tg.command('rustdesk', async ctx => {
    if (!isOwner(ctx.from.id) || ctx.chat?.type !== 'private') return
    const id = ctx.message.text.replace(/^\/rustdesk(?:@\w+)?\s*/i, '')
    return reportRustDeskCheck(ctx, rustDesk, id)
  })
  tg.command('rustdesk_status', async ctx => {
    if (!isOwner(ctx.from.id) || ctx.chat?.type !== 'private') return
    return ctx.reply(await rustDesk.status())
  })
  tg.command('connect', ctx => isOwner(ctx.from.id) ? ctx.reply(mc.start() ? 'Подключаюсь…' : 'Я уже на сервере.') : undefined)
  tg.command('quit', ctx => isOwner(ctx.from.id) ? ctx.reply(mc.stop() ? 'Выхожу с сервера…' : 'Я и так не на сервере.') : undefined)
  tg.command('ah', async ctx => {
    if (!isOwner(ctx.from.id)) return
    try {
      const result = await mc.auction()
      if (result.error) return ctx.reply(`⚠️ Аукцион: ${result.error}`)
      try {
        return await ctx.replyWithPhoto(Input.fromBuffer(result.png, 'auction.png'))
      } catch (e) {
        console.error('[tg] auction photo:', e.message)
        return await ctx.replyWithDocument(Input.fromBuffer(result.png, 'auction.png'))
      }
    } catch (e) {
      console.error('[tg] auction:', e.message)
      return ctx.reply('⚠️ Аукцион: не удалось отправить снимок. Подробности в логе бота.')
    }
  })
  tg.command('captcha', ctx => {
    if (!isOwner(ctx.from.id)) return
    if (!mc.online) return ctx.reply('Бот не на сервере. Нажми /connect')
    mc.findCaptcha(); return ctx.reply('Ищу капчу…')
  })
  tg.command('login', ctx => {
    if (!isOwner(ctx.from.id)) return
    if (!mc.online) return ctx.reply('Бот не на сервере. Нажми /connect')
    const err = mc.manualLogin(); return ctx.reply(err ? `⚠️ Пароль не введён: ${err}` : '🔑 Ввёл пароль')
  })

  const salePricePrompts = new Map()
  const saleRetries = new Map()
  const salePricesFile = path.join(__dirname, '..', 'auction_prices.json')
  let salePrices = {}
  try {
    const saved = JSON.parse(fs.readFileSync(salePricesFile, 'utf8'))
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) salePrices = saved
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[tg] auction prices:', e.message)
  }

  const validPrice = price => /^[1-9]\d*$/.test(price) && Number.isSafeInteger(Number(price))
  const recentPrices = (ownerId, kind) => {
    const entries = salePrices[ownerId]?.[kind]
    return Array.isArray(entries) ? entries.filter(price => typeof price === 'string' && validPrice(price)).slice(0, 3) : []
  }

  async function askSalePrice (ctx, potion, single) {
    const chat = ctx.chat.id
    const kind = potion ? 'potion' : 'trap'
    const prices = recentPrices(String(ctx.from.id), kind)
    const prompt = { kind, single, prices, token: ctx.message.message_id, deadline: Date.now() + 120_000 }
    salePricePrompts.set(chat, prompt)
    const message = potion
      ? 'Введи цену за лот из 8 зелий Скорости III + Силы III.'
      : single
        ? 'Введи цену. Выставлю только одну единицу незеритового лома.'
        : 'Введи цену за одну «Трапку» целым числом. Например: 899999.'
    const buttons = prices.map((price, index) => Markup.button.callback(
      `💰 ${price.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} $`, `sell_price|${prompt.token}|${index}`
    ))
    const sent = await ctx.reply(message, buttons.length ? Markup.inlineKeyboard([buttons]) : undefined)
    prompt.messageId = sent.message_id
  }

  async function sellAtPrice (ctx, prompt, price, respond = (text, extra) => ctx.reply(text, extra)) {
    const potion = prompt.kind === 'potion'
    if (!validPrice(price)) {
      return respond(potion ? 'Укажи целую положительную цену за лот из 8 зелий.' : 'Укажи целую положительную цену за одну «Трапку».')
    }
    const chat = ctx.chat.id
    salePricePrompts.delete(chat)
    saleRetries.delete(chat)
    if (prompt.messageId) {
      tg.telegram.editMessageReplyMarkup(chat, prompt.messageId, undefined, { inline_keyboard: [] }).catch(() => {})
    }
    if (mc.waitingForCaptcha) return respond('Сначала пройди капчу, затем повтори команду продажи.')
    const result = await mc.sellTraps(price, prompt.single ? 1 : undefined, potion ? POTION_SALE : undefined)
    if (result.error) {
      if (!result.retryable) return respond(result.error)
      const token = randomUUID()
      const retry = { token, kind: prompt.kind, single: prompt.single, price }
      saleRetries.set(chat, retry)
      return respond(result.error, Markup.inlineKeyboard([
        Markup.button.callback('🔁 Повторить', `sell_retry|${token}`)
      ]))
    }

    const id = String(ctx.from.id)
    const entries = salePrices[id] ||= {}
    entries[prompt.kind] = [price, ...recentPrices(id, prompt.kind).filter(value => value !== price)].slice(0, 3)
    try {
      fs.writeFileSync(salePricesFile + '.tmp', JSON.stringify(salePrices))
      fs.renameSync(salePricesFile + '.tmp', salePricesFile)
    } catch (e) {
      console.error('[tg] save auction prices:', e.message)
    }
    return respond(potion ? fmt.potionSale(result, price) : fmt.trapSale(result, price))
  }

  tg.action(/^sell_price\|(\d+)\|([0-2])$/, async ctx => {
    if (!isOwner(ctx.from.id)) return ctx.answerCbQuery()
    const prompt = salePricePrompts.get(ctx.chat.id)
    const price = prompt?.prices[Number(ctx.match[2])]
    if (!price || String(prompt.token) !== ctx.match[1] || Date.now() > prompt.deadline) {
      return ctx.answerCbQuery('Запрос цены устарел. Повтори команду продажи.')
    }
    ctx.answerCbQuery().catch(() => {})
    return sellAtPrice(ctx, prompt, price)
  })

  tg.action(/^sell_retry\|([a-f0-9-]{36})$/, async ctx => {
    if (!isOwner(ctx.from.id)) return ctx.answerCbQuery()
    const retry = saleRetries.get(ctx.chat.id)
    if (!retry || retry.token !== ctx.match[1]) return ctx.answerCbQuery('Повтор уже использован или устарел.')
    ctx.answerCbQuery('Повторяю выставление…').catch(() => {})
    return sellAtPrice(ctx, { kind: retry.kind, single: retry.single }, retry.price, (text, extra) =>
      ctx.editMessageText(text, extra || { reply_markup: { inline_keyboard: [] } }))
  })

  const removalPrompts = new Map()
  tg.action(/^auction_remove\|(\d+)\|(trap|potion)$/, async ctx => {
    if (!isOwner(ctx.from.id)) return ctx.answerCbQuery()
    const chat = ctx.chat.id
    if (removalPrompts.get(chat) !== ctx.match[1]) return ctx.answerCbQuery('Выбор уже использован. Напиши /убрать.')
    removalPrompts.delete(chat)
    const potion = ctx.match[2] === 'potion'
    ctx.answerCbQuery('Открываю личный аукцион…').catch(() => {})
    const result = await mc.removeListings(potion ? POTION_SALE : TRAP_SALE)
    const title = potion ? '🧪 Скрещёнки' : '🧱 Трапки'
    const progress = result.count ? `Снято лотов: ${result.count}. Возвращено в инвентарь: ${result.units} шт.` : ''
    const status = result.error
      ? [`⚠️ ${result.error}`, progress].filter(Boolean).join('\n')
      : progress || 'Подходящих лотов на аукционе нет.'
    return ctx.editMessageText(`${title}\n${status}`, { reply_markup: { inline_keyboard: [] } })
  })

  // Generic text/commands and the messenger-independent player panel.
  tg.on('text', async ctx => {
    const id = String(ctx.from.id)
    const text = String(ctx.message.text || '').trim()
    const c = parseCommand(text)
    const reply = value => ctx.reply(value)
    if (isOwner(id)) {
      const chat = ctx.chat.id
      if (mc.waitingForCaptcha && /^\d+$/.test(text)) {
        const r = mc.handleText(text); if (r) return reply(r); return
      }
      if (/^\/?(?:ec|ек)$/i.test(text)) {
        const { count, error } = await mc.collectTraps()
        const message = count ? `📦 Забрано трапок: ${count}.` : ''
        return reply(error ? [message, '⚠️ ' + error].filter(Boolean).join('\n') : message || 'В эндер-сундуке нет трапок.')
      }
      if (/^\/?скрин$/i.test(text)) {
        try {
          const png = mc.screenshot()
          if (!png) return reply('Мир ещё не загружен. Повтори чуть позже.')
          try {
            return await ctx.replyWithPhoto(Input.fromBuffer(png, 'view.png'))
          } catch {
            return await ctx.replyWithDocument(Input.fromBuffer(png, 'view.png'))
          }
        } catch (e) {
          console.error('[tg] screenshot:', e.message)
          return reply('⚠️ Не удалось отправить снимок.')
        }
      }
      if (/^\/?убрать$/i.test(text)) {
        const token = String(ctx.message.message_id)
        removalPrompts.set(chat, token)
        return ctx.reply('Какие товары снять с аукциона?', Markup.inlineKeyboard([
          Markup.button.callback('🧱 Трапки', `auction_remove|${token}|trap`),
          Markup.button.callback('🧪 Скрещёнки', `auction_remove|${token}|potion`)
        ]))
      }
      const batchCommand = /^\/?партии(?:\s+([1-9]\d*))?$/i.exec(text)
      if (batchCommand) {
        await salesQueue
        return reply(auctionBatchesText(auctionSales[id]?.batches || [], Number(batchCommand[1] || 1)))
      }
      const trapCommand = /^(?:\/?трапки|trap)(?:\s+(1))?$/i.exec(text)
      const potionCommand = /^\/?(?:скрещ|скрещ[её]нки|зелья)$/i.test(text)
      if (potionCommand || trapCommand) return askSalePrice(ctx, potionCommand, Boolean(trapCommand?.[1]))
      const prompt = salePricePrompts.get(chat)
      if (prompt && Date.now() > prompt.deadline) salePricePrompts.delete(chat)
      else if (prompt && !c && !text.startsWith('/')) return sellAtPrice(ctx, prompt, text)
    }
    if (isOwner(id) && c?.type === 'filters') {
      const menu = filterInput?.chat === ctx.chat.id ? filterInput : null
      filterInput = null
      if (menu) {
        try { return await showFilters(menu, menu.page) } catch (e) { console.error('[tg] restore filters:', e.message) }
      }
      return showFilters(ctx)
    }
    if (isOwner(id) && filterInput && filterInput.chat === ctx.chat.id && !text.startsWith('/')) {
      const word = text.replace(/\s+/g, ' ').trim()
      const menu = filterInput
      if (!word) return reply('Пустой фильтр не добавлен.')
      if (word.length > 40) return reply('Фильтр должен быть не длиннее 40 символов.')
      if ((mc.chatFilters || []).some(w => w.toLowerCase() === word.toLowerCase())) return reply('Такой фильтр уже есть.')
      mc.chatFilters = [...(mc.chatFilters || []), word]; saveFilters()
      filterInput = null
      await ctx.deleteMessage().catch(e => console.error('[tg] delete filter input:', e.message))
      return showFilters(menu, Math.floor((mc.chatFilters.length - 1) / 6))
    }
    const panel = panelFor(id)
    if (!text) return

    if (/^\/(dash|tink|web_status)$/i.test(text)) {
      if (!canUseWeb(id)) return
      const key = text.slice(1).toLowerCase()
      let result
      try {
        if (isOwner(id) && key !== 'web_status') {
          const url = webLoginPortal.url(key)
          if (!url) return reply('Для входа внутри Telegram включи HTTPS-домен в настройках Bothost (вкладка «Домен»).')
          if (ctx.chat.type !== 'private') return reply('Открой личный диалог с ботом для авторизации.')
          return ctx.reply(`Вход в ${key === 'dash' ? 'Dash' : 'Tink'}. Открой окно, войди через FunID и сохрани сессию.`, Markup.inlineKeyboard([Markup.button.webApp('🔐 Войти через FunID', url)]))
        }
        else if (isOwner(id)) result = (await webLogin.check()).join('\n')
        else {
          result = (await webLogin.status(key === 'web_status' ? undefined : key)).join('\n')
          if (!isOwner(id)) result += '\nВход через FunID подтверждает владелец.'
        }
      } catch (e) {
        console.error('[tg-web] browser:', e.name)
        result = isOwner(id) ? 'Не удалось открыть сайт. Проверь доступность Chrome или удалённого браузера.' : 'Состояние сайта пока недоступно.'
      }
      return reply(result)
    }
    if (c?.type === 'web_grant' || c?.type === 'web_revoke') {
      if (!isOwner(id)) return
      const target = resolveTarget(c.who)
      if (!target) return reply('Не нашёл пользователя. Он должен хотя бы один раз открыть бота командой /start. Укажи его @тег.')
      if (target.id === id) return reply('У владельца уже есть доступ.')
      const grant = c.type === 'web_grant'
      if (grant) webUsers.add(target.id); else webUsers.delete(target.id)
      saveAccess()
      return reply(grant ? `Доступ к Dash и Tink выдан ${target.username ? '@' + target.username : 'ID ' + target.id}.` : `Доступ к Dash и Tink для ${target.username ? '@' + target.username : target.id} отозван.`)
    }
    if (c?.type === 'grant' || c?.type === 'revoke') {
      if (!isOwner(id)) return
      const target = resolveTarget(c.who)
      if (!target) return reply('Не нашёл пользователя. Он должен хотя бы один раз открыть бота командой /start. Формат: /grant @username.')
      if (target.id === id) return reply('Это ты — у тебя полный доступ.')
      if (c.type === 'grant') {
        if (helperOf(target.id)) return reply(`У ${target.username ? '@' + target.username : target.id} уже есть доступ.`)
        const name = target.username ? `@${target.username}` : (knownUsers[target.id]?.firstName || target.id)
        helpers.push({ id: target.id, username: target.username, name }); saveAccess()
        tg.telegram.sendMessage(target.id, fmt.helperWelcome).catch(() => {})
        return reply(`Доступ выдан ${target.username ? '@' + target.username : 'Telegram ID ' + target.id}.`)
      }
      if (!helperOf(target.id)) return reply(`У ${target.username ? '@' + target.username : target.id} нет доступа.`)
      helpers = helpers.filter(x => String(x.id) !== target.id); panels.delete(target.id); saveAccess()
      tg.telegram.sendMessage(target.id, fmt.helperRevoked).catch(() => {})
      return reply(`Доступ для ${target.username ? '@' + target.username : target.id} отозван.`)
    }
    if (c?.type === 'access_list') {
      const buttons = helpers.map(h => [{ label: `🚫 ${h.name}`.slice(0, 40), data: `revoke|${h.id}` }])
      return ctx.reply(fmt.accessPanel(helpers), keyboard(buttons))
    }
    if (c?.type === 'reports') {
      if (c.nick) return panel.reports(c.nick)
      return reply('Укажи ник: /report menu PlayerName cheat')
    }
    if (!isOwner(id)) {
      if (c?.type === 'stats' || c?.type === 'filters' || c?.type === 'farm') return
      if (Panel.isNick(text) && !c) return panel.onNick(text)
      if (await panel.onReason(text, ref(ctx.chat.id, ctx.message))) return
      if (await panel.onNick(text)) return
      return reply(fmt.helperHint)
    }
    if (c?.type === 'farm') return reply(mc.toggleFarm())
    if (c?.type === 'stats') return openLiveMenu(ctx, 'stats')
    if (await panel.onReason(text, ref(ctx.chat.id, ctx.message))) return
    if (!c && !/^\d{3}$/.test(text) && parseId(text) !== null) {
      if (ctx.chat?.type !== 'private') return
      return reportRustDeskCheck(ctx, rustDesk, text)
    }
    if (c) {
      switch (c.type) {
        case 'help': return reply(HELP)
        case 'status': return openLiveMenu(ctx, 'status')
        case 'connect': return reply(mc.start() ? 'Подключаюсь…' : 'Я уже на сервере.')
        case 'quit': return reply(mc.stop() ? 'Выхожу с сервера…' : 'Я и так не на сервере.')
        case 'error': return reply(c.error)
        case 'captcha': if (!mc.online) return reply('Бот не на сервере. Нажми /connect'); mc.findCaptcha(); return reply('🧩 Ищу капчу…')
        case 'login': if (!mc.online) return reply('Бот не на сервере. Нажми /connect'); { const e = mc.manualLogin(); return reply(e ? `⚠️ ${e}` : '🔑 Ввёл пароль') }
        case 'wanted': return panel.wanted(c.nick)
        case 'hist': return panel.hist(c.nick, null, c.limit)
        case 'dupeip': return panel.dupeip(c.nick)
        case 'mod_reason': return panel.askReason(c.action, c.nick)
        case 'mod': {
          const err = mc.runCommand(c.command)
          return reply(err || fmt.result(c.action, c.nick, c.reason))
        }
      }
    }
    if (await panel.onNick(text)) return
    const r = mc.handleText(text)
    if (r) return reply(r)
  })

  async function showFilters (ctxOrRef, page = 0, note = '') {
    const words = mc.chatFilters || []
    const size = 6
    const total = Math.max(1, Math.ceil(words.length / size))
    page = Math.max(0, Math.min(page, total - 1))
    const displayed = words.slice(page * size, (page + 1) * size)
    const rows = displayed.map(w => [{ text: `✖ ${w}`.slice(0, 60), callback_data: `filter_remove|${words.indexOf(w)}` }])
    const controls = [{ text: '➕ Добавить', callback_data: `filter_add|${page}` }]
    if (page > 0) controls.unshift({ text: '◀', callback_data: `filter_page|${page - 1}` })
    if (page + 1 < total) controls.push({ text: '▶', callback_data: `filter_page|${page + 1}` })
    rows.push(controls)
    const body = ['💬 Фильтры чата', note, ...displayed.map(w => `• ${w}`), words.length ? 'Нажми на фильтр, чтобы удалить.' : 'Фильтров пока нет.', `${page + 1}/${total}`].filter(Boolean).join('\n')
    if (typeof ctxOrRef.reply === 'function') return ctxOrRef.reply(body, { reply_markup: { inline_keyboard: rows } })
    return tg.telegram.editMessageText(ctxOrRef.chat, ctxOrRef.id, undefined, body, { reply_markup: { inline_keyboard: rows } })
  }
  let filterInput = null
  tg.action(/^filter_(page|add|remove)\|(.+)$/, async ctx => {
    if (!isOwner(ctx.from.id)) return ctx.answerCbQuery()
    const [, kind, value] = ctx.match
    const page = Number(value) || 0
    await ctx.answerCbQuery()
    if (kind === 'add') {
      filterInput = { page, chat: ctx.chat.id, id: ctx.callbackQuery.message.message_id }
      return ctx.editMessageText('Напиши слово или фразу для фильтра.', Markup.inlineKeyboard([[Markup.button.callback('✖ Отмена', `filter_page|${page}`)]]))
    }
    if (kind === 'remove') {
      mc.chatFilters = (mc.chatFilters || []).filter((w, i) => i !== Number(value))
      saveFilters()
    }
    filterInput = null
    return showFilters({ chat: ctx.chat.id, id: ctx.callbackQuery.message.message_id }, kind === 'page' ? page : Math.floor(page / 6))
  })

  tg.action(/^revoke\|(\d+)$/, async ctx => {
    if (!isOwner(ctx.from.id)) return ctx.answerCbQuery()
    const id = ctx.match[1]
    helpers = helpers.filter(x => String(x.id) !== id); panels.delete(id); saveAccess()
    await ctx.answerCbQuery('Доступ отозван')
    return ctx.editMessageText(fmt.accessPanel(helpers))
  })
  tg.action('reconnect', async ctx => {
    if (!isOwner(ctx.from.id)) return ctx.answerCbQuery()
    await ctx.answerCbQuery().catch(() => {})
    await ctx.editMessageReplyMarkup(undefined).catch(() => {})
    await ctx.reply(mc.start() ? '🔄 Перезахожу…' : 'Я уже на сервере.')
  })
  tg.action(/^(ban|unban|warn|unwarn|wanted|hist|dupeip|reports|cancel)\|([A-Za-z0-9_]{3,16})$/, async ctx => {
    await ctx.answerCbQuery().catch(() => {})
    const p = panelFor(String(ctx.from.id))
    return p.onButton(ref(ctx.chat.id, ctx.callbackQuery.message), `${ctx.match[1]}|${ctx.match[2]}`)
  })

  mc.on('status', text => send(text))
  mc.on('ready', info => send(fmt.ready(info)))
  mc.on('switch_start', num => send(fmt.switchStart(num)))
  mc.on('switched', info => send(fmt.switched(info)))
  mc.on('switch_failed', info => send(fmt.switchFailed(info)))
  const salesFile = path.join(__dirname, '..', 'auction_sales.json')
  let auctionSales = {}
  try {
    auctionSales = JSON.parse(fs.readFileSync(salesFile, 'utf8')) || {}
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[tg] auction sales state:', e.message)
  }
  const saveSales = () => {
    fs.writeFileSync(salesFile + '.tmp', JSON.stringify(auctionSales))
    fs.renameSync(salesFile + '.tmp', salesFile)
  }
  let salesQueue = Promise.resolve()
  const recordSales = (sales, listing) => deliver(id => {
    salesQueue = salesQueue.then(async () => {
      if (listing || !auctionSales[id]) {
        auctionSales[id] = {
          batches: auctionSales[id]?.batches || [],
          trap: { count: 0, cents: '0' },
          potion: { count: 0, purchases: 0, cents: '0' }
        }
      }
      const entry = auctionSales[id]
      const batches = entry.batches ||= []
      if (listing) batches.push({ ...listing, sold: 0 })
      for (const sale of sales) {
        const totals = entry[sale.kind]
        if (sale.kind === 'potion') totals.purchases = (totals.purchases ?? Math.floor(totals.count / 8)) + 1
        totals.count += sale.count
        totals.cents = String(BigInt(totals.cents) + sale.cents)
        creditAuctionBatch(batches, sale)
      }
      saveSales()
      const message = auctionSalesText(entry)
      if (entry.messageId) {
        try {
          await tg.telegram.editMessageText(id, entry.messageId, undefined, message)
          return
        } catch (e) {
          if (/message is not modified/i.test(e.message)) return
          if (!/message to edit not found/i.test(e.message)) throw e
        }
      }
      entry.messageId = (await tg.telegram.sendMessage(id, message)).message_id
      saveSales()
    }).catch(e => console.error('[tg] auction sales:', e.message))
    return salesQueue
  })
  mc.on('auction_sale', sale => recordSales([sale]))
  mc.on('auction_listed', listing => recordSales([], listing))
  // McSession уже применяет FORWARD_REGEX и пользовательские фильтры.
  mc.on('chat', async text => {
    const chatLines = []
    const sales = []
    for (const line of text.split('\n')) {
      const sale = parseAuctionSale(line, 'chat')
      if (sale) sales.push(sale)
      else chatLines.push(line)
    }
    const chat = chatLines.join('\n').trim()
    const updates = sales.length ? recordSales(sales) : undefined
    if (chat) await send(`💬 ${chat}`)
    await updates
  })
  mc.on('login_confirmation', text => send(text))
  const { relayCaptcha } = require('./captchaMessage')
  relayCaptcha(mc, {
    deliver,
    send: async (id, front) => {
      const photo = await tg.telegram.sendPhoto(id, { source: front.png }, { caption: fmt.captcha(front.name) })
      return { chat: id, id: photo.message_id }
    },
    remove: r => tg.telegram.deleteMessage(r.chat, r.id),
    onError: e => { console.error('[tg] captcha:', e.message); return send('Не смог отправить картинку капчи: ' + e.message) }
  })
  mc.on('kicked', reason => send(`❌ Меня выкинуло с сервера.\nПричина: ${reason}`, Markup.inlineKeyboard([Markup.button.callback('🔄 Перезайти', 'reconnect')])))
  mc.on('stopped', () => send('Вышел с сервера.', Markup.inlineKeyboard([Markup.button.callback('🔄 Зайти снова', 'reconnect')])))
  tg.catch(err => console.error('[tg] error:', err))
  return { tg, send, launch: (...args) => tg.launch(...args), stop: signal => tg.stop(signal), close: () => { clearInterval(liveMenuTimer); liveMenus.clear(); webLoginPortal.close(); return webLogin.close() } }
}

module.exports = { createTelegram, reportRustDeskCheck }
