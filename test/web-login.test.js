const { test } = require('node:test')
const assert = require('node:assert/strict')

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
