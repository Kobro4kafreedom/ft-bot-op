const { setTimeout: delay } = require('node:timers/promises')
const { toPlain } = require('./text')
const { TRAP_SALE, labelOf } = require('./trapSale')

function isEnderChest (window) {
  const title = toPlain(window.title).replace(/[\p{Cf}\uE000-\uF8FF]/gu, '').trim()
  return /^(?:container\.enderchest|ender[ -]?chest|эндер[ -]?сундук|сундук эндера)$/iu.test(title) &&
    [27, 36, 45, 54].includes(window.inventoryStart) && window.slots?.length === window.inventoryStart + 36
}

function isTrap (item) {
  return TRAP_SALE.matches(item) && /^[^\p{L}\d]*трапк[аи][^\p{L}\d]*$/iu.test(labelOf(item))
}

async function takeTraps (bot, window, active) {
  const start = window.inventoryStart
  const inventory = () => window.slots.slice(start, start + 36)
  const total = () => inventory().reduce((n, item) => n + (isTrap(item) ? item.count : 0), 0)
  const ready = () => active() && bot.currentWindow === window && bot._client.state === 'play' && !window.selectedItem
  let count = 0
  for (let slot = 0; slot < start; slot++) {
    if (!ready()) return { count, error: 'Сундук закрыт или соединение прервано.' }
    const item = window.slots[slot]
    if (!isTrap(item)) continue
    const full = !inventory().some(i => !i || (isTrap(i) && i.count < (i.stackSize ?? 64)))
    if (full) return { count, error: 'Инвентарь заполнен.' }
    const before = total()
    const amount = item.count
    let timer
    try {
      // Shift-click keeps the cursor empty even when only part of the stack fits.
      await Promise.race([
        bot.clickWindow(slot, 0, 1),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 2500) })
      ])
    } catch {
      return { count, error: 'Не удалось перенести стопку. Проверь инвентарь.' }
    } finally {
      clearTimeout(timer)
    }
    // Allow time for corrections to Mineflayer's local click prediction.
    let moved = 0
    for (let attempt = 0; attempt < 12; attempt++) {
      await delay(150)
      if (!ready()) return { count, error: 'Сундук закрыт. Проверь инвентарь.' }
      const left = window.slots[slot]
      const delta = total() - before
      if ((!left || isTrap(left)) && delta > 0 && delta === amount - (left?.count ?? 0)) {
        moved = delta
        break
      }
    }
    if (!moved) return { count, error: 'Перенос не подтверждён. Проверь инвентарь.' }
    count += moved
    if (moved < amount) return { count, error: 'В инвентаре не хватило места.' }
  }
  return { count }
}

module.exports = { isEnderChest, takeTraps }
