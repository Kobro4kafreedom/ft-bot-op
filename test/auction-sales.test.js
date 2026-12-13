const { test } = require('node:test')
const assert = require('node:assert/strict')
const { parseAuctionSale, auctionSalesText } = require('../src/auctionSales')

test('объявления о продаже лома и зелий извлекают количество и сумму', () => {
  assert.deepEqual(parseAuctionSale('[Аукцион] Player купил ваш предмет Трапка за $949,999!'),
    { kind: 'trap', count: 1, cents: 94999900n })
  assert.deepEqual(parseAuctionSale('Ваше скрещённое зелье ×8 было куплено на сумму 1 200 000,50 $'),
    { kind: 'potion', count: 8, cents: 120000050n })
  assert.deepEqual(parseAuctionSale('Твой предмет незеритовый лом продан за $1.234.567.'),
    { kind: 'trap', count: 1, cents: 123456700n })
  assert.equal(parseAuctionSale('Вы купили Трапку за $949999'), null)
  assert.equal(parseAuctionSale('Player купил ваш предмет Алмаз за $949999'), null)
})

test('сводка показывает обе категории в одном сообщении', () => {
  assert.equal(auctionSalesText({ trap: { count: 38, cents: '3419996200' }, potion: { count: 0, cents: '0' } }),
    '📊 Продажи\n🧱 Трапки  ·  38 шт.  ·  34 199 962 $\n🧪 Скрещёнки  ·  0 пок.  ·  0 $')
})

test('покупки обеих категорий редактируют первое сообщение даже после перезапуска', async () => {
  const { readFileSync } = require('node:fs')
  const { runInNewContext } = require('node:vm')
  const source = readFileSync(require.resolve('../src/telegram'), 'utf8')
  const code = source.slice(source.indexOf('  const salesFile'), source.indexOf("  mc.on('login_confirmation'"))
  const files = new Map()
  const sent = []
  const edited = []
  const forwarded = []
  const telegram = {
    async sendMessage (chat, text) {
      sent.push({ chat, text })
      return { message_id: 22 + sent.length }
    },
    async editMessageText (chat, messageId, _, text) {
      edited.push({ chat, messageId, text })
    }
  }
  function launch () {
    const handlers = {}
    runInNewContext(code, {
      __dirname: '/bot/src',
      path: require('node:path'),
      fs: {
        readFileSync (file) {
          if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
          return files.get(file)
        },
        writeFileSync (file, value) { files.set(file, value) },
        renameSync (from, to) { files.set(to, files.get(from)); files.delete(from) }
      },
      mc: { on: (event, fn) => { handlers[event] = fn } },
      tg: { telegram },
      deliver: fn => fn(42),
      send: text => forwarded.push(text),
      parseAuctionSale,
      auctionSalesText,
      console
    })
    return handlers
  }
  const first = launch()
  await Promise.all([
    first.auction_sale({ kind: 'trap', count: 1, cents: 10000n }),
    first.chat('[✻] У Вас купили Зелье Скорости x8 за $200 на /ah\nОбычная строка чата')
  ])
  await launch().chat('[\uE041] У Вас купили Трапка за $300 на /ah\n[☃] У Вас купили Трапка за $300 на /ah')
  assert.deepEqual(forwarded, ['💬 Обычная строка чата'])
  assert.equal(sent.length, 1)
  assert.equal(edited.length, 2)
  assert.equal(edited.at(-1).messageId, 23)
  assert.match(edited.at(-1).text, /Трапки  ·  3 шт\.  ·  700 \$\n🧪 Скрещёнки  ·  1 пок\.  ·  200 \$/)
  const restarted = launch()
  await restarted.auction_listed()
  await restarted.auction_sale({ kind: 'potion', count: 8, cents: 10000n })
  assert.equal(sent.length, 2)
  assert.match(sent[1].text, /Трапки  ·  0 шт\.  ·  0 \$\n🧪 Скрещёнки  ·  0 пок\.  ·  0 \$/)
  assert.equal(edited.at(-1).messageId, 24)
  assert.match(edited.at(-1).text, /Скрещёнки  ·  1 пок\.  ·  100 \$/)
})


test('точные уведомления FunTime учитывают Трапку и Зелье Скорости x8', () => {
  assert.deepEqual(parseAuctionSale('[☃️] У Вас купили Трапка за $699,999 на /ah', 'chat'),
    { kind: 'trap', count: 1, cents: 69999900n })
  assert.deepEqual(parseAuctionSale('[☃️] У Вас купили Зелье Скорости x8 за $1,799,999 на /ah', 'chat'),
    { kind: 'potion', count: 8, cents: 179999900n })
  assert.equal(parseAuctionSale('Player: У Вас купили Зелье Скорости x8 за $1,799,999 на /ah', 'chat'), null)
  assert.equal(parseAuctionSale('[☃️] У Вас купили Зелье Скорости x2 за $50 на /ah', 'chat'), null)
})
