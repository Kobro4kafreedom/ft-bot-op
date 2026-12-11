const { test } = require('node:test')
const assert = require('node:assert/strict')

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
