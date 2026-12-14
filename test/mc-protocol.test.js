const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { test } = require('node:test')
const { watchConnection } = require('../src/mcProtocol')

test('отвечает на keep_alive и сохраняет соединение при игровом трафике', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const client = new EventEmitter()
  const activity = []
  client.state = 'configuration'
  client.write = (name, data) => activity.push([name, data])
  client.end = reason => {
    activity.push(reason)
    client.emit('end')
  }
  client.socket = { destroy: () => activity.push('destroy') }
  watchConnection(client)

  client.emit('keep_alive', { keepAliveId: 123n })
  client.state = 'play'
  for (let index = 0; index < 5; index++) {
    t.mock.timers.tick(25000)
    client.emit('packet', {}, { name: 'update_time' })
  }
  t.mock.timers.tick(59999)
  assert.deepEqual(activity, [['keep_alive', { keepAliveId: 123n }]])

  t.mock.timers.tick(1)
  assert.deepEqual(activity.slice(1), ['packetTimeout', 'destroy'])
})

test('закрытие соединения отменяет проверку трафика', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const client = new EventEmitter()
  client.end = () => assert.fail('после закрытия TCP повторный тайм-аут не нужен')
  watchConnection(client)
  client.emit('end')
  t.mock.timers.tick(120000)
})
