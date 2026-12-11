const { toPlain, unwrapNbt } = require('./text')
const { log } = require('./log')

const SALE_SLOTS = 45
const CANCEL_SLOT = 48
const CONFIRM_SLOT = 50 // шестой ряд, шестая колонка
const nameOf = item => item?.name?.replace(/^minecraft:/, '')
const labelOf = item => toPlain(
  item?.componentMap?.get('custom_name')?.data ??
  item?.customName ??
  item?.componentMap?.get('item_name')?.data ??
  unwrapNbt(item?.nbt)?.display?.Name
).trim()

const isNetheriteScrap = item => nameOf(item) === 'netherite_scrap'
const isBlocked = item => ['gray_dye', 'light_gray_dye'].includes(nameOf(item))
const isConfirm = item => /^(?:lime|green)_(?:dye|wool|concrete|terracotta|stained_glass(?:_pane)?)$/.test(nameOf(item)) ||
  /^(?:подтвердить(?: продажу)?|выставить(?: предметы)?|продать(?: предметы)?)$/i.test(labelOf(item).replace(/^[✔✓✅\s]+/u, ''))

function confirmButtonPresent (window) {
  const confirm = window.slots[CONFIRM_SLOT]
  if (isConfirm(confirm)) return true
  const cancel = window.slots[CANCEL_SLOT]
  // Ресурс-пак рисует свои кнопки. В проверенном окне продажи
  // их позиции фиксированы, даже если у иконок обычные серверные имена.
  return Boolean(nameOf(confirm) && nameOf(cancel) &&
    ![confirm, cancel].some(item => isBlocked(item) || isNetheriteScrap(item)) &&
    !/отмен|назад|выход/i.test(labelOf(confirm)))
}

function saleMenuMatches (window, price) {
  const title = toPlain(window.title)
  const amount = /продажа\s*:\s*\$?\s*(\d{1,3}(?:[, .\u00a0\u202f]\d{3})+|\d+)(?![\d.,\p{L}])/iu.exec(title)
  return amount?.[1].replace(/\D/g, '') === price &&
    window.inventoryStart === 54 && Array.isArray(window.slots) && window.slots.length >= 90
}

const INVALID_SLOTS = '⚠️ Продажа отменена. Не удалось подтвердить корректность заполнения слотов.'

async function fillTrapSale (bot, window, isActive) {
  const saleSlots = window.slots.slice(0, SALE_SLOTS)
  if (saleSlots.every(isBlocked)) return { error: '⛔ Все слоты аукциона заняты.' }
  if (window.selectedItem) return { error: `${INVALID_SLOTS} На курсоре уже есть предмет.` }
  const unexpected = saleSlots.findIndex(item => item != null && !isBlocked(item))
  if (unexpected >= 0) {
    return { error: `${INVALID_SLOTS} В слоте ${unexpected + 1} неожиданный предмет: ${nameOf(saleSlots[unexpected])}.` }
  }

  const filled = new Set()
  let sourceSlot
  const checkActive = () => {
    if (!isActive() || bot.currentWindow !== window || bot._client.state !== 'play') {
      throw new Error('Меню продажи закрылось или сервер сменился.')
    }
  }

  async function waitForSlots (matches, reason) {
    for (let attempt = 0; attempt < 8; attempt++) {
      checkActive()
      if (matches()) return
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    checkActive()
    if (!matches()) throw new Error(typeof reason === 'function' ? reason() : reason)
  }

  async function click (slot, button) {
    checkActive()
    let timeout
    const acceptClick = window.acceptClick
    const carried = window.selectedItem
    // prismarine-windows copies legacy NBT on right-click splits, but drops 1.21 components.
    const preserveComponents = button === 1 && Array.isArray(carried?.components) && typeof acceptClick === 'function'
    if (preserveComponents) {
      window.acceptClick = function (action) {
        const changed = acceptClick.call(this, action)
        const placed = this.slots[slot]
        if (action.slot === slot && action.mouseButton === 1 && placed?.type === carried.type && placed.count === 1) {
          placed.components = carried.components.slice()
          placed.removedComponents = carried.removedComponents?.slice() ?? []
          placed.componentMap = new Map(carried.componentMap)
        }
        return changed
      }
    }
    try {
      await Promise.race([
        bot.clickWindow(slot, button, 0),
        new Promise((resolve, reject) => {
          timeout = setTimeout(() => reject(new Error('Сервер не ответил на клик.')), 2500)
        })
      ])
    } finally {
      if (preserveComponents) window.acceptClick = acceptClick
      clearTimeout(timeout)
    }
  }

  try {
    for (let slot = 0; slot < SALE_SLOTS; slot++) {
      if (saleSlots[slot] != null) continue
      checkActive()
      if (window.slots[slot] != null) throw new Error('Свободный слот изменился во время заполнения.')
      if (!window.selectedItem) {
        const source = window.slots.findIndex((item, index) => index >= 54 && index < 90 && isNetheriteScrap(item) && item.count > 0)
        if (source < 0) break
        const count = window.slots[source].count
        await click(source, 0)
        await waitForSlots(
          () => isNetheriteScrap(window.selectedItem) && window.selectedItem.count === count && window.slots[source] == null,
          'Не удалось взять незеритовый лом из инвентаря.'
        )
        // Возвращаем остаток в освободившийся слот, прежде чем нажать галочку.
        sourceSlot = source
      }
      const carried = window.selectedItem
      if (!isNetheriteScrap(carried) || carried.count < 1) throw new Error('На курсоре оказался неожиданный предмет.')
      const remaining = carried.count - 1
      await click(slot, 1)
      await waitForSlots(() => {
        const listed = window.slots[slot]
        const cursor = window.selectedItem
        return isNetheriteScrap(listed) && listed.count === 1 &&
          (remaining === 0 ? cursor == null : isNetheriteScrap(cursor) && cursor.count === remaining)
      }, () => {
        const item = window.slots[slot]
        return `Слот ${slot + 1}: ${item ? `${nameOf(item)} × ${item.count}` : 'пусто'}. На курсоре: ${window.selectedItem?.count ?? 0}, ожидалось ${remaining}.`
      })
      filled.add(slot)
    }

    if (window.selectedItem) {
      const remaining = window.selectedItem.count
      if (!isNetheriteScrap(window.selectedItem) || window.slots[sourceSlot] != null) {
        throw new Error('Не удалось безопасно вернуть остаток стака.')
      }
      await click(sourceSlot, 0)
      checkActive()
      if (window.selectedItem || !isNetheriteScrap(window.slots[sourceSlot]) ||
          window.slots[sourceSlot].count !== remaining) throw new Error('Остаток стака не вернулся в инвентарь.')
    }
    if (!filled.size) return { error: '📦 В инвентаре нет трапок.' }

    // Дождаться возможных исправлений слотов от сервера перед последней проверкой.
    await new Promise(resolve => setTimeout(resolve, 300))
    checkActive()
    const valid = saleSlots.every((original, slot) => {
      const item = window.slots[slot]
      if (filled.has(slot)) return isNetheriteScrap(item) && item.count === 1
      return original == null ? item == null : isBlocked(item)
    })
    if (!valid || window.selectedItem) {
      throw new Error('Содержимое слотов изменилось перед подтверждением.')
    }
    if (!confirmButtonPresent(window)) throw new Error('Кнопка подтверждения в слоте 51 недоступна.')
  } catch (e) {
    log('[mc] проверка слотов продажи:', e.message)
    return { error: `${INVALID_SLOTS} ${e.message}` }
  }

  const remaining = window.slots.slice(54, 90).reduce((total, item) => total + (isNetheriteScrap(item) ? item.count : 0), 0)
  let timeout
  let onServerClose
  const serverClosed = new Promise(resolve => {
    onServerClose = packet => {
      if (packet.windowId === window.id) resolve(true)
    }
    bot._client.on('close_window', onServerClose)
    timeout = setTimeout(() => resolve(false), 2500)
  })
  try {
    await click(CONFIRM_SLOT, 0)
    if (await serverClosed) return { count: filled.size, remaining }
  } catch (e) {
    log('[mc] подтверждение продажи:', e.message)
  } finally {
    clearTimeout(timeout)
    bot._client.removeListener('close_window', onServerClose)
  }
  return { error: '⚠️ Сервер не подтвердил результат продажи. Проверь аукцион перед повтором.' }
}

module.exports = { saleMenuMatches, fillTrapSale }
