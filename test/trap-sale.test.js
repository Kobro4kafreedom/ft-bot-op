const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { trapSale } = require('../src/messages')
const { removeAuctionLots, TRAP_SALE, fillTrapSale, saleMenuMatches, auctionScrapSnapshot, confirmedListingCount, verifyTrapSale, POTION_SALE } = require('../src/trapSale')

function sale (free, count) {
  const trap = count => ({ name: 'netherite_scrap', customName: '{"text":"Трапка"}', count })
  const slots = Array(90).fill(null)
  slots.fill({ name: 'gray_dye', count: 1 }, free, 45)
  slots[50] = { name: 'lime_dye', count: 1 }
  slots[54] = trap(count)
  const window = { id: 1, slots, inventoryStart: 54, title: { text: 'Продажа: $899,999' }, selectedItem: null }
  const clicks = []
  const bot = {
    currentWindow: window,
    _client: Object.assign(new EventEmitter(), { state: 'play' }),
    async clickWindow (slot, button) {
      clicks.push([slot, button])
      if (slot === 50) {
        this._client.emit('close_window', { windowId: window.id })
        return
      }
      if (button === 1) {
        slots[slot] = trap(1)
        if (--window.selectedItem.count === 0) window.selectedItem = null
      } else {
        const original = slots[slot]
        slots[slot] = window.selectedItem
        window.selectedItem = original
      }
    }
  }
  return { window, bot, clicks }
}

test('sellgui распознаётся по цене и размеру окна', () => {
  const { window } = sale(1, 59)
  assert.ok(saleMenuMatches(window, '899999'))
  assert.equal(saleMenuMatches(window, '899998'), false)
  assert.equal(saleMenuMatches({ ...window, title: 'Продажа: $899999k' }, '899999'), false)
})

test('sellgui кладёт по одной «Трапке», возвращает остаток и нажимает галочку', async () => {
  const { window, bot, clicks } = sale(2, 59)
  assert.equal((await fillTrapSale(bot, window, () => true)).count, 2)
  assert.deepEqual(clicks, [[54, 0], [55, 1], [54, 0], [55, 0], [0, 0], [54, 0], [55, 1], [54, 0], [55, 0], [1, 0], [50, 0]])
  assert.equal(window.slots[54].count, 57)
})

test('sellgui пропускает занятое меню и запрещает подтверждение при неверном количестве', async () => {
  const full = sale(0, 59)
  assert.match((await fillTrapSale(full.bot, full.window, () => true)).error, /все слоты/i)
  assert.deepEqual(full.clicks, [])

  const bad = sale(2, 59)
  const click = bad.bot.clickWindow
  bad.bot.clickWindow = async (slot, button) => {
    await click(slot, button)
    if (slot === 1) bad.window.slots[1].count = 2
  }
  assert.match((await fillTrapSale(bad.bot, bad.window, () => true)).error, /отменена/)
  assert.equal(bad.clicks.some(([slot]) => slot === 50), false)
})

test('sellgui выставляет незеритовый лом с любым названием или без него', async () => {
  for (const customName of ['Другое название', undefined]) {
    const { window, bot, clicks } = sale(1, 59)
    window.slots[54] = { name: 'minecraft:netherite_scrap', customName, count: 59 }
    assert.equal((await fillTrapSale(bot, window, () => true)).count, 1)
    assert.deepEqual(clicks, [[54, 0], [55, 1], [54, 0], [55, 0], [0, 0], [50, 0]])
  }
})

test('sellgui пропускает предметы другого типа, даже с названием «Трапка»', async () => {
  const { window, bot, clicks } = sale(1, 59)
  window.slots[54].name = 'netherite_ingot'
  assert.match((await fillTrapSale(bot, window, () => true)).error, /в инвентаре нет трапок/i)
  assert.deepEqual(clicks, [])
})

test('sellgui сохраняет компоненты предмета при правом клике в Minecraft 1.21', async () => {
  const { window, bot } = sale(1, 59)
  const component = { type: 'custom_name', data: { text: 'Трапка' } }
  Object.assign(window.slots[54], {
    type: 42, customName: undefined, components: [component],
    componentMap: new Map([['custom_name', component]]), removedComponents: []
  })
  window.acceptClick = ({ slot }) => {
    window.slots[slot] = { name: 'netherite_scrap', type: 42, count: 1, components: [] }
    window.selectedItem.count--
    return [slot]
  }
  const click = bot.clickWindow
  bot.clickWindow = async (slot, button) => {
    if (button === 0) return click.call(bot, slot, button)
    window.acceptClick({ slot, mouseButton: button })
    assert.deepEqual(window.slots[slot].components, [component])
  }
  assert.equal((await fillTrapSale(bot, window, () => true)).count, 1)
})


test('уведомление о продаже использует цену за штуку, точную сумму и остаток', () => {
  assert.equal(trapSale({ count: 38, remaining: 21 }, '899999'), [
    '✅ Трапки выставлены на аукцион',
    'Количество: 38 шт.',
    'Цена за штуку: 899 999 $',
    'Общая стоимость: 34 199 962 $',
    'Осталось в инвентаре: 21 шт.'
  ].join('\n'))
})

test('sellgui распознаёт кнопки ресурс-пака по фиксированным позициям', async () => {
  const { window, bot, clicks } = sale(1, 59)
  window.slots[48] = { name: 'paper', count: 1 }
  window.slots[50] = { name: 'paper', count: 1 }
  assert.equal((await fillTrapSale(bot, window, () => true)).count, 1)
  assert.deepEqual(clicks.at(-1), [50, 0])
})

test('sellgui переносит в аукцион только одиночные предметы левым кликом', async () => {
  const { window, bot } = sale(2, 59)
  const click = bot.clickWindow.bind(bot)
  bot.clickWindow = async (slot, button) => {
    if (slot < 45) {
      assert.equal(button, 0)
      assert.equal(window.selectedItem.count, 1)
      setTimeout(() => click(slot, button), 60)
      return
    }
    await click(slot, button)
  }
  assert.equal((await fillTrapSale(bot, window, () => true)).count, 2)
})

test('sellgui не подтверждает продажу, если сервер очистил заполненный слот', async () => {
  const { window, bot, clicks } = sale(1, 59)
  const click = bot.clickWindow.bind(bot)
  bot.clickWindow = async (slot, button) => {
    await click(slot, button)
    if (slot === 0) setTimeout(() => { window.slots[0] = null }, 200)
  }
  assert.match((await fillTrapSale(bot, window, () => true)).error, /слот 1 изменился.*пусто/i)
  assert.equal(clicks.some(([slot]) => slot === 50), false)
})

test('sellgui не нажимает пустой слот подтверждения', async () => {
  const { window, bot, clicks } = sale(1, 59)
  window.slots[48] = { name: 'paper', count: 1 }
  window.slots[50] = null
  assert.match((await fillTrapSale(bot, window, () => true)).error, /кнопку подтверждения/i)
  assert.equal(clicks.some(([slot]) => slot === 50), false)
})


test('закрытие меню без новых лотов и уменьшения остатка не считается продажей', () => {
  const snapshot = { lots: 0, inventory: 59 }
  assert.match(verifyTrapSale(snapshot, snapshot, 45).error, /0 из 45.*59 → 59/)
  assert.match(verifyTrapSale(snapshot, { lots: 45, inventory: 59 }, 45).error, /не подтверждено/)
  assert.match(verifyTrapSale(snapshot, { lots: 0, inventory: 14 }, 45).error, /не подтверждено/)
  assert.deepEqual(verifyTrapSale(snapshot, { lots: 45, inventory: 14 }, 45), { count: 45, remaining: 14 })
})

test('частичная продажа подтверждается только когда новые лоты совпадают с уменьшением остатка', () => {
  const snapshot = { lots: 0, inventory: 65 }
  assert.equal(verifyTrapSale(snapshot, snapshot, 13).retryable, true)
  assert.equal(verifyTrapSale(snapshot, { lots: 0, inventory: 62 }, 13).retryable, false)
  const partial = verifyTrapSale(snapshot, { lots: 3, inventory: 62 }, 13)
  assert.deepEqual(partial, { count: 3, remaining: 62, attempted: 13 })
  assert.match(trapSale(partial, '799999'), /Выставлено 3 из 13 лотов/)
  assert.match(trapSale(partial, '799999'), /2 399 997/)
  assert.deepEqual(verifyTrapSale({ lots: 0, inventory: 64 }, { lots: 2, inventory: 48 }, 8, POTION_SALE),
    { count: 2, remaining: 48, attempted: 8 })
})

test('снимок личного аукциона считает одиночные лоты отдельно от инвентаря', () => {
  const { window } = sale(45, 59)
  window.title = { text: 'Аукцион: Kobro4ka_freedom' }
  window.slots[0] = { name: 'netherite_scrap', count: 1 }
  window.slots[1] = { name: 'netherite_scrap', count: 2 }
  assert.deepEqual(auctionScrapSnapshot(window, 'kobro4ka_freedom'), { lots: 1, inventory: 59 })
  assert.equal(auctionScrapSnapshot(window, 'OtherPlayer'), null)
})


test('sellgui выбирает подписанную галочку, если сервер переместил её в нижнем ряду', async () => {
  const { window, bot, clicks } = sale(1, 1)
  window.slots[50] = { name: 'paper', customName: 'Назад', count: 1 }
  window.slots[51] = { name: 'paper', customName: 'Выставить предметы на аукцион', count: 1 }
  const click = bot.clickWindow.bind(bot)
  bot.clickWindow = async (slot, button) => {
    if (slot !== 51) return click(slot, button)
    clicks.push([slot, button])
    bot._client.emit('close_window', { windowId: window.id })
  }
  const result = await fillTrapSale(bot, window, () => true)
  assert.equal(result.count, 1)
  assert.match(result.confirmation, /слот 52.*сервер закрыл меню/)
  assert.deepEqual(clicks.at(-1), [51, 0])
  assert.equal(clicks.some(([slot]) => slot === 50), false)
})

test('sellgui распознаёт бумажную кнопку FunTime по названию и многострочной подсказке', async () => {
  const { window, bot, clicks } = sale(1, 1)
  window.slots[48] = { name: 'paper', customName: 'Отмена', count: 1 }
  window.slots[49] = { name: 'paper', customName: 'Подтвердить', count: 1 }
  window.slots[50] = {
    name: 'minecraft:paper',
    count: 1,
    componentMap: new Map([
      ['custom_name', { data: { type: 'compound', value: { text: { type: 'string', value: '\uE001Подтвердить' } } } }],
      ['lore', { data: [
        { text: '↪ Нажмите, чтобы подтвердить' },
        { text: 'Выставит все предметы' },
        { text: 'из меню на аукцион' }
      ] }]
    ])
  }
  const result = await fillTrapSale(bot, window, () => true)
  assert.equal(result.count, 1)
  assert.match(result.confirmation, /слот 51 \(paper, Подтвердить\)/)
  assert.deepEqual(clicks.at(-1), [50, 0])
  assert.equal(clicks.some(([slot]) => slot === 49), false)
})

test('режим одного лота заполняет только один свободный слот', async () => {
  const { window, bot, clicks } = sale(45, 59)
  const result = await fillTrapSale(bot, window, () => true, 1)
  assert.equal(result.count, 1)
  assert.equal(window.slots[0].count, 1)
  assert.equal(window.slots[1], null)
  assert.equal(window.slots[54].count, 58)
  assert.deepEqual(clicks.at(-1), [50, 0])
})


const potion = (count, speed = 2, strength = 2) => ({
  name: 'potion',
  type: 100,
  count,
  stackSize: 1,
  components: [],
  componentMap: new Map([['potion_contents', { data: { customEffects: [
    { id: 0, details: { amplifier: speed } },
    { id: 4, details: { amplifier: strength } }
  ] } }]])
})

test('скрещённые зелья требуют Скорость III и Силу III', () => {
  assert.equal(POTION_SALE.matches(potion(64)), true)
  assert.equal(POTION_SALE.matches(potion(64, 1)), false)
  assert.equal(POTION_SALE.matches(potion(64, 2, 3)), false)
  assert.equal(POTION_SALE.matches({ name: 'splash_potion', customLore: ['Скорость III (02:00)', 'Сила III (02:00)'] }), true)
  assert.equal(POTION_SALE.matches({ name: 'paper', customLore: ['Скорость III', 'Сила III'] }), false)
})

test('скрещённые зелья выставляются полными лотами по 8, остаток остаётся в инвентаре', async () => {
  const { window, bot, clicks } = sale(3, 59)
  window.slots[54] = potion(19)
  window.slots[56] = potion(64, 1)
  window.acceptClick = ({ slot }) => {
    const item = window.slots[slot]
    if (item && item.count >= item.stackSize) return []
    if (item) item.count++
    else window.slots[slot] = { name: 'potion', type: 100, count: 1, stackSize: 1, components: [] }
    window.selectedItem.count--
    return [slot]
  }
  const click = bot.clickWindow.bind(bot)
  bot.clickWindow = async (slot, button) => {
    if (button === 1) return window.acceptClick({ slot, mouseButton: button })
    if (slot < 45) assert.equal(window.selectedItem?.count, 8)
    return click(slot, button)
  }
  assert.equal((await fillTrapSale(bot, window, () => true, undefined, POTION_SALE)).count, 2)
  assert.equal(window.slots[0].count, 8)
  assert.equal(window.slots[1].count, 8)
  assert.equal(window.slots[2], null)
  assert.equal(window.slots[54].count, 3)
  assert.equal(window.slots[56].count, 64)
  assert.deepEqual(clicks.at(-1), [50, 0])
  assert.deepEqual(verifyTrapSale({ lots: 0, inventory: 19 }, { lots: 2, inventory: 3 }, 2, POTION_SALE),
    { count: 2, remaining: 3 })
})


test('подтверждение FunTime засчитывает 13 выставленных лотов, даже если на странице видно только 8', () => {
  const receipt = '[☃] На продажу успешно выставлено 13 предметов по $799,999!'
  const confirmed = confirmedListingCount(receipt, '799999')
  assert.equal(confirmed, 13)
  assert.equal(confirmedListingCount(receipt, '799998'), 0)
  assert.equal(confirmedListingCount('[☃] Вы пытаетесь выставить товары Трапка', '799999'), 0)
  assert.deepEqual(verifyTrapSale({ lots: 0, inventory: 65 }, { lots: 8, inventory: 52 }, 13, undefined, confirmed),
    { count: 13, remaining: 52 })
  assert.equal(verifyTrapSale({ lots: 0, inventory: 65 }, { lots: 0, inventory: 65 }, 13, undefined, confirmed).retryable, false)
  assert.deepEqual(verifyTrapSale({ lots: 0, inventory: 64 }, { lots: 1, inventory: 48 }, 4, POTION_SALE, 16),
    { count: 2, remaining: 48, attempted: 4 })
})


test('снятие лотов проходит страницы и не трогает другой товар', async () => {
  const personal = page => ({
    id: page,
    title: `Аукцион: Example — Страница ${page}/2`,
    inventoryStart: 54,
    slots: Array(90).fill(null),
    selectedItem: null
  })
  const first = personal(1)
  const second = personal(2)
  const other = potion(8)
  first.slots[0] = { name: 'netherite_scrap', count: 1 }
  first.slots[1] = other
  first.slots[53] = { name: 'paper', customName: 'Следующая страница' }
  second.slots[2] = { name: 'netherite_scrap', count: 1 }
  const clicks = []
  const bot = {
    _client: { state: 'play' },
    currentWindow: first,
    async clickWindow (slot, button, mode) {
      clicks.push([slot, button, mode])
      if (slot === 53) {
        second.slots[54] = first.slots[54]
        this.currentWindow = second
        return
      }
      const slots = this.currentWindow.slots
      const quantity = slots[slot].count + (slots[54]?.count || 0)
      slots[54] = { name: 'netherite_scrap', count: quantity }
      slots[slot] = null
    }
  }
  assert.deepEqual(await removeAuctionLots(bot, first, 'Example', TRAP_SALE, () => true), { count: 2, units: 2 })
  assert.deepEqual(clicks, [[0, 0, 0], [53, 0, 0], [2, 0, 0]])
  assert.equal(first.slots[1], other)
})

test('снятие скрещёнок проверяет возврат именно выбранных зелий', async () => {
  const { window, bot } = sale(45, 59)
  window.title = 'Аукцион: Example'
  window.slots[1] = potion(8, 1)
  window.slots[2] = potion(8)
  const clicks = []
  bot.clickWindow = async (...args) => {
    clicks.push(args)
    window.slots[55] = window.slots[2]
    window.slots[2] = null
  }
  assert.deepEqual(await removeAuctionLots(bot, window, 'Example', POTION_SALE, () => true), { count: 1, units: 8 })
  assert.deepEqual(clicks, [[2, 0, 0]])
  assert.equal(window.slots[1].count, 8)
})

test('после обновления аукциона снятие учитывает поздний возврат и продолжает со свежего списка', async () => {
  const { window, bot } = sale(45, 59)
  window.title = 'Аукцион: Example'
  window.slots[2] = { name: 'netherite_scrap', count: 1 }
  const clicks = []
  bot.clickWindow = async (...args) => {
    clicks.push(args)
    window.slots[54].count++
    window.slots[2] = null
  }

  const result = await removeAuctionLots(bot, window, 'Example', TRAP_SALE, () => true,
    { pending: { before: 58, quantity: 1 } })
  assert.deepEqual(result, { count: 2, units: 2 })
  assert.deepEqual(clicks, [[2, 0, 0]])
})
