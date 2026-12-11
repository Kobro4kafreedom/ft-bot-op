const { toPlain, unwrapNbt } = require('./text')
const { log } = require('./log')

const SALE_SLOTS = 45
const INVENTORY_START = 54
const INVENTORY_END = 90
const CANCEL_SLOT = 48
const CONFIRM_SLOT = 50 // шестой ряд, шестая колонка
const nameOf = item => item?.name?.replace(/^minecraft:/, '')
const cleanText = value => toPlain(value).replace(/[\p{Cf}\uE000-\uF8FF]/gu, '').trim()
const labelOf = item => [
  item?.componentMap?.get('custom_name')?.data,
  item?.customName,
  item?.componentMap?.get('item_name')?.data,
  unwrapNbt(item?.nbt)?.display?.Name
].map(cleanText).find(Boolean) || ''

function loreOf (item) {
  const lore = unwrapNbt(item?.componentMap?.get('lore')?.data ?? item?.customLore ??
    unwrapNbt(item?.nbt)?.display?.Lore)
  return (Array.isArray(lore) ? lore : [lore]).map(cleanText).join(' ').replace(/\s+/g, ' ')
}

const isNetheriteScrap = item => nameOf(item) === 'netherite_scrap'
const isBlocked = item => ['gray_dye', 'light_gray_dye'].includes(nameOf(item))
const isGreenControl = item => /^(?:lime|green)_(?:dye|wool|concrete|terracotta|stained_glass(?:_pane)?)$/.test(nameOf(item))
const cancelLabel = item => /отмен|назад|выход|cancel|back/i.test(labelOf(item))
const confirmLabel = item => /^(?:[✔✓✅]\s*|(?:нажми(?:те)?(?:,? чтобы)?\s+)?(?:подтвердить|подтверждение|выставить|продать|confirm|list items)(?:\s|[.!:]|$))/i.test(labelOf(item))

function findConfirmSlot (window) {
  const candidates = []
  for (let slot = SALE_SLOTS; slot < INVENTORY_START; slot++) {
    const item = window.slots[slot]
    if (item && !isBlocked(item) && !isNetheriteScrap(item) && !cancelLabel(item)) candidates.push(slot)
  }

  // На FunTime зелёная галочка отрисовывается ресурс-паком поверх minecraft:paper.
  const papers = candidates.filter(slot => nameOf(window.slots[slot]) === 'paper')
  const sellAll = papers.filter(slot => /выставит все предметы из меню на аукцион/i.test(loreOf(window.slots[slot])))
  if (sellAll.length) return sellAll.length === 1 ? sellAll[0] : null
  const confirmPapers = papers.filter(slot => /^подтвердить[.!]?$/i.test(labelOf(window.slots[slot])))
  if (confirmPapers.length) return confirmPapers.length === 1 ? confirmPapers[0] : null

  const labeled = candidates.filter(slot => confirmLabel(window.slots[slot]))
  if (labeled.length) return labeled.length === 1 ? labeled[0] : null
  const green = candidates.filter(slot => isGreenControl(window.slots[slot]))
  if (green.length) return green.length === 1 ? green[0] : null

  // Иконки ресурс-пака могут использовать один и тот же базовый предмет.
  const cancel = window.slots[CANCEL_SLOT]
  return candidates.includes(CONFIRM_SLOT) && nameOf(cancel) && !isBlocked(cancel) &&
    !isNetheriteScrap(cancel) ? CONFIRM_SLOT : null
}

function saleMenuMatches (window, price) {
  const title = toPlain(window.title)
  const amount = /продажа\s*:\s*\$?\s*(\d{1,3}(?:[, .\u00a0\u202f]\d{3})+|\d+)(?![\d.,\p{L}])/iu.exec(title)
  return amount?.[1].replace(/\D/g, '') === price &&
    window.inventoryStart === INVENTORY_START && Array.isArray(window.slots) && window.slots.length >= INVENTORY_END
}

function auctionScrapSnapshot (window, username) {
  const title = toPlain(window.title)
  const owner = /(?:аукцион|auction)\s*:\s*([a-z0-9_]{3,16})(?![a-z0-9_])/i.exec(title)?.[1]
  if (owner?.toLowerCase() !== username.toLowerCase() || window.inventoryStart !== INVENTORY_START ||
      !Array.isArray(window.slots) || window.slots.length < INVENTORY_END) return null

  return {
    lots: window.slots.slice(0, SALE_SLOTS).filter(item => isNetheriteScrap(item) && item.count === 1).length,
    inventory: window.slots.slice(INVENTORY_START, INVENTORY_END)
      .reduce((total, item) => total + (isNetheriteScrap(item) ? item.count : 0), 0)
  }
}

function verifyTrapSale (before, after, count) {
  const newLots = after.lots - before.lots
  const removed = before.inventory - after.inventory
  if (newLots === count && removed === count) return { count, remaining: after.inventory }
  return {
    error: `⚠️ Выставление не подтверждено. Новых одиночных лотов: ${Math.max(0, newLots)} из ${count}. Незеритовый лом в инвентаре: ${before.inventory} → ${after.inventory} шт.`
  }
}

const INVALID_SLOTS = '⚠️ Продажа отменена. Не удалось подтвердить корректность заполнения слотов.'

async function fillTrapSale (bot, window, isActive, maxLots = SALE_SLOTS) {
  const saleSlots = window.slots.slice(0, SALE_SLOTS)
  if (saleSlots.every(isBlocked)) return { error: '⛔ Все слоты аукциона заняты.' }
  if (window.selectedItem) return { error: `${INVALID_SLOTS} На курсоре уже есть предмет.` }
  const unexpected = saleSlots.findIndex(item => item != null && !isBlocked(item))
  if (unexpected >= 0) {
    return { error: `${INVALID_SLOTS} В слоте ${unexpected + 1} неожиданный предмет: ${nameOf(saleSlots[unexpected])}.` }
  }

  const filled = new Set()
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

  const isScrapCount = (item, count) => isNetheriteScrap(item) && item.count === count
  const inventory = () => window.slots.slice(INVENTORY_START, INVENTORY_END)
  const slotDescription = item => item ? `${nameOf(item)} × ${item.count}` : 'пусто'

  async function pickOneScrap () {
    const items = inventory()
    const single = items.findIndex(item => isScrapCount(item, 1))
    const sourceIndex = single >= 0 ? single : items.findIndex(item => isNetheriteScrap(item) && item.count > 1)
    if (sourceIndex < 0) return false
    const source = INVENTORY_START + sourceIndex
    const count = items[sourceIndex].count
    const empty = items.findIndex(item => item == null)
    if (count > 1 && empty < 0) throw new Error('Освободи одну ячейку инвентаря для разделения стака.')
    if (window.selectedItem) throw new Error('Перед переносом на курсоре оказался предмет.')

    await click(source, 0)
    await waitForSlots(
      () => isScrapCount(window.selectedItem, count) && window.slots[source] == null,
      'Не удалось взять незеритовый лом из инвентаря.'
    )
    if (count === 1) return true

    const staging = INVENTORY_START + empty
    if (window.slots[staging] != null) throw new Error('Ячейка для разделения стака занята.')
    await click(staging, 1)
    await waitForSlots(
      () => isScrapCount(window.slots[staging], 1) && isScrapCount(window.selectedItem, count - 1),
      'Не удалось отделить одну единицу лома в инвентаре.'
    )
    if (window.slots[source] != null) throw new Error('Ячейка для возврата стака занята.')
    await click(source, 0)
    await waitForSlots(
      () => window.selectedItem == null && isScrapCount(window.slots[source], count - 1),
      'Остаток стака не вернулся в инвентарь.'
    )
    if (!isScrapCount(window.slots[staging], 1)) throw new Error('Отделённый лом изменился в инвентаре.')
    await click(staging, 0)
    await waitForSlots(
      () => isScrapCount(window.selectedItem, 1) && window.slots[staging] == null,
      'Не удалось взять отделённую единицу лома.'
    )
    return true
  }

  let confirmSlot
  try {
    for (let slot = 0; slot < SALE_SLOTS; slot++) {
      if (saleSlots[slot] != null) continue
      checkActive()
      if (!await pickOneScrap()) break
      if (window.slots[slot] != null || !isScrapCount(window.selectedItem, 1)) {
        throw new Error(`Перед переносом слот ${slot + 1} или предмет на курсоре изменился.`)
      }
      // Обычный левый клик в меню получает только одну единицу с курсора.
      await click(slot, 0)
      await new Promise(resolve => setTimeout(resolve, 125))
      await waitForSlots(
        () => isScrapCount(window.slots[slot], 1) && window.selectedItem == null,
        () => `Слот ${slot + 1} после переноса: ${slotDescription(window.slots[slot])}. На курсоре: ${slotDescription(window.selectedItem)}.`
      )
      filled.add(slot)
      if (filled.size === maxLots) break
    }
    if (!filled.size) return { error: '📦 В инвентаре нет трапок.' }

    await new Promise(resolve => setTimeout(resolve, 300))
    checkActive()
    const mismatch = saleSlots.findIndex((original, slot) => {
      const item = window.slots[slot]
      if (filled.has(slot)) return !isScrapCount(item, 1)
      return original == null ? item != null : !isBlocked(item)
    })
    if (mismatch >= 0) {
      throw new Error(`Слот ${mismatch + 1} изменился перед подтверждением: ${slotDescription(window.slots[mismatch])}.`)
    }
    if (window.selectedItem) throw new Error('Перед подтверждением на курсоре оказался предмет.')
    confirmSlot = findConfirmSlot(window)
    if (confirmSlot == null) {
      const row = window.slots.slice(SALE_SLOTS, INVENTORY_START)
        .map((item, index) => `${SALE_SLOTS + index}: ${nameOf(item) || 'пусто'} ${labelOf(item)}`).join(' | ')
      log('[mc] sellgui: нижний ряд:', row)
      throw new Error('Не удалось однозначно определить кнопку подтверждения в нижнем ряду.')
    }
  } catch (e) {
    log('[mc] проверка слотов продажи:', e.message)
    return { error: `${INVALID_SLOTS} ${e.message}` }
  }

  let timeout
  let onServerClose
  const serverClosed = new Promise(resolve => {
    onServerClose = packet => {
      if (packet.windowId === window.id) resolve(true)
    }
    bot._client.on('close_window', onServerClose)
    timeout = setTimeout(() => resolve(false), 2500)
  })
  const control = window.slots[confirmSlot]
  const button = `${confirmSlot + 1} (${nameOf(control)}${labelOf(control) ? `, ${labelOf(control)}` : ''})`
  let confirmation = `слот ${button}, отправку клика не удалось подтвердить`
  try {
    log(`[mc] sellgui: нажимаю галочку в слоте ${button}, индекс протокола ${confirmSlot}, одиночных лотов ${filled.size}`)
    await click(confirmSlot, 0)
    const closed = await serverClosed
    confirmation = `слот ${button}, клик отправлен, сервер ${closed ? 'закрыл меню' : 'не закрыл меню в течение 2,5 с'}`
    log(`[mc] sellgui: ${confirmation}`)
  } catch (e) {
    log('[mc] подтверждение продажи:', e.message)
  } finally {
    clearTimeout(timeout)
    bot._client.removeListener('close_window', onServerClose)
  }
  return { count: filled.size, confirmation }
}

module.exports = { saleMenuMatches, fillTrapSale, auctionScrapSnapshot, verifyTrapSale }
