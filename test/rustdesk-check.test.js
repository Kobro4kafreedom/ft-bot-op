const { test } = require('node:test')
const assert = require('node:assert/strict')
const { PNG } = require('pngjs')
const { createRustDeskCheck, inspectRustDeskHost, parseId, statusScreenshot, setRustDeskTabId } = require('../src/rustdeskCheck')

test('RustDesk принимает только один числовой ID', () => {
  assert.equal(parseId('123 456 789'), '123456789')
  assert.equal(parseId('123  456\u00a0789'), '123456789')
  assert.equal(parseId('123456789'), '123456789')
  assert.equal(parseId('1 234 567 890'), '1234567890')
  assert.equal(parseId('12\u00a0345\u202f678'), '12345678')
  assert.equal(parseId('1234567890'), '1234567890')
  assert.equal(parseId('7'), '7')
  assert.equal(parseId('001234567890123456789'), '001234567890123456789')
  for (const value of ['123456789 987654321', '123456789; id', '10.0.0.1', '--password', '']) {
    assert.equal(parseId(value), null)
  }
})

test('в настройках вкладки RustDesk сохраняется полный ID с сохранением остальных параметров', t => {
  const fs = require('node:fs')
  const os = require('node:os')
  const path = require('node:path')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rustdesk-tab-'))
  const id = '1234567890'
  const file = path.join(directory, 'rustdesk', 'peers', `${id}.toml`)
  t.after(() => {
    fs.unlinkSync(file)
    fs.rmdirSync(path.dirname(file))
    fs.rmdirSync(path.join(directory, 'rustdesk'))
    fs.rmdirSync(directory)
  })
  setRustDeskTabId(id, directory)
  assert.match(fs.readFileSync(file, 'utf8'), /\[options\]\nalias = "1234567890"/)
  const original = 'view_style = "original"\r\n\r\n[options]\r\nalias = "490"\r\nquality = "balanced"\r\n\r\n[info]\r\nhostname = "example"\r\n'
  fs.writeFileSync(file, original)
  setRustDeskTabId(id, directory)
  assert.equal(fs.readFileSync(file, 'utf8'), original.replace('alias = "490"', 'alias = "1234567890"'))
  setRustDeskTabId(id, directory)
  assert.equal(fs.readFileSync(file, 'utf8'), original.replace('alias = "490"', 'alias = "1234567890"'))
  assert.throws(() => setRustDeskTabId('../invalid', directory), /Invalid RustDesk ID/)
})

test('сообщение проверки меняется во время работы и удаляется после снимка', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { reportRustDeskCheck } = require('../src/telegram')
  const events = []
  let complete
  let started
  const running = new Promise(resolve => { started = resolve })
  const rustDesk = { check: id => new Promise(resolve => { complete = value => resolve({ id, ...value }); started() }) }
  const ctx = {
    chat: { id: 1 },
    reply: async text => { events.push(['reply', text]); return { message_id: 2 } },
    replyWithPhoto: async (_photo, extra) => events.push(['photo', extra.caption]),
    telegram: {
      editMessageText: async (_chat, _message, _inline, text) => events.push(['edit', text]),
      deleteMessage: async () => events.push(['delete'])
    }
  }
  const job = reportRustDeskCheck(ctx, rustDesk, '42')
  await running
  assert.match(events[0][1], /Проверяю подключение\.$/)
  t.mock.timers.tick(1500)
  assert.match(events[1][1], /Проверяю подключение\.\.$/)
  complete({ status: 'ready', png: Buffer.from('fake') })
  await job
  assert.match(events[2][1], /ID доступен/)
  assert.deepEqual(events[3], ['delete'])
  t.mock.timers.tick(5000)
  assert.equal(events.length, 4)
})

test('запуск проверки не ждёт отправки сообщения Telegram', async () => {
  const { reportRustDeskCheck } = require('../src/telegram')
  let releaseProgress
  let started
  const progress = new Promise(resolve => { releaseProgress = resolve })
  const running = new Promise(resolve => { started = resolve })
  const png = Buffer.from('original-frame')
  const photos = []
  const ctx = {
    chat: { id: 1 },
    reply: () => progress,
    replyWithPhoto: async photo => photos.push(photo.source),
    telegram: { deleteMessage: async () => {} }
  }
  const job = reportRustDeskCheck(ctx, {
    check: async () => {
      started()
      return { status: 'ready', png }
    }
  }, '42')
  await running
  assert.equal(photos.length, 0)
  releaseProgress({ message_id: 2 })
  await job
  assert.deepEqual(photos, [png])
})

test('Telegram направляет цифры в RustDesk, сохраняя ввод капчи, цены и явный переход', async t => {
  const fs = require('node:fs')
  const { EventEmitter } = require('node:events')
  const { Context } = require('telegraf')
  const { createTelegram } = require('../src/telegram')
  const writes = fs.writeFileSync
  const renames = fs.renameSync
  let denyUserSave = false
  t.mock.method(fs, 'writeFileSync', (file, ...args) => {
    if (!String(file).endsWith('telegram_users.json.tmp')) return writes(file, ...args)
    if (denyUserSave) throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
  })
  t.mock.method(fs, 'renameSync', (file, ...args) => {
    if (!String(file).endsWith('telegram_users.json.tmp')) return renames(file, ...args)
  })
  const mc = new EventEmitter()
  const inGame = []
  const prices = []
  let stops = 0
  mc.handleText = text => { inGame.push(text); return 'Minecraft' }
  mc.sellTraps = async price => { prices.push(price); return { error: 'Test' } }
  mc.stop = () => { stops++; return true }
  const chat = createTelegram({ ownerId: '12345', tgToken: 'test', rustDeskExecutable: 'no-rustdesk-client-for-this-test' }, mc)
  const replies = []
  const api = {
    sendMessage: async (_id, text) => { replies.push(text); return { message_id: replies.length } },
    editMessageText: async (_id, _message, _inline, text) => { replies.push(text) },
    editMessageReplyMarkup: async () => {}
  }
  chat.tg.telegram.editMessageReplyMarkup = api.editMessageReplyMarkup
  let nextId = 0
  const send = async text => {
    const message = { text, message_id: ++nextId, chat: { id: 12345, type: 'private' }, from: { id: 12345, first_name: 'Test' } }
    const ctx = new Context({ message }, api, { username: 'testbot' })
    await chat.tg.middleware()(ctx, async () => {})
  }
  try {
    await send('7')
    await send('001234567890123456789')
    assert.equal(inGame.length, 0)
    assert.equal(replies.filter(text => text.includes('Проверка недоступна на хосте')).length, 2)
    await send('312')
    await send('/an312')
    await send('123 456 789')
    await send('1 234 567 890')
    assert.equal(replies.filter(text => text.includes('Проверка недоступна на хосте')).length, 4)
    assert.ok(replies.some(text => text.includes('RustDesk 123456789')))
    assert.ok(replies.some(text => text.includes('RustDesk 1234567890')))
    mc.waitingForCaptcha = true
    await send('12345')
    mc.waitingForCaptcha = false
    await send('трапки')
    await send('900000')
    assert.deepEqual(prices, ['900000'])
    assert.deepEqual(inGame, ['312', '/an312', '12345'])
    await send('99')
    assert.equal(replies.filter(text => text.includes('Проверка недоступна на хосте')).length, 5)
    denyUserSave = true
    await send('кик')
    assert.equal(stops, 1, 'ошибка записи списка пользователей не должна блокировать команду кик')
  } finally {
    await chat.close()
  }
})

test('проверка без готового клиента возвращает явное сообщение', async () => {
  const checker = createRustDeskCheck({ rustDeskExecutable: 'no-rustdesk-client-for-this-test' })
  const result = await checker.check('123456789')
  assert.match(result.error, /Клиент по пути RUSTDESK_EXECUTABLE не найден/)
  assert.match(await checker.status(), /Клиент по пути RUSTDESK_EXECUTABLE не найден/)
  assert.match((await checker.check('abc')).error, /числовой ID/)
})

test('клиент и утилиты обнаруживаются в PATH без RUSTDESK_EXECUTABLE', t => {
  const fs = require('node:fs')
  const os = require('node:os')
  const path = require('node:path')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rustdesk-check-'))
  const binaries = ['rustdesk', 'xdotool', 'import', 'tesseract']
  t.after(() => {
    for (const binary of binaries) fs.unlinkSync(path.join(directory, binary))
    fs.rmdirSync(directory)
  })
  for (const binary of binaries) fs.writeFileSync(path.join(directory, binary), '', { mode: 0o700 })
  const host = inspectRustDeskHost({}, { PATH: directory, DISPLAY: ':1' }, 'linux')
  assert.equal(host.executable, path.join(directory, 'rustdesk'))
  assert.deepEqual(host.problems, [])
  const headless = inspectRustDeskHost({}, { PATH: directory }, 'linux')
  assert.match(headless.problems.join('\n'), /DISPLAY/)
})

const header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext'
function words (text, line = 1, top = 10) {
  return text.split(' ').map((word, i) => ['5', '1', '1', '1', line, i + 1, 10 + i * 22, top, 20, 10, '95', word].join('\t'))
}

test('распознанный диалог возвращает весь снимок окна, включая его оформление', () => {
  const image = new PNG({ width: 300, height: 100 })
  image.data.fill(255)
  const png = PNG.sync.write(image)
  for (const [phrase, expected] of [['Password Required', 'ready'], ['ID does not exist', 'unavailable'], ['Connection failed', 'error']]) {
    const result = statusScreenshot(png, [header, ...words(phrase), ...words('RustDesk window controls', 2, 70)].join('\n'))
    assert.equal(result.status, expected)
    assert.deepEqual(result.png, png)
  }
  assert.equal(statusScreenshot(png, [header, ...words('Connecting'), ...words('Other desktop contents', 2, 70)].join('\n')), null)
  const unavailable = statusScreenshot(png, [header, ...words('Connection Error'), ...words('ID does not exist', 2, 30)].join('\n'))
  assert.equal(unavailable.status, 'unavailable')
  const wait = statusScreenshot(png, [header, ...words('Подождите, пока', 1, 10), ...words('удалённая сторона примет', 2, 30), ...words('ваш запрос на сеанс...', 3, 50)].join('\n'))
  assert.equal(wait.status, 'ready')
})

test('тёмное окно с центральным диалогом возвращается целиком в исходном PNG', () => {
  const image = new PNG({ width: 800, height: 600 })
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255
  for (let y = 220; y < 380; y++) {
    for (let x = 245; x < 555; x++) {
      const offset = (y * image.width + x) * 4
      image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = 40
    }
  }
  const png = PNG.sync.write(image)
  const phrase = text => text.split(' ').map((word, i) => ['5', '1', '1', '1', 1, i + 1, 280 + i * 36, 270, 34, 15, '95', word].join('\t'))
  for (const [message, status] of [['Требуется пароль', 'ready'], ['ID не существует', 'unavailable']]) {
    const result = statusScreenshot(png, [header, ...phrase(message)].join('\n'))
    assert.equal(result.status, status)
    assert.deepEqual(result.png, png)
  }
  const offset = (150 * image.width + 75) * 4
  image.data[offset] = 255
  const decorativeWindow = PNG.sync.write(image)
  const result = statusScreenshot(decorativeWindow, [header, ...phrase('ID не существует')].join('\n'))
  assert.equal(result.status, 'unavailable')
  assert.deepEqual(result.png, decorativeWindow)
})

test('ожидание согласия определяется по строкам из разных блоков OCR и возвращает исходный кадр', () => {
  const image = new PNG({ width: 800, height: 600 })
  image.data.fill(255)
  for (let y = 220; y < 380; y++) {
    for (let x = 245; x < 555; x++) {
      const offset = (y * image.width + x) * 4
      image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = 220
    }
  }
  const png = PNG.sync.write(image)
  // Coordinates from the centered OCR crop, independent of the original PNG.
  const dialog = lines => [header, ...lines.flatMap((line, block) => line.split(' ').map((word, i) =>
    ['5', '1', block + 1, '1', '1', i + 1, 150 + i * 36, 160 + block * 22, 34, 15, '95', word].join('\t')
  ))].join('\n')
  for (const lines of [
    ['Please wait for the', 'remote side to accept', 'your session request...'],
    ['Подождите, пока', 'удалённая сторона примет', 'ваш запрос на сеанс...'],
    ['Please wait for the remote side', 'to accept your session request...']
  ]) {
    const result = statusScreenshot(png, dialog(lines))
    assert.equal(result.status, 'ready')
    assert.deepEqual(result.png, png)
  }
  assert.equal(statusScreenshot(png, dialog(['Connecting', 'Please wait...'])), null)
})
