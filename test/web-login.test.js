const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHmac } = require('node:crypto')
const { verifyTelegram, loginBaseUrl, createWebLoginPortal } = require('../src/webLoginPortal')

function miniAppData (token, userId, seconds = Math.floor(Date.now() / 1000)) {
  const params = new URLSearchParams({ auth_date: String(seconds), query_id: 'sample', user: JSON.stringify({ id: userId }) })
  const value = [...params.entries()].map(([key, data]) => `${key}=${data}`).sort().join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(token).digest()
  params.set('hash', createHmac('sha256', secret).update(value).digest('hex'))
  return params.toString()
}

test('Mini App принимает только свежую подпись Telegram от владельца', () => {
  const token = 'sample-token'
  const isOwner = id => id === 12345
  const valid = miniAppData(token, 12345)
  assert.equal(verifyTelegram(valid, token, isOwner), true)
  assert.equal(verifyTelegram(miniAppData(token, 54321), token, isOwner), false)
  assert.equal(verifyTelegram(valid.replace('12345', '54321'), token, isOwner), false)
  assert.equal(verifyTelegram(valid + '&user=x', token, isOwner), false)
  assert.equal(verifyTelegram(miniAppData(token, 12345, 1), token, isOwner), false)
  assert.equal(loginBaseUrl('test.bothost.ru'), 'https://test.bothost.ru')
  assert.equal(loginBaseUrl('http://test.bothost.ru'), null)
})

test('HTTP-портал отклоняет посторонних и сохраняет сессию только владельцу', async t => {
  const events = []
  const token = 'sample-token'
  const portal = createWebLoginPortal({ webLoginBaseUrl: 'test.bothost.ru', webLoginPort: 0, tgToken: token }, {
    refresh: async () => [],
    viewerOpen: async (name, width, height) => events.push(['open', name, width, height]),
    viewerPage: () => ({ url: () => 'https://id.funtime.su', screenshot: async () => Buffer.from('jpeg') }),
    viewerSave: async name => { events.push(['save', name]); return 'Сессия сохранена.' }
  }, id => id === 12345, async () => {})
  t.after(() => portal.close())
  for (let i = 0; !portal.address() && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 10))
  const url = `http://127.0.0.1:${portal.address().port}/web-login/api`
  const post = (id, action, extra = {}) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `tma ${miniAppData(token, id)}` }, body: JSON.stringify({ site: 'tink', action, ...extra }) })
  assert.equal((await post(54321, 'open')).status, 403)
  assert.equal(events.length, 0)
  assert.equal((await post(12345, 'open', { width: 400, height: 600 })).status, 200)
  const frame = await post(12345, 'frame')
  assert.equal(frame.headers.get('x-login-origin'), 'https://id.funtime.su')
  assert.equal(await frame.text(), 'jpeg')
  assert.equal((await post(54321, 'save')).status, 403)
  assert.equal((await post(12345, 'save')).status, 200)
  assert.deepEqual(events, [['open', 'tink', 400, 600], ['save', 'tink']])
})

test('файл сессий включает только данные Dash, Tink и FunID', async t => {
  const fs = require('node:fs')
  const os = require('node:os')
  const path = require('node:path')
  const { saveAuthState } = require('../src/webAuthState')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-web-auth-'))
  const filename = path.join(directory, 'web-auth.json')
  t.after(() => {
    fs.unlinkSync(filename)
    fs.rmdirSync(directory)
  })
  const goodCookie = { domain: '.funtime.su', name: 'test', value: 'sample' }
  const goodOrigin = { origin: 'https://tink.work', localStorage: [{ name: 'test', value: 'sample' }] }
  await saveAuthState({ storageState: async options => {
    assert.equal(options.indexedDB, true)
    return { cookies: [goodCookie, { domain: '.example.test', name: 'bad' }], origins: [goodOrigin, { origin: 'https://id.funtime.su.example.test', localStorage: [] }] }
  } }, filename)
  assert.deepEqual(JSON.parse(fs.readFileSync(filename, 'utf8')), { cookies: [goodCookie], origins: [goodOrigin] })
})

test('данные можно подставлять только в настоящую форму FunID', async () => {
  const { prefillFunId } = require('../src/webLogin')
  const username = 'TestUsername'
  const password = 'test-password'
  const writes = []
  const page = url => ({
    url: () => url,
    evaluate: async (_fn, data) => { writes.push(data); return true }
  })
  for (const untrusted of [
    'https://tink.work/login',
    'https://dash.funtime.su/login',
    'https://id.funtime.su.example.test/login',
    'http://id.funtime.su/login',
    'https://id.funtime.su/'
  ]) {
    assert.equal(await prefillFunId(page(untrusted), { username, password }), false)
  }
  assert.deepEqual(writes, [])
  assert.equal(await prefillFunId(page('https://id.funtime.su/login?resource_code=test'), { username, password }), true)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].username, username)
})

test('заполнение проверяет адрес документа после перенаправления и меняет поля только на FunID', async () => {
  const { prefillFunId } = require('../src/webLogin')
  const { runInNewContext } = require('node:vm')
  class Input {
    set value (value) { this.saved = value }
    getClientRects () { return [{}] }
    dispatchEvent () {}
  }
  const login = new Input()
  const password = new Input()
  const form = {
    'input[placeholder="Введите логин"]': login,
    'input[type="password"][placeholder="Введите пароль"]': password
  }
  const browser = origin => ({
    url: () => 'https://id.funtime.su/login?resource_code=test',
    evaluate: async (fill, args) => runInNewContext(`(${fill})(args)`, {
      args,
      location: { origin, pathname: '/login' },
      HTMLInputElement: Input,
      Event,
      document: { querySelector: selector => form[selector] }
    })
  })
  const config = { username: 'TestUser', password: 'test-secret' }
  assert.equal(await prefillFunId(browser('https://tink.work'), config), false)
  assert.equal(password.saved, undefined)
  assert.equal(await prefillFunId(browser('https://id.funtime.su'), config), true)
  assert.equal(login.saved, 'TestUser')
  assert.equal(password.saved, 'test-secret')
})
