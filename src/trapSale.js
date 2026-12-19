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
function isCrossedPotion (item) {
  if (!/^(?:splash_|lingering_)?potion$/.test(nameOf(item))) return false
  const effects = item.componentMap?.get('potion_contents')?.data?.customEffects
  if (Array.isArray(effects) && effects.length > 0) {
    // Minecraft 1.21.4: Speed = 0, Strength = 4, level III = amplifier 2.
    return [0, 4].every(id => effects.some(effect => effect.id === id && effect.details?.amplifier === 2))
  }
  const lore = loreOf(item)
  return /(?:скорость|speed)\s*(?:III|Ⅲ|3)(?![a-zа-яё\d])/iu.test(lore) &&
    /(?:сила|strength)\s*(?:III|Ⅲ|3)(?![a-zа-яё\d])/iu.test(lore)
}

const TRAP_SALE = {
  matches: isNetheriteScrap,
  lotSize: 1,
  inventoryLabel: 'Незеритовый лом',
  noLots: '📦 В инвентаре нет трапок.'
}
const POTION_SALE = {
  matches: isCrossedPotion,
  lotSize: 8,
  inventoryLabel: 'Скрещённые зелья',
  noLots: '📦 В инвентаре нет полного стака из 8 скрещённых зелий со Скоростью III и Силой III.'
}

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

function personalAuctionMatches (window, username) {
  if (!window) return false
  const title = toPlain(window.title)
  const owner = /(?:аукцион|auction)\s*:\s*([a-z0-9_]{3,16})(?![a-z0-9_])/i.exec(title)?.[1]
  return owner?.toLowerCase() === username.toLowerCase() && window.inventoryStart === INVENTORY_START &&
    Array.isArray(window.slots) && window.slots.length >= INVENTORY_END
}

const inventoryCount = (window, matches) => window.slots.slice(INVENTORY_START, INVENTORY_END)
  .reduce((total, item) => total + (matches(item) ? item.count : 0), 0)

function auctionScrapSnapshot (window, username, { matches, lotSize } = TRAP_SALE) {
  if (!personalAuctionMatches(window, username)) return null
  return {
    lots: window.slots.slice(0, SALE_SLOTS).filter(item => matches(item) && item.count === lotSize).length,
    inventory: inventoryCount(window, matches)
  }
}

async function removeAuctionLots (bot, initialWindow, username, { matches }, isActive, options = {}) {
  let count = 0
  let units = 0
  let window = initialWindow
  let pending = options.pending
  const visited = new Set()
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
  const fingerprint = win => JSON.stringify([toPlain(win.title), ...win.slots.slice(0, INVENTORY_START)
    .map(item => item ? [nameOf(item), item.count, labelOf(item), loreOf(item)] : null)])
  const nextPage = item => /^(?:впер[её]д|next)$/iu.test(labelOf(item)) || /следующ(?:ая|ую)\s+страниц|след\.\s*страниц|страниц[а-яё]*\s+впер[её]д|next page/iu.test(labelOf(item) + ' ' + loreOf(item))

  async function clickAndWait (slot, hasChanged, error) {
    if (!isActive() || bot._client.state !== 'play' || bot.currentWindow !== window || window.selectedItem) {
      throw new Error('Состояние аукциона изменилось перед кликом.')
    }
    let timer
    try {
      await Promise.race([
        bot.clickWindow(slot, 0, 0),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Сервер не ответил на клик.')), 2500)
        })
      ])
    } finally {
      clearTimeout(timer)
    }
    for (let attempt = 0; attempt < 30; attempt++) {
      await delay(100)
      if (!isActive() || bot._client.state !== 'play') throw new Error('Соединение с аукционом прервалось.')
      const current = bot.currentWindow
      if (personalAuctionMatches(current, username) && !current.selectedItem && hasChanged(current)) {
        window = current
        return
      }
    }
    throw new Error(error)
  }

  try {
    const deadline = options.deadline ?? Date.now() + 60_000
    if (pending) {
      const returned = inventoryCount(window, matches) - pending.before
      if (returned === pending.quantity) {
        count++
        units += returned
      } else if (returned !== 0) {
        return { count, units, error: 'После обновления аукциона количество предметов изменилось. Проверь инвентарь.' }
      }
      pending = null
    }
    while (Date.now() < deadline) {
      const slot = window.slots.slice(0, SALE_SLOTS).findIndex(matches)
      if (slot >= 0) {
        const quantity = window.slots[slot].count
        if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error('Не удалось определить размер лота.')
        const before = inventoryCount(window, matches)
        pending = { before, quantity }
        await clickAndWait(slot, current => inventoryCount(current, matches) === before + quantity,
          `Сервер не подтвердил возврат лота из слота ${slot + 1} в инвентарь.`)
        count++
        units += quantity
        pending = null
        await delay(options.slow ? 450 : 200)
        visited.clear()
        continue
      }

      const navigation = window.slots.slice(SALE_SLOTS, INVENTORY_START)
        .map((item, index) => nextPage(item) ? index + SALE_SLOTS : -1).filter(slot => slot >= 0)
      if (!navigation.length) {
        const page = /(?:страница|page)\s*(\d+)\s*(?:\/|из)\s*(\d+)/iu.exec(toPlain(window.title))
        if (page && Number(page[1]) < Number(page[2])) throw new Error('В аукционе есть ещё страницы, но кнопка перехода не распознана.')
        return { count, units }
      }
      if (navigation.length > 1) throw new Error('Не удалось однозначно определить кнопку следующей страницы.')
      const currentPage = fingerprint(window)
      if (visited.has(currentPage)) throw new Error('Аукцион повторно открыл уже проверенную страницу.')
      visited.add(currentPage)
      await clickAndWait(navigation[0], current => fingerprint(current) !== currentPage,
        'Сервер не открыл следующую страницу аукциона.')
    }
    return { count, units, error: 'Истекло время проверки аукциона.' }
  } catch (e) {
    return { count, units, error: e.message, ...(pending && isActive() ? { pending } : {}) }
  }
}

function confirmedListingCount (text, price) {
  const match = /на продажу успешно выставлено\s+(\d+)\s+(?:предмет[а-яё]*|лот[а-яё]*)\s+по\s*[$＄]\s*(\d{1,3}(?:[ ,.\u00a0\u202f]\d{3})+|\d+)(?!\d|[.,]\d)/iu.exec(text)
  if (match?.[2].replace(/\D/g, '') !== price) return 0
  return Number(match[1])
}

function verifyTrapSale (before, after, count, { lotSize, inventoryLabel } = TRAP_SALE, confirmed = 0) {
  const newLots = after.lots - before.lots
  const removed = before.inventory - after.inventory
  const inventoryLots = removed / lotSize
  // Уже купленные или ещё не появившиеся в списке лоты могут отсутствовать на странице.
  const soldByServer = confirmed === inventoryLots || confirmed === removed
  if (Number.isInteger(inventoryLots) && inventoryLots > 0 && inventoryLots <= count &&
      (newLots === inventoryLots || soldByServer)) {
    const result = { count: inventoryLots, remaining: after.inventory }
    if (inventoryLots < count) result.attempted = count
    return result
  }
  return {
    retryable: !confirmed && newLots === 0 && removed === 0,
    error: `⚠️ Выставление не подтверждено. Новых лотов: ${Math.max(0, newLots)} из ${count}. ${inventoryLabel} в инвентаре: ${before.inventory} → ${after.inventory} шт.`
  }
}

const INVALID_SLOTS = '⚠️ Продажа отменена. Не удалось подтвердить корректность заполнения слотов.'

async function fillTrapSale (bot, window, isActive, maxLots = SALE_SLOTS, { matches, lotSize, noLots } = TRAP_SALE) {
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
          placed.stackSize = Math.max(placed.stackSize || 1, carried.stackSize || 1)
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

  const hasCount = (item, count) => matches(item) && item.count === count
  const inventory = () => window.slots.slice(INVENTORY_START, INVENTORY_END)
  const slotDescription = item => item ? `${nameOf(item)} × ${item.count}` : 'пусто'

  async function pickLot () {
    const items = inventory()
    const exactLot = items.findIndex(item => hasCount(item, lotSize))
    const sourceIndex = exactLot >= 0 ? exactLot : items.findIndex(item => matches(item) && item.count > lotSize)
    if (sourceIndex < 0) return false
    const source = INVENTORY_START + sourceIndex
    const count = items[sourceIndex].count
    const empty = items.findIndex(item => item == null)
    if (count > lotSize && empty < 0) throw new Error('Освободи одну ячейку инвентаря для разделения стака.')
    if (window.selectedItem) throw new Error('Перед переносом на курсоре оказался предмет.')

    await click(source, 0)
    await waitForSlots(
      () => hasCount(window.selectedItem, count) && window.slots[source] == null,
      'Не удалось взять предметы из инвентаря.'
    )
    if (count === lotSize) return true
    // У кастомных зелий FunTime стак больше стандартного размера Minecraft.
    window.selectedItem.stackSize = Math.max(window.selectedItem.stackSize || 1, count)

    const staging = INVENTORY_START + empty
    if (window.slots[staging] != null) throw new Error('Ячейка для разделения стака занята.')
    for (let amount = 1; amount <= lotSize; amount++) {
      if (!hasCount(window.selectedItem, count - amount + 1) ||
          (amount === 1 ? window.slots[staging] != null : !hasCount(window.slots[staging], amount - 1))) {
        throw new Error('Состояние стака изменилось во время разделения.')
      }
      if (amount > 1) window.slots[staging].stackSize = Math.max(window.slots[staging].stackSize || 1, lotSize)
      await click(staging, 1)
      await waitForSlots(
        () => hasCount(window.slots[staging], amount) && hasCount(window.selectedItem, count - amount),
        `Не удалось собрать лот из ${lotSize} шт. в инвентаре.`
      )
    }
    if (window.slots[source] != null) throw new Error('Ячейка для возврата стака занята.')
    await click(source, 0)
    await waitForSlots(
      () => window.selectedItem == null && hasCount(window.slots[source], count - lotSize),
      'Остаток стака не вернулся в инвентарь.'
    )
    if (!hasCount(window.slots[staging], lotSize)) throw new Error('Отделённый лот изменился в инвентаре.')
    await click(staging, 0)
    await waitForSlots(
      () => hasCount(window.selectedItem, lotSize) && window.slots[staging] == null,
      'Не удалось взять отделённый лот.'
    )
    return true
  }

  let confirmSlot
  try {
    for (let slot = 0; slot < SALE_SLOTS; slot++) {
      if (saleSlots[slot] != null) continue
      checkActive()
      if (!await pickLot()) break
      if (window.slots[slot] != null || !hasCount(window.selectedItem, lotSize)) {
        throw new Error(`Перед переносом слот ${slot + 1} или предмет на курсоре изменился.`)
      }
      // Обычный левый клик в меню получает только один готовый лот с курсора.
      await click(slot, 0)
      await new Promise(resolve => setTimeout(resolve, 125))
      await waitForSlots(
        () => hasCount(window.slots[slot], lotSize) && window.selectedItem == null,
        () => `Слот ${slot + 1} после переноса: ${slotDescription(window.slots[slot])}. На курсоре: ${slotDescription(window.selectedItem)}.`
      )
      filled.add(slot)
      if (filled.size === maxLots) break
    }
    if (!filled.size) return { error: noLots }

    await new Promise(resolve => setTimeout(resolve, 300))
    checkActive()
    const mismatch = saleSlots.findIndex((original, slot) => {
      const item = window.slots[slot]
      if (filled.has(slot)) return !hasCount(item, lotSize)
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
    log(`[mc] sellgui: нажимаю галочку в слоте ${button}, индекс протокола ${confirmSlot}, лотов ${filled.size}, по ${lotSize} шт.`)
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

module.exports = { labelOf, personalAuctionMatches, removeAuctionLots, saleMenuMatches, fillTrapSale, auctionScrapSnapshot, confirmedListingCount, verifyTrapSale, TRAP_SALE, POTION_SALE }
