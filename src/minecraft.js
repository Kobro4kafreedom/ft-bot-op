// Сессия на сервере: вход → (капча → /login, если спросят) → хаб → /an312 → анархия → /key → работа.
// События для мессенджера (только важное):
//   'status'  (text)              — сообщение владельцу (ошибки)
//   'ready'   ({username, anarchy, sec})   — бот зашёл и готов к работе
//   'switch_start' (num) / 'switched' ({num, sec}) / 'switch_failed' ({num, current}) — переход /anNNN
//   'captcha' ({front})           — картинка капчи
//   'captcha_answered' ()        — ответ отправлен в игру
//   'login_confirmation' (text)  — сервер ждёт подтверждения входа
//   'chat'    (text)              — сообщение из игрового чата (по FORWARD_REGEX)
//   'kicked'  (reason)            — бота выкинуло
//   'stopped' ()                  — вышел по команде
// Промежуточные шаги пишутся только в лог.
const EventEmitter = require('events')
const fs = require('node:fs')
const mineflayer = require('mineflayer')
const { CaptchaReader } = require('./captcha')
const { toPlain, findHover, segments, colorKind } = require('./text')
const { modCommand } = require('./commands')
const { Sidebar, renderScoreboard } = require('./scoreboard')
const { isEnderChest, takeTraps } = require('./enderChest')
const { renderView } = require('./view')
const { reportMenu, windowPhoto } = require('./reports')
const { personalAuctionMatches, removeAuctionLots, saleMenuMatches, fillTrapSale, auctionScrapSnapshot, confirmedListingCount, verifyTrapSale, TRAP_SALE } = require('./trapSale')
const { attachProtocolFixes, watchConnection } = require('./mcProtocol')
const { log } = require('./log')
const fmt = require('./messages')
const { parseAuctionSale } = require('./auctionSales')

// «Успешная авторизация» / «Вы уже авторизованы» — значит бот уже в хабе
const AUTH_OK = /успешн\S*\s+авториз|уже авторизован/i
const LOGIN_CONFIRM = /^\[✾\]\s*подтвердите вход через вк или тг:\s*проверьте личные сообщения!$/i
const HUB_WELCOME = /^(?:║\s*)?добро пожаловать на funtime(?:\.su)?[!.]?$/im
const HUB_SITE = /^(?:⚡\s*)?наш сайт funtime\.su[!.]?$/im
const ANARCHY_UNAVAILABLE = /^(?:вы были кикнуты при подключении к серверу[^:\n]+:[^\n]*тех\.?\s*работ|сервер,? на который вы пытаетесь подключиться в данный момент недоступен)/i
const HUB_BOARD = /(?:^|[^а-яёa-z])(?:хаб|лобби|lobby|hub)(?:$|[^а-яёa-z])/i
const ANARCHY_BOARD = /анархия\s*[-–—№:#]?\s*(\d{1,4})(?!\d)/i
const LOGIN_PROMPT = /\/login|\/l\s|войдите|залогинь|введите пароль|авторизуйтесь/i
const CAPTCHA_WRONG = /неверн|неправильн|wrong|incorrect/i
// BotFilter: «Введите номер с картинки в чат»
const CAPTCHA_PROMPT = /введите\s+(номер|код|текст|число)|с картинки|капч/i

const BEFORE_HUB = ['captcha_search', 'captcha', 'login', 'login_confirm']
const BUSY = '⏳ Сейчас идёт переход между серверами — повтори через пару секунд.'
// Номер режима из команды: «/an505», «an505», «/an 505» или просто «505»
const SWITCH_RE = /^\/?(?:an\s*)?(\d{1,4})$/i
const anarchyNum = cmd => { const m = SWITCH_RE.exec(String(cmd || '').trim()); return m ? m[1] : null }

// Задержки входа (мс)
const HUB_DELAY = 150 // после «Успешная авторизация» → команда перехода
const LOGIN_DELAY = 100 // после просьбы ввести пароль → /login
const CAPTCHA_TICK = 250 // как часто искать картинку капчи
const CAPTCHA_SETTLE = 400 // дать докачаться картинке перед отправкой
const ANARCHY_RETRY_DELAY = 10_000
const MAX_AUTO_ANARCHY_ATTEMPTS = 3
const MAINTENANCE_RETRY_DELAY = 120_000
const MAX_MAINTENANCE_DELAY = 15 * 60_000
const READY_DELAY = 3000
const STABLE_ANARCHY_TIME = 30_000
const FARM_INTERVAL = 61_000
const FARM_COOLDOWN = /вы можете переставлять предметы раз в минуту!\s*подождите\s+(\d+)\s*сек/i

class McSession extends EventEmitter {
  static isSwitch (text) { return anarchyNum(text) != null }

  constructor (cfg) {
    super()
    this.cfg = cfg
    this.bot = null
    this.state = 'offline'
    this.timers = new Set()
    this.chatBuffer = []
    this.chatFilters = []
    this.reconnectAttempts = 0
    this.autoAnarchyAttempts = 0
    this.nextAnarchyAttemptAt = 0
    this.maintenanceRetries = 0
    this.chatHooks = new Set() // временные слушатели чата (ответ на /wanted и т.п.)
    this.farmEnabled = false
    if (cfg.farmStateFile) {
      try {
        this.farmEnabled = JSON.parse(fs.readFileSync(cfg.farmStateFile, 'utf8')).enabled === true
      } catch (e) {
        if (e.code !== 'ENOENT') log('[mc] не удалось прочитать состояние фарма:', e.message)
      }
    }
  }

  get online () { return !!this.bot }
  get waitingForCaptcha () {
    return this.state === 'captcha' || (this.state === 'captcha_search' && this.captchaPrompt)
  }

  connect () {
    if (!this.bot || this.state !== 'hub') return this.start()
    this.autoAnarchyAttempts = 0
    this._enterHub(true)
    return true
  }

  start () {
    if (this.bot) return false
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    log(`[mc] подключаюсь к ${this.cfg.host} как ${this.cfg.username}`)
    this.state = 'connecting'
    this.kickReason = null
    this.stopping = false
    if (this.farmEnabled && !this.farmTimer) this._scheduleFarm(FARM_INTERVAL)
    this.endHandled = false
    this.loginSent = false
    this.captchaPrompt = false
    this.spawnCount = 0
    this.loginCount = 0
    this.startedAt = Date.now()
    this.anarchy = null
    this.location = null
    this.navigation = null
    this.sidebar = null
    this.anarchyEntry = null
    this.autoAnarchyAttempts = 0
    this.nextAnarchyAttemptAt = 0
    this.maintenanceRetries = 0

    const bot = mineflayer.createBot({
      host: this.cfg.host,
      port: this.cfg.port,
      username: this.cfg.username,
      version: this.cfg.version,
      auth: 'offline',
      hideErrors: true,
      keepAlive: false
    })
    this.bot = bot
    try {
      this._attach(bot)
    } catch (e) {
      console.error('[mc] ошибка при запуске, отключаюсь:', e)
      try { bot.quit() } catch (_) {}
    }
    return true
  }

  _attach (bot) {
    attachProtocolFixes(bot._client)
    watchConnection(bot._client)
    this.captcha = new CaptchaReader(bot)
    this.sidebar = new Sidebar(bot, () => { if (this.bot === bot) this._observeSidebar() })

    bot._client.on('login', () => {
      this.loginCount++
      if (this.loginCount === 1) {
        this._takeOverResourcePacks(bot)
        // На проверке BotFilter сервер может не прислать «появление в мире» —
        // тогда начинаем искать капчу сами через 2 сек после входа.
        this._later(2000, () => {
          if (this.state === 'connecting') {
            log('[mc] появления в мире нет — начинаю искать капчу сам')
            this._startCaptchaSearch()
          }
        })
      } else {
        this._invalidateLocation()
        this._onWorldChange()
      }
    })

    // --- журнал входа: что присылает сервер, пока бот не зашёл (помогает разобраться с BotFilter) ---
    const entryPackets = new Map()
    bot._client.on('state', (st, old) => {
      log(`[mc] протокол: ${old} → ${st}`)
      if (this.bot !== bot) return
      if (old === 'play' && st !== 'play') this._invalidateLocation()
      if (st === 'play' && this.state === 'login' && !this.loginSent) this._scheduleLogin()
    })
    bot._client.on('packet', (_d, meta) => {
      if (this.state === 'working' || meta.name === 'map_chunk') return
      entryPackets.set(meta.name, (entryPackets.get(meta.name) || 0) + 1)
    })
    bot._client.on('position', p => {
      if (this.state !== 'working') log(`[mc] сервер поставил бота на ${Number(p.x).toFixed(1)} ${Number(p.y).toFixed(1)} ${Number(p.z).toFixed(1)}`)
    })
    const entryTimer = setInterval(() => {
      if (this.bot !== bot || this.state === 'working') return clearInterval(entryTimer)
      const p = bot.entity && bot.entity.position
      log(`[mc] вход: состояние ${this.state}, позиция ${p ? `${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}` : '—'}, пакеты: ${[...entryPackets].map(([k, v]) => `${k}×${v}`).join(', ') || 'нет'}`)
      entryPackets.clear()
    }, 5000)
    bot.once('end', () => clearInterval(entryTimer))
    bot._client.on('respawn', () => this._onWorldChange())
    this._packListener = data => this._onResourcePack(bot, data)
    bot._client.on('add_resource_pack', this._packListener)

    bot.on('spawn', () => this._onSpawn())
    bot.on('messagestr', (msg, position) => this._onChat(msg, position))
    // для разбора ответов на команды нужна и всплывающая подсказка сообщения
    bot.on('message', (jsonMsg, position) => {
      if (!this.chatHooks.size || position === 'game_info') return
      const text = String(jsonMsg.toString()).replace(/§./g, '').trim()
      if (!text) return
      let hover = null
      try { hover = findHover(jsonMsg.json || jsonMsg) || findHover(jsonMsg) } catch (_) {}
      for (const hook of this.chatHooks) hook(text, hover, jsonMsg, position)
    })
    bot.on('kicked', reason => {
      this.kickReason = toPlain(reason) || 'без причины'
      log('[mc] кик:', this.kickReason)
    })
    bot.on('end', reason => this._onEnd(reason))
    bot.on('error', err => console.error('[mc] ошибка:', err && err.message))
  }

  stop () {
    this._stopFarm()
    if (!this.bot && !this.reconnectTimer) return false
    this.stopping = true
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    if (this.bot) this.bot.quit()
    else this.emit('stopped')
    return true
  }

  toggleFarm () {
    const enabled = !this.farmEnabled
    const file = this.cfg.farmStateFile
    if (file) {
      try {
        fs.writeFileSync(file + '.tmp', JSON.stringify({ enabled }))
        fs.renameSync(file + '.tmp', file)
      } catch (e) {
        log('[mc] не удалось сохранить состояние фарма:', e.message)
        return '⚠️ Не удалось сохранить состояние фарма.'
      }
    }
    this.farmEnabled = enabled
    if (!enabled) {
      this._stopFarm()
      return '🔁 Фарм выключен.'
    }
    this._scheduleFarm(FARM_INTERVAL)
    return '🔁 Фарм включён. На анархии отправляю /ah resell каждые 61 секунду.'
  }

  _scheduleFarm (delay) {
    clearTimeout(this.farmTimer)
    this.farmRetryScheduled = delay !== FARM_INTERVAL
    this.farmTimer = setTimeout(() => {
      this._scheduleFarm(FARM_INTERVAL)
      this.farmAwaitingReply = false
      if (this.state === 'working' && !this.stopping && !this.menuDone && !this.trapSaleRunning && this.bot?._client.state === 'play') {
        this.farmAwaitingReply = this._say('/ah resell')
      }
    }, delay)
    this.farmTimer.unref()
  }

  _stopFarm () {
    clearTimeout(this.farmTimer)
    this.farmTimer = null
    this.farmRetryScheduled = false
    this.farmAwaitingReply = false
  }

  // Выполнить команду в игре. Возвращает текст ошибки или null.
  runCommand (command) {
    if (!this.bot) return 'бот не на сервере'
    if (!this._say(command)) return 'идёт переход между серверами, повтори через пару секунд'
    return null
  }

  reports (nick) {
    return this._captureMenu(nick ? `/report menu ${nick} cheat` : '/report menu', window => {
      const menu = reportMenu(window, nick)
      return menu ? () => menu : null
    }, 'репортов')
  }

  auction () {
    return this._captureMenu('/ah Kobro4ka_freedom', window => {
      if (!Array.isArray(window.slots) || reportMenu(window)) return null
      // Auction titles can be localized or show only the active page.
      const size = window.inventoryStart ?? window.slots.length - 36
      if (!Number.isInteger(size) || size < 9 || size > 54 || size % 9 !== 0 || window.slots.length < size) return null
      return () => ({ png: windowPhoto(window, size) })
    }, 'аукциона')
  }

  collectTraps () {
    const bot = this.bot
    if (this.trapSaleRunning || bot?.currentWindow) return { error: 'Игровое меню занято.' }
    return this._captureMenu('/ec', window => {
      if (!isEnderChest(window)) return null
      return active => takeTraps(bot, window, () => active() && this.bot === bot && this.state === 'working')
    }, 'эндер-сундука')
  }

  screenshot () {
    const bot = this.bot
    if (bot?._client.state !== 'play' || !bot.entity?.position) return null
    const menu = bot.currentWindow
    if (menu && menu.inventoryStart > 0 && menu.inventoryStart <= 54 && menu.inventoryStart % 9 === 0) {
      return windowPhoto(menu, menu.inventoryStart)
    }
    return renderView(bot)
  }

  async removeListings (profile) {
    const bot = this.bot
    const username = this.cfg.username
    if (!bot || this.state !== 'working') return { error: 'Бот ещё не на анархии.' }
    if (this.trapSaleRunning || this.menuDone) return { error: 'Уже обрабатываю игровое меню. Повтори чуть позже.' }
    if (bot.currentWindow) return { error: 'Сначала закрой открытое игровое меню.' }
    if (typeof username !== 'string' || !/^[a-z0-9_]{3,16}$/i.test(username)) {
      return { error: 'Не удалось определить Minecraft-ник бота.' }
    }

    const deadline = Date.now() + 65_000
    let count = 0
    let units = 0
    let pending
    let consecutiveFailures = 0
    let slow = false
    this.trapSaleRunning = true
    try {
      while (true) {
        if (this.bot !== bot || this.state !== 'working') return { count, units, error: 'Соединение с аукционом прервалось.' }
        const result = await this._captureMenu(`/ah ${username}`, window => {
          if (!personalAuctionMatches(window, username)) return null
          return async isActive => {
            try {
              return await removeAuctionLots(bot, window, username, profile, isActive, { deadline, pending, slow })
            } finally {
              const current = bot.currentWindow
              if (current !== window && isActive() && bot._client.state === 'play' && personalAuctionMatches(current, username)) {
                try { bot.closeWindow(current) } catch (e) { log('[mc] не закрыл личный аукцион:', e.message) }
              }
            }
          }
        }, 'личного аукциона')
        count += result.count || 0
        units += result.units || 0
        if (!result.error) return { count, units }
        if (!result.pending || bot.currentWindow || Date.now() >= deadline) return { count, units, error: result.error }
        consecutiveFailures = result.count ? 0 : consecutiveFailures + 1
        if (consecutiveFailures >= 3) return { count, units, error: result.error }
        pending = result.pending
        slow = true
        log('[mc] обновляю аукцион после неподтверждённого клика:', result.error)
        await new Promise(resolve => setTimeout(resolve, 750))
      }
    } finally {
      this.trapSaleRunning = false
    }
  }

  async sellTraps (price, maxLots, profile = TRAP_SALE) {
    if (!/^[1-9]\d*$/.test(price) || !Number.isSafeInteger(Number(price))) {
      return { error: 'Укажи целую положительную цену за штуку.' }
    }
    const bot = this.bot
    const username = this.cfg.username
    if (!bot || this.state !== 'working') return { error: 'Бот ещё не на анархии.' }
    if (this.trapSaleRunning || this.menuDone) return { error: 'Уже обрабатываю игровое меню. Повтори чуть позже.' }
    if (bot.currentWindow) return { error: 'Сначала закрой открытое игровое меню.' }
    if (typeof username !== 'string' || !/^[a-z0-9_]{3,16}$/i.test(username)) return { error: 'Не удалось определить Minecraft-ник бота.' }

    const readAuction = () => this._captureMenu(`/ah ${username}`, window => {
      const snapshot = auctionScrapSnapshot(window, username, profile)
      return snapshot ? () => snapshot : null
    }, 'личного аукциона')

    this.trapSaleRunning = true
    let confirmed = 0
    const serverMessages = new Set()
    const onMessage = (message, position) => {
      if (position !== 'system' && position !== 'game_info') return
      const text = String(message).replace(/§./g, '').trim()
      confirmed = confirmedListingCount(text, price) || confirmed
      if (!/аукцион|лот|выстав|продаж|лимит|предмет|нельзя|не удалось|подождите|цен[аыуе]|дорог|превыш|запрещ|невозмож|ошиб/i.test(text)) return
      if (serverMessages.size < 4) serverMessages.add(text.slice(0, 250))
    }
    const onActionBar = message => onMessage(message, 'game_info')
    const withServerMessages = result => {
      if (result.error && serverMessages.size) result.error += `\nОтвет сервера: ${[...serverMessages].join(' / ')}`
      return result
    }
    try {
      const before = await readAuction()
      if (before.error) return { error: `⚠️ Продажа отменена: ${before.error} для проверки исходных лотов.` }

      bot.on('messagestr', onMessage)
      bot.on('actionBar', onActionBar)
      const pending = await this._captureMenu(`/ah sellgui ${price}`, window => {
        if (!saleMenuMatches(window, price)) return null
        return isActive => fillTrapSale(bot, window, isActive, maxLots, profile)
      }, 'продажи')
      if (pending.error) return withServerMessages(pending)

      await new Promise(resolve => setTimeout(resolve, 600))
      if (this.bot !== bot) return { error: '⚠️ Бот переподключился. Проверь аукцион перед повтором.' }
      const after = await readAuction()
      const result = after.error
        ? { error: `⚠️ Не удалось проверить выставление: ${after.error}. Проверь аукцион перед повтором.` }
        : verifyTrapSale(before, after, pending.count, profile, confirmed)
      if (result.error) {
        result.error += `\nКнопка подтверждения: ${pending.confirmation}.`
      }
      if (!result.error) {
        this.emit('auction_listed', { kind: profile === TRAP_SALE ? 'trap' : 'potion', count: result.count, price, at: Date.now() })
      }
      return withServerMessages(result)
    } finally {
      bot.removeListener('messagestr', onMessage)
      bot.removeListener('actionBar', onActionBar)
      this.trapSaleRunning = false
    }
  }

  _captureMenu (command, matchWindow, name) {
    const bot = this.bot
    if (!bot || this.state !== 'working') return Promise.resolve({ error: 'бот ещё не на анархии' })
    if (this.menuDone) return Promise.resolve({ error: 'уже загружаю игровое меню, повтори чуть позже' })
    return new Promise(resolve => {
      let window
      let active = true
      const finish = result => {
        if (!active) return
        active = false
        clearTimeout(timeout)
        bot.removeListener('windowOpen', onWindow)
        this.menuDone = null
        if (window && bot.currentWindow === window && bot._client.state === 'play') {
          try { bot.closeWindow(window) } catch (e) { log('[mc] не закрыл игровое меню:', e.message) }
        }
        resolve(result)
      }
      const onWindow = async opened => {
        try {
          // Mineflayer выдаёт windowOpen после получения начального содержимого слотов.
          const capture = matchWindow(opened)
          if (!capture) return
          window = opened
          clearTimeout(timeout)
          bot.removeListener('windowOpen', onWindow)
          finish(await capture(() => active))
        } catch (e) {
          log('[mc] ошибка игрового меню:', e.message)
          finish({ error: `не удалось обработать меню ${name}` })
        }
      }
      const timeout = setTimeout(() => finish({ error: `сервер не открыл меню ${name}` }), 6000)
      this.menuDone = finish
      bot.on('windowOpen', onWindow)
      if (!this._say(command)) finish({ error: BUSY })
    })
  }

  scoreboardImage () {
    const board = this.bot?._client.state === 'play' && this.sidebar?.snapshot()
    return board ? renderScoreboard(board) : null
  }

  // /wanted check ник → ждём ответ сервера до 5 сек.
  // Возвращает { lines: ['4eshuya_kobrbl оффлайн', ...] } или { error }.
  wanted (nick) {
    return new Promise(resolve => {
      if (!this.bot) return resolve({ error: 'бот не на сервере' })
      if (!this._say(`/wanted check ${nick}`)) return resolve({ error: 'идёт переход между серверами, повтори через пару секунд' })
      const wanted = []
      const other = []
      const nickLow = nick.toLowerCase()
      let settle = null
      let done = false
      const finish = () => {
        if (done) return
        done = true
        this.chatHooks.delete(hook)
        clearTimeout(timeout)
        clearTimeout(settle)
        // «[РОЗЫСК] Игрок 4eshuya_kobrbl оффлайн» → «4eshuya_kobrbl оффлайн»
        const clean = t => t.replace(/^.*?\[\s*РОЗЫСК\s*\]\s*/i, '').replace(/^Игрок\s+/i, '').trim()
        resolve({ lines: (wanted.length ? wanted : other).map(clean) })
      }
      const hook = text => {
        if (/розыск/i.test(text)) wanted.push(text)
        else if (text.toLowerCase().includes(nickLow)) other.push(text)
        else return
        clearTimeout(settle)
        settle = setTimeout(finish, 150) // ждём, не придут ли ещё строки ответа
      }
      this.chatHooks.add(hook)
      const timeout = setTimeout(finish, 5000)
    })
  }

  // /hist ник N → история наказаний.
  // Возвращает { header, entries: [{date, nick, reason, status, active, hover}], other } или { error }.
  hist (nick, limit) {
    const n = limit || this.cfg.histLimit || 2
    return new Promise(resolve => {
      if (!this.bot) return resolve({ error: 'бот не на сервере' })
      if (!this._say(`/hist ${nick} ${n}`)) return resolve({ error: 'идёт переход между серверами, повтори через пару секунд' })
      // «[дата] ник <причина> [статус]» (+ возможные метки вроде [ВАРН] в строке)
      const ENTRY = /^\[(\d{2}\.\d{2}\.\d{4}\s+\d{2}:\d{2}:\d{2})\]\s+(\S+)\s+<(.*)>\s*(.*)$/
      const TYPE = /\[\s*(БАН|ВАРН|МУТ|КИК)(?=[\s\]])/i
      const res = { header: false, entries: [], other: [] }
      const nickLow = nick.toLowerCase()
      let settle = null
      let done = false
      const finish = () => {
        if (done) return
        done = true
        this.chatHooks.delete(hook)
        clearTimeout(timeout)
        clearTimeout(settle)
        log(`[mc] /hist ${nick}: записей ${res.entries.length}, с подсказкой ${res.entries.filter(e => e.hover).length}`)
        for (const e of res.entries) if (e.hover) log('[mc] подсказка:', e.hover.replace(/\n/g, ' | '))
        resolve(res)
      }
      // пришло столько записей, сколько просили, — отвечаем сразу; иначе ждём хвост совсем недолго
      const bump = () => {
        clearTimeout(settle)
        if (res.entries.length >= n) return finish()
        settle = setTimeout(finish, 150)
      }
      const hook = (text, hover) => {
        if (/истори[яи]\s+для/i.test(text)) { res.header = true; return bump() }
        const m = ENTRY.exec(text)
        if (m && res.header) {
          const tags = [...m[4].matchAll(/\[([^\]]+)\]/g)].map(x => x[1].trim())
          const status = tags.find(t => /активн|разбан|снят|анварн|истек|размут/i.test(t)) || tags[tags.length - 1] || ''
          // тип наказания: из строки истории или из первой строки подсказки («[ВАРН] ник»)
          const t = TYPE.exec(m[4]) || (hover && TYPE.exec(hover))
          const type = t ? t[1].toUpperCase() : 'БАН'
          res.entries.push({ date: m[1], nick: m[2], reason: m[3], status, type, active: /^активн/i.test(status), hover })
          return bump()
        }
        // запасной вариант — сервер ответил что-то своё (нет истории, нет прав и т.п.)
        if (!res.header && text.toLowerCase().includes(nickLow)) { res.other.push(text); return bump() }
        if (res.header && /истори|наказан|пуст/i.test(text)) { res.other.push(text); return bump() }
      }
      this.chatHooks.add(hook)
      const timeout = setTimeout(finish, 5000)
    })
  }

  // /dupeip ник → аккаунты с того же IP.
  // FunTime присылает легенду цветов: [Онлайн] [Оффлайн] [В бане] [Бан IP] [Теневой IP],
  // а затем список ников, раскрашенных этими цветами. Раскладываем ники по легенде.
  // Возвращает { lines, accounts: [{ name, status }] } или { error }. status: online|offline|banned|ipban|shadow|null
  dupeip (nick) {
    const STATUS = [
      [/онлайн/i, 'online'], [/оффлайн|офлайн/i, 'offline'], [/в\s*бане|забан/i, 'banned'],
      [/бан\s*ip/i, 'ipban'], [/теневой/i, 'shadow']
    ]
    return new Promise(resolve => {
      if (!this.bot) return resolve({ error: 'бот не на сервере' })
      if (!this._say(`/dupeip ${nick}`)) return resolve({ error: 'идёт переход между серверами, повтори через пару секунд' })
      const res = { lines: [], accounts: [] }
      const legend = new Map() // цвет → статус
      const pending = [] // ники, пришедшие раньше легенды: { name, color }
      const seen = new Set()
      let settle = null
      let done = false
      const byColor = color => {
        const c = String(color || '').toLowerCase()
        if (legend.has(c)) return legend.get(c)
        const k = colorKind(color) // запасной вариант, если легенды нет
        return k === 'red' ? 'banned' : k === 'green' ? 'online' : null
      }
      const finish = () => {
        if (done) return
        done = true
        this.chatHooks.delete(hook)
        clearTimeout(timeout)
        clearTimeout(settle)
        res.accounts = pending.map(p => ({ name: p.name, status: byColor(p.color) }))
        log(`[mc] /dupeip ${nick}: строк ${res.lines.length}, аккаунтов ${res.accounts.length}`)
        resolve(res)
      }
      const hook = (text, hover, jsonMsg, position) => {
        if (position === 'chat') return // сообщения игроков пропускаем
        res.lines.push(text)
        let segs = []
        try { segs = segments(jsonMsg.json || jsonMsg) } catch (_) {}
        log('[mc] dupeip <<', segs.map(x => `${x.text}{${x.color || '-'}}`).join(''))
        // легенда: куски вида «[Онлайн]»
        for (const seg of segs) {
          const m = /^\s*\[([^\]]+)\]\s*$/.exec(seg.text)
          if (!m || !seg.color) continue
          const st = STATUS.find(([re]) => re.test(m[1]))
          if (st) legend.set(String(seg.color).toLowerCase(), st[1])
        }
        // ники берём только из строк без русских букв (заголовок «Сканирование ник:» пропускаем)
        if (!/[а-яё]/i.test(text)) {
          for (const seg of segs) {
            for (const name of seg.text.match(/[A-Za-z0-9_]{3,16}/g) || []) {
              if (/^\d+$/.test(name) || seen.has(name.toLowerCase())) continue
              seen.add(name.toLowerCase())
              pending.push({ name, color: seg.color })
            }
          }
        }
        clearTimeout(settle)
        settle = setTimeout(finish, 300)
      }
      this.chatHooks.add(hook)
      const timeout = setTimeout(finish, 5000)
    })
  }

  // Текст из мессенджера. Возвращает ответ для отправки (или null).
  handleText (text) {
    if (!this.bot) return 'Бот не на сервере. Напиши «зайти»'

    // Ответ на капчу — когда капча показана, любой обычный текст (в т.ч. цифры) идёт ответом
    if (this.waitingForCaptcha && !text.startsWith('/')) {
      return this._answerCaptcha(text) ? `🧩 Отправил ответ на капчу: ${text}` : BUSY
    }

    // Переход на другую анархию: /an505
    const num = anarchyNum(text)
    if (num) {
      const autoEntryStopped = this.state === 'locating' && this.autoAnarchyAttempts >= MAX_AUTO_ANARCHY_ATTEMPTS
      const maintenanceWait = this.state === 'hub_wait' && this.location === 'hub' && this.maintenanceRetries > 0
      if (this.state === 'working' || this.state === 'hub' || maintenanceWait || autoEntryStopped) return this._switchAnarchy(`/an${num}`, num)
      return '⏳ Подожди, бот ещё заходит или переходит на анархию.'
    }

    // Модераторские команды: /ban, /unban, /unwarn
    const mod = modCommand(text)
    if (mod) {
      if (mod.error) return mod.error
      if (mod.needsReason) return `Напиши так: ${fmt.modName(mod.action).toLowerCase()} ник причина`
      if (!this._say(mod.command)) return BUSY
      return fmt.result(mod.action, mod.nick, mod.reason)
    }

    if (!this._say(text)) return BUSY
    return null
  }

  sendLogin () {
    if (!this._say(`/login ${this.cfg.password}`)) return false
    this.loginSent = true
    this.state = 'hub_wait'
    this._later(20000, () => this._goAnarchy())
    return true
  }

  // Команда «логин» от владельца: на этапе входа — продолжаем вход,
  // если бот уже в игре — просто вводим пароль, ничего не меняя.
  manualLogin () {
    if (!this.bot) return 'бот не на сервере'
    const sent = BEFORE_HUB.includes(this.state)
      ? this.sendLogin()
      : this._say(`/login ${this.cfg.password}`)
    return sent ? null : 'идёт переход между серверами, повтори через пару секунд'
  }

  // Повторно поискать капчу (команда /captcha)
  findCaptcha () {
    if (!this.bot) return
    this.prevState = this.state === 'captcha_search' ? (this.prevState || 'working') : this.state
    this.state = 'captcha_search'
    this._waitCaptcha(true)
  }

  // Данные для /status
  statusInfo () {
    const hubStatus = this.maintenanceRetries > 0 ? 'в хабе · жду окончания техработ' : 'в хабе'
    const names = {
      connecting: 'подключаюсь',
      captcha_search: 'зашёл, ищу капчу',
      captcha: 'жду ответ на капчу',
      login: 'жду предложение ввести /login',
      login_confirm: 'жду подтверждение входа в Telegram',
      hub_wait: this.location === 'hub' ? hubStatus : 'жду входа в хаб',
      hub: 'в хабе',
      locating: 'определяю сервер',
      anarchy_wait: this.location === 'hub' ? 'в хабе · жду перехода' : 'перехожу на анархию',
      anarchy_enter: 'захожу на анархию',
      switch_wait: `перехожу на анархию ${this.switchTarget}`
    }
    const info = { online: !!this.bot, state: this.state, stateName: names[this.state] || this.state, anarchy: this.anarchy }
    if (this.farmEnabled) info.farmEnabled = true
    if (this.bot && this.bot.entity && this.state !== 'connecting') {
      const p = this.bot.entity.position
      info.pos = { x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) }
      if (this.bot.health != null) info.health = Math.round(this.bot.health)
    }
    if (this.bot && this.anarchyEntry && this.state === 'working') info.uptimeMs = Date.now() - this.anarchyEntry.since
    return info
  }

  statusText () { return fmt.status(this.statusInfo()) }

  // ---------- внутреннее ----------

  // Отправка в игру (пароль в лог не пишем)
  _say (text) {
    if (!this.bot) return false
    const shown = String(text).replace(/^(\/(?:login|key))\s+.*/i, '$1 ***')
    if (this.bot._client.state !== 'play') {
      // во время перехода между серверами чат слать нельзя — сервер кикает
      log(`[mc] не отправил «${shown}»: идёт переход между серверами`)
      return false
    }
    log('[mc] >>', shown)
    try { this.bot.chat(text) } catch (e) { console.error('[mc] не смог отправить в чат:', e.message); return false }
    return true
  }

  // Ресурспаки принимаем сами, как настоящий клиент: принят → скачан → загружен.
  // Встроенный обработчик mineflayer убираем, чтобы ответы не дублировались.
  _takeOverResourcePacks (bot) {
    for (const l of bot._client.listeners('add_resource_pack')) {
      if (l !== this._packListener) bot._client.removeListener('add_resource_pack', l)
    }
  }

  _onResourcePack (bot, data) {
    const send = result => {
      if (this.bot !== bot) return
      try { bot._client.write('resource_pack_receive', { uuid: data.uuid, result }) } catch (e) { console.error('[mc] ресурспак:', e.message) }
    }
    send(3) // принят
    setTimeout(() => send(4), 50) // скачан
    setTimeout(() => send(0), 100) // загружен
  }

  _later (ms, fn) {
    const t = setTimeout(() => {
      this.timers.delete(t)
      fn()
    }, ms)
    this.timers.add(t)
    return t
  }

  _clearTimers () {
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
  }

  _onSpawn () {
    this.spawnCount++
    if (this.spawnCount === 1) {
      if (!['connecting', 'captcha_search', 'login'].includes(this.state)) return
      this._startCaptchaSearch()
      return
    }
    this._onWorldChange()
  }

  // Смена мира/сервера (переход через прокси)
  _onWorldChange () {
    if (this.state === 'login' && !this.loginSent) {
      // после капчи перекинуло на сервер авторизации
      this._scheduleLogin(3000)
    }
  }

  _scheduleLogin (delay = LOGIN_DELAY) {
    this._later(delay, () => {
      if (this.state === 'login' && !this.loginSent) this.sendLogin()
    })
  }

  // Начать искать капчу (если ещё не ищем). Найденная сразу уходит владельцу.
  _startCaptchaSearch () {
    if (['captcha_search', 'captcha', 'login'].includes(this.state) || !this.bot) return
    this.state = 'captcha_search'
    this._waitCaptcha(false)
  }

  _waitCaptcha (manual) {
    const started = Date.now()
    const tick = () => {
      if (!this.bot || this.state !== 'captcha_search') return
      let res = null
      try { res = this.captcha.detect() } catch (e) { console.error('[captcha]', e) }
      if (res) {
        // даём докачаться остальным кускам карт и рисуем ещё раз
        this._later(CAPTCHA_SETTLE, () => {
          if (!this.bot || this.state !== 'captcha_search') return
          try { res = this.captcha.detect() || res } catch (_) {}
          this.state = 'captcha'
          this.emit('captcha', res)
        })
        return
      }
      if (Date.now() - started > 30000) {
        if (manual) {
          this.emit('status', 'Капчу не нашёл.')
          this.state = this.prevState || 'locating'
          this._observeSidebar()
          return
        }
        if (this.captchaPrompt) {
          // сервер просит капчу, а картинку найти не получилось
          log('[captcha] не нашёл картинку:', this.captcha.diagnostics())
          this.emit('status', '⚠️ Сервер просит ввести капчу, но картинку я не нашёл.\nЕсли знаешь ответ — просто напиши его сюда. Подробности в логе.')
          return
        }
        log('[mc] капчи нет 30 сек — считаю, что уже в хабе')
        this._enterHub()
        return
      }
      this._later(CAPTCHA_TICK, tick)
    }
    this._later(manual ? 0 : CAPTCHA_TICK, tick)
  }

  _answerCaptcha (text) {
    if (!this._say(text)) return false
    this.state = 'login'
    this.emit('captcha_answered')
    // если сервер не попросит /login сам — вводим через 8 сек
    this._scheduleLogin(8000)
    return true
  }

  // Бот в хабе — идём на анархию
  _enterHub (confirmed = false, fromSidebar = false) {
    this.loginSent = true
    this.menuDone?.({ error: 'бот вернулся в хаб' })
    this.anarchy = null
    this.anarchyEntry = null
    if (confirmed) {
      if (!fromSidebar && this.location !== 'hub') this.sidebar?.reset()
      this.location = 'hub'
    }
    if (this.state === 'anarchy_wait' && this.navigation?.kind === 'auto') return
    if (this.state === 'hub' && this.autoAnarchyAttempts >= MAX_AUTO_ANARCHY_ATTEMPTS) return
    if (this.navigation?.kind === 'manual') {
      this.emit('switch_failed', { num: this.navigation.target, current: null })
    }
    if (this.state === 'hub_wait' && this.hubTimer) return
    this.navigation = null
    this.state = 'hub_wait'
    this._scheduleHub()
  }

  _scheduleHub () {
    if (this.hubTimer) return
    const delay = this.autoAnarchyAttempts >= MAX_AUTO_ANARCHY_ATTEMPTS
      ? HUB_DELAY
      : Math.max(HUB_DELAY, this.nextAnarchyAttemptAt - Date.now())
    this.hubTimer = this._later(delay, () => {
      this.hubTimer = null
      this._goAnarchy()
    })
  }

  _cancelHubTimer () {
    clearTimeout(this.hubTimer)
    this.timers.delete(this.hubTimer)
    this.hubTimer = null
  }

  _waitForMaintenance (job) {
    const delay = Math.min(MAX_MAINTENANCE_DELAY, MAINTENANCE_RETRY_DELAY * 2 ** Math.min(this.maintenanceRetries, 3))
    this.maintenanceRetries++
    this.autoAnarchyAttempts = 0
    this.nextAnarchyAttemptAt = Date.now() + delay
    this.navigation = null
    this.location = 'hub'
    this.state = 'hub_wait'
    this._cancelHubTimer()
    this._scheduleHub()
    log(`[mc] ${job.cmd} недоступна, повтор через ${delay / 60_000} мин`)
    if (this.maintenanceRetries === 1) {
      this.emit('status', `⚠️ Сервер ${job.cmd} пока недоступен. Бот ждёт в хабе и повторит вход через 2 минуты.`)
    }
  }

  _goAnarchy () {
    if (!this.bot || this.state !== 'hub_wait') return
    if (this.bot._client.state !== 'play') return this._scheduleHub()
    const cmd = this.cfg.afterHubCommand || '/an312'
    if (this.autoAnarchyAttempts >= MAX_AUTO_ANARCHY_ATTEMPTS) {
      this.state = this.location === 'hub' ? 'hub' : 'locating'
      const location = this.location === 'hub' ? 'Бот в хабе. ' : ''
      log(`[mc] автоматический переход ${cmd} остановлен после ${this.autoAnarchyAttempts} попыток`)
      this.emit('status', `⚠️ Автовход остановлен после ${this.autoAnarchyAttempts} попыток. ${location}Для ручного входа напиши ${cmd}.`)
      return
    }
    const started = Date.now()
    if (started < this.nextAnarchyAttemptAt) return this._scheduleHub()
    const job = { kind: 'auto', target: anarchyNum(cmd), started, cmd }
    const retryDelay = ANARCHY_RETRY_DELAY * 2 ** Math.min(this.autoAnarchyAttempts, 1)
    this.nextAnarchyAttemptAt = started + retryDelay
    this.autoAnarchyAttempts++
    this.navigation = job
    this.state = 'anarchy_wait'
    this._say(cmd)
    this._waitForAnarchy(job)
  }

  _switchAnarchy (cmd, num) {
    if (this.location === 'anarchy' && this.anarchy === num) return `Бот уже на анархии ${num}.`
    if (!this._say(cmd)) return BUSY
    this._cancelHubTimer()
    this.maintenanceRetries = 0
    this.menuDone?.({ error: 'бот меняет анархию' })
    const job = { kind: 'manual', target: num, started: Date.now() }
    this.navigation = job
    this.state = 'switch_wait'
    this.switchTarget = num
    this.emit('switch_start', num)
    this._waitForAnarchy(job)
    return null
  }

  _waitForAnarchy (job) {
    const delay = job.kind === 'auto'
      ? Math.max(ANARCHY_RETRY_DELAY, this.nextAnarchyAttemptAt - Date.now())
      : ANARCHY_RETRY_DELAY
    this._later(delay, () => {
      if (!this.bot || this.navigation !== job) return
      if (Date.now() - job.started < 60000) {
        if (this.state === 'anarchy_enter' && this.anarchyEntry) return this._waitForAnarchy(job)
        if (this.bot._client.state !== 'play') return this._waitForAnarchy(job)
        if (job.kind === 'auto' && this.location !== 'anarchy') {
          this.navigation = null
          this.state = 'hub_wait'
          return this._goAnarchy()
        }
      }
      this.navigation = null
      this.state = this.location === 'hub' ? 'hub' : this.anarchy ? 'working' : 'locating'
      if (job.kind === 'manual') this.emit('switch_failed', { num: job.target, current: this.anarchy })
      else this.emit('status', `⚠️ Не удалось подтвердить переход ${job.cmd}. ${this.location === 'hub' ? 'Бот в хабе.' : 'Уточняю текущий сервер.'}`)
    })
  }

  _invalidateLocation () {
    if (this.farmTimer && this.farmRetryScheduled) this._scheduleFarm(FARM_INTERVAL)
    this.farmAwaitingReply = false
    this.menuDone?.({ error: 'бот переходит между серверами' })
    if (this.state === 'anarchy_enter' && this.anarchyEntry) {
      const phase = this.anarchyEntry.commandSent ? 'после' : 'до'
      log(`[mc] вход на анархию ${this.anarchy} прервался ${phase} отправки команды входа`)
    }
    this.sidebar?.reset()
    this.location = null
    this.anarchy = null
    this.anarchyEntry = null
    if (this.state === 'working' || this.state === 'hub') this.state = 'locating'
  }

  _observeSidebar () {
    if (this.bot?._client.state !== 'play') return
    const title = toPlain(this.sidebar?.current()?.title)
    if (HUB_BOARD.test(title) && this.state !== 'captcha' && !this.captchaPrompt) {
      if (this.location !== 'hub') this._enterHub(true, true)
      return
    }
    const num = ANARCHY_BOARD.exec(title)?.[1]
    if (!num) {
      if (this.location === 'anarchy') {
        this.location = null
        this.anarchy = null
        this.anarchyEntry = null
        if (this.state === 'working') this.state = 'locating'
      }
      return
    }
    const job = this.navigation
    const sameEntry = this.anarchyEntry?.num === num && ['anarchy_enter', 'working'].includes(this.state)
    this.location = 'anarchy'
    this.anarchy = num
    if (sameEntry) return
    this.anarchyEntry = null
    if (job?.target && job.target !== num) return

    this.state = 'anarchy_enter'
    const entry = { num, since: Date.now(), commandSent: false }
    this.anarchyEntry = entry
    log(`[mc] скорборд показал анархию ${num}, жду подтверждения входа`)
    this._later(READY_DELAY, () => {
      if (this.anarchyEntry !== entry || this.state !== 'anarchy_enter' || this.bot?._client.state !== 'play') return
      if (!this.cfg.afterAnarchyCommand) return this._finishAnarchy(entry, job, num)
      if (!this._say(this.cfg.afterAnarchyCommand)) {
        this.anarchyEntry = null
        this.state = 'locating'
        return this.emit('status', '⚠️ Не удалось отправить команду входа на анархии.')
      }
      entry.commandSent = true
      this._later(READY_DELAY, () => this._finishAnarchy(entry, job, num))
    })
  }

  _finishAnarchy (entry, job, num) {
    if (this.anarchyEntry !== entry || this.state !== 'anarchy_enter' || this.bot?._client.state !== 'play') return
    this._cancelHubTimer()
    this.navigation = null
    this.captchaPrompt = false
    this.state = 'working'
    this._later(STABLE_ANARCHY_TIME, () => {
      if (this.anarchyEntry !== entry || this.state !== 'working' || this.bot?._client.state !== 'play') return
      this.autoAnarchyAttempts = 0
      this.nextAnarchyAttemptAt = 0
      this.maintenanceRetries = 0
      this.reconnectAttempts = 0
    })
    const sec = ((Date.now() - (job?.started || this.startedAt || entry.since)) / 1000).toFixed(1)
    log(`[mc] вход на анархию ${num} подтверждён`)
    if (job?.kind === 'manual') this.emit('switched', { num, sec })
    else this.emit('ready', { username: this.cfg.username, anarchy: num, sec })
  }

  _onChat (msg, position) {
    if (position === 'game_info') return // action bar
    const text = String(msg).replace(/§./g, '').trim()
    if (!text) return
    if (/^(?:\[✔\]\s*)?предметы успешно перевыставлены!$/i.test(text)) {
      if (position === 'system') this.farmAwaitingReply = false
      return
    }
    if (position === 'system' && LOGIN_CONFIRM.test(text.replace(/\s+/g, ' '))) {
      if (this.state !== 'login_confirm') {
        this._invalidateLocation()
        this.navigation = null
        this.state = 'login_confirm'
        log('[mc] <<', text)
        this.emit('login_confirmation', text)
      }
      return
    }
    if (position === 'system' && this.state === 'working' && this.farmTimer && this.farmAwaitingReply) {
      const cooldown = FARM_COOLDOWN.exec(text)
      if (cooldown) {
        this.farmAwaitingReply = false
        // Сервер показывает целые секунды. Даём остаточной задержке истечь.
        this._scheduleFarm((Math.max(1, Number(cooldown[1])) * 1000) + 250)
      }
    }
    const sale = parseAuctionSale(text, position)
    if (sale) {
      this.emit('auction_sale', sale)
      return
    }
    const lower = text.toLowerCase()
    if (this.chatFilters.some(word => lower.includes(word.toLowerCase())) ||
        (this.state === 'working' && this.cfg.forwardRegex?.test(text))) this._queueChat(text)
    if (position === 'system' && (HUB_WELCOME.test(text) || HUB_SITE.test(text))) {
      this.captchaPrompt = false
      this._enterHub(true)
      return
    }
    // пока бот заходит — пишем сообщения сервера в лог (видно, на чём задержка)
    if (this.state !== 'working' && this.state !== 'switch_wait') log(`[mc] << ${text}`)

    if (position === 'system' && this.navigation?.kind === 'auto' && this.state === 'anarchy_wait' && ANARCHY_UNAVAILABLE.test(text)) {
      return this._waitForMaintenance(this.navigation)
    }

    if (CAPTCHA_PROMPT.test(text) && !AUTH_OK.test(text) && (this.state === 'connecting' || this.state === 'captcha_search')) {
      if (!this.captchaPrompt) log('[mc] сервер просит капчу:', text)
      this.captchaPrompt = true
      this._startCaptchaSearch() // не ждём «появления в мире» — ищем сразу
    }

    if (position === 'system' && AUTH_OK.test(text) && ['connecting', ...BEFORE_HUB, 'hub_wait'].includes(this.state)) {
      this._enterHub() // повторный вызов безопасен: команда перехода уйдёт один раз
    } else if (!this.loginSent && position === 'system' && LOGIN_PROMPT.test(text) &&
               ['connecting', 'captcha_search', 'login', 'locating'].includes(this.state)) {
      this.state = 'login'
      this._scheduleLogin()
    } else if (this.state === 'login' && !this.loginSent && CAPTCHA_WRONG.test(text)) {
      this.state = 'captcha_search'
      this.emit('status', 'Капча неверная, ищу новую…')
      this._waitCaptcha(false)
    }

  }

  _queueChat (text) {
    this.chatBuffer.push(text)
    if (this.chatFlush) return
    this.chatFlush = setTimeout(() => {
      this.chatFlush = null
      let batch = ''
      for (const line of this.chatBuffer.splice(0)) {
        if (batch && batch.length + line.length + 1 > 3900) {
          this.emit('chat', batch)
          batch = ''
        }
        batch = batch ? `${batch}\n${line}` : line
      }
      if (batch) this.emit('chat', batch)
    }, 500)
  }

  _onEnd (reason) {
    if (this.endHandled) return
    this.endHandled = true
    this._clearTimers()
    this.hubTimer = null
    const lastState = this.state
    this._invalidateLocation()
    this.navigation = null
    this.bot = null
    this.lastState = lastState
    this.state = 'offline'
    if (this.stopping) {
      log('[mc] вышел с сервера')
      this.emit('stopped')
    } else {
      const why = this.kickReason || toPlain(reason) || 'соединение закрыто'
      log('[mc] отключён:', why, `(через ${((Date.now() - this.startedAt) / 1000).toFixed(1)} сек после подключения, состояние было ${this.lastState || '?'})`)
      this.emit('kicked', why)
      const delay = Math.min(60_000, 3000 * 2 ** Math.min(this.reconnectAttempts++, 5))
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null
        if (!this.stopping) this.start()
      }, delay)
    }
  }
}

module.exports = { McSession }
