const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter, once } = require('node:events')
const { parseCommand } = require('../src/commands')
const { McSession } = require('../src/minecraft')
const { Panel } = require('../src/panel')
const fmt = require('../src/messages')

function session () {
  const mc = new McSession({ afterHubCommand: '/an101', username: 'Example', version: '1.21.4' })
  const sent = []
  const bot = new EventEmitter()
  bot._client = new EventEmitter()
  bot._client.state = 'play'
  bot.chat = command => sent.push(command)
  mc.bot = bot
  mc.state = 'working'
  mc.startedAt = Date.now()
  mc.anarchy = '101'
  return { mc, bot, sent }
}

test('команды статистики, фильтров, репортов и тихого варна', () => {
  assert.equal(parseCommand('войти')?.type, 'connect')
  assert.equal(parseCommand('/farm')?.type, 'farm')
  for (const command of ['stst', '/статистика', 'стат']) assert.equal(parseCommand(command)?.type, 'stats')
  assert.equal(parseCommand('/фильтры')?.type, 'filters')
  assert.equal(parseCommand('/report menu')?.type, 'reports')
  assert.equal(parseCommand('/report menu Example cheat')?.nick, 'Example')
  assert.equal(parseCommand('варн Example спам -s')?.command, '/warn Example спам -s')
  assert.equal(parseCommand('warn Example')?.type, 'mod_reason')
  assert.equal(fmt.result('warn', 'Example', 'спам'), '[♨] Example выдано предупреждение по причине спам')
})

test('/farm отправляет /ah resell каждые 61 секунду на анархии и выключается повторной командой', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { mc, bot, sent } = session()
  assert.match(mc.toggleFarm(), /включён/)
  assert.match(mc.statusText(), /Фарм включён/)
  t.mock.timers.tick(60_999)
  assert.deepEqual(sent, [])
  t.mock.timers.tick(1)
  assert.deepEqual(sent, ['/ah resell'])

  mc.state = 'hub'
  t.mock.timers.tick(61_000)
  mc.state = 'working'
  bot._client.state = 'configuration'
  t.mock.timers.tick(61_000)
  assert.deepEqual(sent, ['/ah resell'])
  bot._client.state = 'play'
  t.mock.timers.tick(61_000)
  assert.deepEqual(sent, ['/ah resell', '/ah resell'])

  assert.match(mc.toggleFarm(), /выключен/)
  t.mock.timers.tick(61_000)
  assert.deepEqual(sent, ['/ah resell', '/ah resell'])
  assert.doesNotMatch(mc.statusText(), /Фарм включён/)
})

test('/farm повторяет команду после задержки сервера и сбрасывает обычный интервал', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { mc, sent } = session()
  const cooldown = '[☃] Вы можете переставлять предметы раз в минуту! Подождите 1 сек.'
  mc.toggleFarm()
  t.mock.timers.tick(61_000)
  mc._onChat(cooldown, 'system')
  t.mock.timers.tick(1249)
  assert.equal(sent.length, 1)
  t.mock.timers.tick(1)
  assert.equal(sent.length, 2)
  t.mock.timers.tick(60_999)
  assert.equal(sent.length, 2)
  t.mock.timers.tick(1)
  assert.equal(sent.length, 3)
  mc._onChat(cooldown, 'system')
  mc.toggleFarm()
  t.mock.timers.tick(1250)
  assert.equal(sent.length, 3)
})

test('Minecraft повторяет /login после смены протокола и не отправляет пароль дважды', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { mc, bot, sent } = session()
  const prompt = '[✾] Войдите в игру ↝ /login <Пароль>'
  mc.cfg.password = 'test-password'
  mc.state = 'login'
  mc.loginSent = false
  mc._attach(bot)
  try {
    mc._onChat(prompt, 'system')
    bot._client.state = 'configuration'
    bot._client.emit('state', 'configuration', 'play')
    t.mock.timers.tick(150)
    assert.deepEqual(sent, [])
    assert.equal(mc.loginSent, false)
    assert.equal(mc.state, 'login')
    bot._client.state = 'play'
    bot._client.emit('state', 'play', 'configuration')
    mc._onChat(prompt, 'system')
    t.mock.timers.tick(150)
    assert.deepEqual(sent, ['/login test-password'])
    assert.equal(mc.state, 'hub_wait')
    assert.equal(mc.loginSent, true)
  } finally {
    mc.stopping = true
    bot.emit('end')
  }
})

test('после холодного запуска системная авторизация продолжает вход даже без события spawn', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { mc, sent } = session()
  mc.state = 'connecting'
  mc.anarchy = null
  const authorized = '[✾] Успешная авторизация! Приятной игры!'
  try {
    mc._onChat(authorized, 'chat')
    t.mock.timers.tick(1000)
    assert.deepEqual(sent, [])
    mc._onChat(authorized, 'system')
    t.mock.timers.tick(150)
    assert.deepEqual(sent, ['/an101'])
  } finally {
    mc._clearTimers()
  }
})

test('при входе в подтверждённый хаб бот использует анархию 312 по умолчанию', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { mc, sent } = session()
  delete mc.cfg.afterHubCommand
  mc._onChat('║ Добро пожаловать на FunTime', 'system')
  t.mock.timers.tick(150)
  assert.deepEqual(sent, ['/an312'])
  mc._clearTimers()
})

test('при возврате в хаб статус сбрасывается, а два системных сообщения запускают один переход', async () => {
  const { mc, sent } = session()
  try {
    mc._onChat('║ Добро пожаловать на FunTime', 'chat')
    assert.equal(mc.statusInfo().anarchy, '101')
    mc._onChat('║ Добро пожаловать на FunTime', 'system')
    mc._onChat('\n ⚡ Наш Сайт FunTime.su\n', 'system')
    assert.match(mc.statusText(), /в хабе/i)
    assert.doesNotMatch(mc.statusText(), /анархия 101/i)
    await new Promise(resolve => setTimeout(resolve, 250))
    assert.deepEqual(sent, ['/an101'])
  } finally {
    mc._clearTimers()
  }
})

test('быстрый возврат с анархии не объявляет готовность и ограничивает автоматические попытки', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  const { mc, bot, sent } = session()
  const ready = []
  const status = []
  const welcome = '║ Добро пожаловать на FunTime'
  mc.cfg.afterAnarchyCommand = '/key example'
  mc._attach(bot)
  mc.on('ready', info => ready.push(info))
  mc.on('status', text => status.push(text))

  try {
    bot.emit('messagestr', welcome, 'system')
    t.mock.timers.tick(150)
    for (const retryDelay of [10_000, 20_000, null]) {
      const before = sent.length
      bot._client.emit('scoreboard_objective', { name: 'sb', action: 0, displayText: 'Анархия-101' })
      bot._client.emit('scoreboard_display_objective', { position: 1, name: 'sb' })
      t.mock.timers.tick(1400)
      assert.equal(ready.length, 0)
      bot._client.state = 'configuration'
      bot._client.emit('state', 'configuration', 'play')
      bot._client.state = 'play'
      bot._client.emit('state', 'play', 'configuration')
      bot.emit('messagestr', welcome, 'system')
      assert.equal(mc.statusInfo().anarchy, null)

      if (retryDelay) {
        t.mock.timers.tick(retryDelay - 1401)
        assert.equal(sent.length, before)
        t.mock.timers.tick(1)
        assert.equal(sent.length, before + 1)
        assert.equal(sent.at(-1), '/an101')
      }
    }
    t.mock.timers.tick(60_000)
    bot.emit('messagestr', welcome, 'system')
    t.mock.timers.tick(60_000)
    assert.deepEqual(sent, ['/an101', '/an101', '/an101'])
    assert.equal(ready.length, 0)
    assert.equal(status.length, 1)
    assert.equal(mc.statusInfo().state, 'hub')
    assert.equal(mc.connect(), true)
    assert.equal(mc.connect(), false)
    t.mock.timers.tick(150)
    assert.equal(sent.length, 4)
    assert.equal(sent.at(-1), '/an101')
  } finally {
    mc.stopping = true
    bot.emit('end')
  }
})

test('после отказа в хабе число автоматических попыток также ограничено', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  const { mc, sent } = session()
  const status = []
  mc.on('status', text => status.push(text))

  try {
    mc._onChat('⚡ Наш Сайт FunTime.su', 'system')
    t.mock.timers.tick(150)
    mc._onChat('Вы слишком быстро перезаходите, пожалуйста чуточку помедленнее...', 'system')
    t.mock.timers.tick(10_000)
    t.mock.timers.tick(20_000)
    t.mock.timers.tick(20_000)
    assert.deepEqual(sent, ['/an101', '/an101', '/an101'])
    assert.equal(mc.statusInfo().state, 'hub')
    assert.equal(status.length, 1)
    assert.match(status[0], /Автовход остановлен/)
  } finally {
    mc._clearTimers()
  }
})

test('при техработах бот продолжает вход после трёх отказов, а ручной переход отменяет ожидание', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  const { mc, sent } = session()
  const status = []
  mc.on('status', message => status.push(message))
  try {
    mc._onChat('⚡ Наш Сайт FunTime.su', 'system')
    t.mock.timers.tick(150)
    mc._onChat('Вы были кикнуты при подключении к серверу Anarchy101: На сервере Тех.Работы\nПодробнее: vk.com/funtime', 'system')
    t.mock.timers.tick(119_999)
    assert.deepEqual(sent, ['/an101'])
    assert.match(mc.statusText(), /техработ/)
    t.mock.timers.tick(1)
    assert.deepEqual(sent, ['/an101', '/an101'])

    const unavailable = 'Сервер на который Вы пытаетесь подключиться в данный момент недоступен!'
    mc._onChat(unavailable, 'system')
    t.mock.timers.tick(239_999)
    assert.deepEqual(sent, ['/an101', '/an101'])
    t.mock.timers.tick(1)
    assert.deepEqual(sent, ['/an101', '/an101', '/an101'])

    mc._onChat(unavailable, 'system')
    t.mock.timers.tick(479_999)
    assert.equal(sent.length, 3)
    t.mock.timers.tick(1)
    assert.deepEqual(sent, ['/an101', '/an101', '/an101', '/an101'])

    mc._onChat(unavailable, 'system')
    assert.equal(mc.handleText('/an312'), null)
    t.mock.timers.tick(16 * 60_000)
    assert.deepEqual(sent, ['/an101', '/an101', '/an101', '/an101', '/an312'])
    assert.equal(status.length, 1)
  } finally {
    mc._clearTimers()
  }
})

test('устойчивый вход подтверждается один раз и восстанавливает автоматический вход после хаба', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  const { mc, bot, sent } = session()
  const ready = []
  const welcome = '║ Добро пожаловать на FunTime'
  mc._attach(bot)
  mc.on('ready', info => ready.push(info))

  try {
    bot.emit('messagestr', welcome, 'system')
    t.mock.timers.tick(150)
    bot._client.emit('scoreboard_objective', { name: 'sb', action: 0, displayText: 'Анархия-101' })
    bot._client.emit('scoreboard_display_objective', { position: 1, name: 'sb' })
    t.mock.timers.tick(2999)
    assert.equal(ready.length, 0)
    t.mock.timers.tick(1)
    assert.equal(ready.length, 1)
    t.mock.timers.tick(30_000)
    assert.equal(ready.length, 1)
    bot.emit('messagestr', welcome, 'system')
    t.mock.timers.tick(150)
    assert.deepEqual(sent, ['/an101', '/an101'])
  } finally {
    mc.stopping = true
    bot.emit('end')
  }
})

test('переход подтверждается после ожидания до и после ключа', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  const { mc, bot, sent } = session()
  const switched = []
  mc.on('switched', info => switched.push(info))
  mc.cfg.afterAnarchyCommand = '/key example'
  mc._attach(bot)
  try {
    mc.handleText('/an505')
    bot._client.emit('scoreboard_objective', { name: 'sb', action: 0, displayText: { type: 'string', value: '⚡ Анархия-505' } })
    bot._client.emit('scoreboard_display_objective', { position: 1, name: 'sb' })
    bot._client.emit('scoreboard_score', { scoreName: 'sb', itemName: 'hidden', value: 2, display_name: { type: 'string', value: 'Монет: 123' } })
    assert.equal(mc.statusInfo().anarchy, '505')
    assert.deepEqual(mc.sidebar.snapshot().rows[0].name, { type: 'string', value: 'Монет: 123' })
    t.mock.timers.tick(2999)
    assert.deepEqual(sent, ['/an505'])
    t.mock.timers.tick(1)
    assert.deepEqual(sent, ['/an505', '/key example'])
    assert.equal(switched.length, 0)
    t.mock.timers.tick(3000)
    assert.equal(switched.length, 1)
    bot._client.emit('reset_score', { entity_name: 'hidden', objective_name: 'sb' })
    assert.deepEqual(mc.sidebar.snapshot().rows, [])
    bot._client.emit('state', 'configuration', 'play')
    assert.equal(mc.statusInfo().anarchy, null)
    assert.equal(mc.scoreboardImage(), null)
  } finally {
    mc.stopping = true
    bot.emit('end')
  }
})

test('полный кик планирует вход, ручной стоп отменяет повтор', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { mc } = session()
  let starts = 0
  mc.start = () => { starts++ }
  mc._onEnd('kick')
  t.mock.timers.tick(30_000)
  assert.equal(starts, 1)
  mc.bot = {}
  mc.endHandled = false
  mc._onEnd('kick')
  assert.equal(mc.stop(), true)
  t.mock.timers.tick(30_000)
  assert.equal(starts, 1)
})

test('Minecraft 1.21.4 разделяет пакеты позиции по тикам после смены сервера и очищает слушатели конфигурации', async () => {
  const version = '1.21.4'
  const host = '127.0.0.1'
  const server = require('minecraft-protocol').createServer({ version, host, port: 0, 'online-mode': false, keepAlive: false })
  const loginPacket = require('minecraft-data')(version).loginPacket
  let mc
  try {
    await once(server, 'listening')
    const spawned = client => {
      const packets = []
      let ticks = 0
      function collect (_packet, { name }) {
        if (['position', 'position_look', 'tick_end'].includes(name)) packets.push(name)
        if (name !== 'tick_end' || ++ticks < 5) return
        client.off('packet', collect)
        server.emit('client-ticks', packets)
      }
      client.on('packet', collect)
      client.write('login', loginPacket)
      for (const teleportId of [0, 1]) {
        client.write('position', {
          x: 1.5 + teleportId, y: 70, z: 1.5, dx: 0, dy: 0, dz: 0,
          pitch: 0, yaw: 0, teleportId, flags: {}
        })
      }
    }
    const firstJoin = once(server, 'playerJoin', { signal: AbortSignal.timeout(4500) })
    mc = new McSession({ host, port: server.socketServer.address().port, version, username: 'Example' })
    mc.start()
    const [client] = await firstJoin
    const firstTicks = once(server, 'client-ticks', { signal: AbortSignal.timeout(1800) })
    spawned(client)
    await firstTicks

    const transferredTicks = once(server, 'client-ticks', { signal: AbortSignal.timeout(1800) })
    client.once('configuration_acknowledged', () => {
      client.state = 'configuration'
      client.once('finish_configuration', () => {
        client.state = 'play'
        spawned(client)
      })
      client.write('finish_configuration', {})
    })
    client.write('start_configuration', {})
    const [packets] = await transferredTicks
    assert.ok(packets.filter(name => name === 'position_look').length >= 2, packets.join(', '))
    for (let i = 1; i < packets.length; i++) {
      assert.ok(packets[i] === 'tick_end' || packets[i - 1] === 'tick_end', packets.join(', '))
    }
    assert.equal(mc.bot._client.listenerCount('code_of_conduct'), 0)
    assert.equal(mc.bot._client.listenerCount('select_known_packs'), 0)
  } finally {
    mc?.stop()
    server.close()
  }
})

test('репорты читаются только из меню нужного игрока и без сундуков из инвентаря', async () => {
  const { mc, bot, sent } = session()
  const registry = require('prismarine-registry')('1.21.4')
  const Item = require('prismarine-item')(registry)
  const item = Item.fromNotch({
    itemId: registry.itemsByName.ender_chest.id,
    itemCount: 1,
    components: [
      { type: 'custom_name', data: { type: 'string', value: 'Example' } },
      { type: 'lore', data: [{ type: 'string', value: '§fПричина: §cчит' }] }
    ],
    removeComponents: []
  })
  const job = mc.reports('Example')
  assert.deepEqual(sent, ['/report menu Example cheat'])
  bot.emit('windowOpen', { title: { text: 'Репорты на игрока Other' }, slots: [item], inventoryStart: 1 })
  bot.emit('windowOpen', { title: { text: 'Репорты на игрока Example' }, slots: [item, null, item, item], inventoryStart: 3 })
  const res = await job
  assert.deepEqual(res.chests, [0, 2])
  const { reportPhotos } = require('../src/reports')
  const [first, second] = reportPhotos(res, 10)
  assert.ok(first && second)
  const png = second.toBuffer('image/png')
  assert.equal(png.subarray(1, 4).toString(), 'PNG')
  const { width, height } = require('pngjs').PNG.sync.read(png)
  assert.ok(width >= 352 && height >= 264, 'отображается игровая рамка и инвентарь')
})

test('большая подборка укладывается в одно сообщение с лимитом на вложения', () => {
  const { reportPhotos } = require('../src/reports')
  const chest = { name: 'ender_chest', customName: 'Example' }
  const menu = { title: 'Репорты на игрока Example', slots: Array(54).fill(chest), chests: [...Array(54).keys()] }
  const photos = reportPhotos(menu, 10)
  assert.ok(photos.length <= 10)
  assert.equal(photos.length, 9)
  assert.ok(photos.every(photo => photo.width > 700 && photo.height > 1200))
})

test('PNG скорборда сохраняет цвет заголовка и строк из пакетов сервера', () => {
  const { mc, bot } = session()
  mc._attach(bot)
  try {
    bot._client.emit('scoreboard_objective', { name: 'sb', action: 0, displayText: { text: 'Анархия-101', color: 'red' }, number_format: 0 })
    bot._client.emit('scoreboard_display_objective', { position: 1, name: 'sb' })
    bot._client.emit('scoreboard_score', { scoreName: 'sb', itemName: 'row', value: 1, display_name: { text: 'Монет: ', extra: [{ text: '123', color: 'yellow' }] } })
    const { PNG } = require('pngjs')
    const image = PNG.sync.read(mc.scoreboardImage())
    const hasColor = (r, g, b) => {
      for (let i = 0; i < image.data.length; i += 4) {
        if (image.data[i] === r && image.data[i + 1] === g && image.data[i + 2] === b && image.data[i + 3] === 255) return true
      }
      return false
    }
    assert.ok(hasColor(255, 85, 85), 'красный заголовок')
    assert.ok(hasColor(255, 255, 85), 'жёлтое значение монет')
  } finally {
    mc.stopping = true
    bot.emit('end')
  }
})

test('при смене ника удаляются уже отправленные фото и результат незавершённой отправки', async () => {
  const { mc } = session()
  mc.reports = async nick => ({ nick, chests: [0, 1] })
  const deleted = []
  let release
  let sending
  const waiting = new Promise(resolve => { sending = resolve })
  const panel = new Panel(mc, {
    sendCard: async text => ({ text }),
    editCard: async () => {},
    deleteCard: async ref => deleted.push(ref),
    sendReportImages: async (_menu, _active, onSent) => {
      await onSent('первая подборка')
      await new Promise(resolve => { release = resolve; sending() })
      await onSent('подборка в пути')
    }
  })
  await panel.onNick('OldNick')
  const job = panel.reports('OldNick')
  await waiting
  await panel.onNick('NewNick')
  release()
  await job
  assert.ok(deleted.includes('первая подборка'))
  assert.ok(deleted.includes('подборка в пути'))
})

test('кнопка «Дюпайпи» удаляет фото репортов и оставляет результат в карточке', async () => {
  const { mc } = session()
  mc.reports = async nick => ({ nick, chests: [0] })
  mc.dupeip = async () => ({ lines: ['ответ сервера'], accounts: [{ name: 'Example', status: 'online' }] })
  const deleted = []
  const updates = []
  const card = { cmid: 1 }
  const photo = { cmid: 2 }
  const panel = new Panel(mc, {
    sendCard: async () => card,
    editCard: async (ref, text) => updates.push({ ref, text }),
    deleteCard: async ref => deleted.push(ref),
    sendReportImages: async (_menu, _active, onSent) => onSent(photo)
  })
  await panel.onNick('Example')
  await panel.onButton(card, 'reports|Example')
  await panel.onButton(card, 'dupeip|Example')
  assert.deepEqual(deleted, [photo])
  assert.equal(updates.at(-1).ref, card)
  assert.match(updates.at(-1).text, /Мультиаккаунты: Example/)
})

test('бан с кнопки показывает причину и удаляет ввод только после отправки команды', async () => {
  const { mc, bot, sent } = session()
  const card = { cmid: 1 }
  const reason = { cmid: 2 }
  const deleted = []
  const messages = []
  const panel = new Panel(mc, {
    sendCard: async () => card,
    editCard: async (_ref, text) => messages.push(text),
    deleteUserMessage: async ref => deleted.push(ref)
  })
  await panel.onNick('Example')
  await panel.onButton(card, 'ban|Example')
  bot._client.state = 'configuration'
  assert.equal(await panel.onReason('чит', reason), true)
  assert.deepEqual(deleted, [])
  bot._client.state = 'play'
  await panel.onButton(card, 'ban|Example')
  assert.equal(await panel.onReason('чит', reason), true)
  assert.deepEqual(sent, ['/ban Example чит -s'])
  assert.deepEqual(deleted, [reason])
  assert.match(messages.at(-1), /\[♨\] Example — выдан бан по причине чит/)
})

test('при переходе с репортов на другую кнопку старые фото удаляются', async () => {
  const { mc } = session()
  mc.reports = async nick => ({ nick, chests: [0] })
  mc.hist = async () => ({ header: true, entries: [], other: [] })
  mc.wanted = async () => ({ lines: [] })
  const deleted = []
  const card = { cmid: 1 }
  const photo = { cmid: 2 }
  const panel = new Panel(mc, {
    sendCard: async () => card,
    editCard: async () => {},
    deleteCard: async ref => deleted.push(ref),
    sendReportImages: async (_menu, _active, onSent) => onSent(photo)
  })
  await panel.onNick('Example')
  for (const action of ['hist', 'wanted', 'ban', 'warn', 'unban', 'unwarn']) {
    await panel.onButton(card, 'reports|Example')
    await panel.onButton(card, `${action}|Example`)
    assert.deepEqual(deleted.splice(0), [photo], action)
  }
})

test('фильтры пересылают совпадения без учёта регистра', async () => {
  const { mc } = session()
  mc.chatFilters = ['жалоба']
  const [text] = await new Promise(resolve => {
    mc.once('chat', (...args) => resolve(args))
    mc._onChat('Обычное сообщение', 'chat')
    mc._onChat('[РЕПОРТЫ] Жалоба на игрока', 'system')
  })
  assert.equal(text, '[РЕПОРТЫ] Жалоба на игрока')
})

test('напоминание о подтверждении входа приходит один раз, до подтверждения бот ждёт', () => {
  const { mc, sent } = session()
  mc.state = 'hub_wait'
  const reminder = '[✾] Подтвердите вход через ВК или ТГ: Проверьте личные сообщения!'
  const received = []
  mc.on('login_confirmation', text => received.push(text))
  mc._onChat(reminder, 'chat')
  assert.deepEqual(received, [])
  try {
    mc._onChat(reminder, 'system')
    mc._onChat(reminder, 'system')
    mc._goAnarchy()
    assert.deepEqual(received, [reminder])
    assert.deepEqual(sent, [])
    assert.match(mc.statusText(), /жду подтверждение входа/)
    mc._onChat('[✾] Успешная авторизация!', 'system')
    assert.equal(mc.state, 'hub_wait')
  } finally {
    mc._clearTimers()
  }
})

test('капча закрывается только после успешной отправки ответа в Minecraft', () => {
  const { mc, bot, sent } = session()
  mc.state = 'captcha'
  bot._client.state = 'configuration'
  let closed = 0
  mc.on('captcha_answered', () => closed++)
  try {
    assert.match(mc.handleText('12345'), /переход/)
    assert.equal(mc.state, 'captcha')
    assert.equal(closed, 0)
    bot._client.state = 'play'
    mc.handleText('12345')
    assert.deepEqual(sent, ['12345'])
    assert.equal(closed, 1)
  } finally {
    mc._clearTimers()
  }
})

