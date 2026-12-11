const { toPlain, unwrapNbt } = require('./text')
const { texture, surface, fill, styled, drawLine, textLines, nineSlice } = require('./gameImage')
const itemTextures = require('../assets/minecraft/items.json')

const REPORT_TITLE = /^репорты\s+на\s+игрока\s+([a-z0-9_]{3,16})\b/i
const CHEST = /^(?:minecraft:)?ender_chest$/

function reportMenu (window, nick) {
  const match = REPORT_TITLE.exec(toPlain(window.title).trim())
  if (!match || (nick && match[1].toLowerCase() !== nick.toLowerCase())) return null
  const slots = window.slots.slice(0, window.inventoryStart)
  const inventory = window.slots.slice(window.inventoryStart, window.inventoryStart + 36)
  const chests = slots.flatMap((item, index) => CHEST.test(item?.name) ? [index] : [])
  return { title: window.title, nick: match[1], slots, inventory, chests }
}

function enderChest (ctx, x, y) {
  const skin = texture('ender-chest.png')
  ctx.save()
  ctx.translate(x + 1, y + 4)

  function side (direction, tx, shade) {
    ctx.save()
    ctx.translate(direction === 1 ? 0 : 7, direction === 1 ? 0 : 3.5)
    ctx.transform(1, direction / 2, 0, 1, 0, 0)
    ctx.drawImage(skin, tx, 14, 14, 5, 0, 0, 7, 3)
    ctx.drawImage(skin, tx, 33, 14, 10, 0, 3, 7, 6)
    fill(ctx, shade, 0, 0, 7, 9)
    if (direction < 0) ctx.drawImage(skin, 1, 1, 2, 4, 2.5, 2, 1.5, 3)
    ctx.restore()
  }

  side(1, 0, '#00000032')
  side(-1, 14, '#00000068')
  ctx.transform(0.5, 0.25, 0.5, -0.25, 0, 0)
  ctx.drawImage(skin, 14, 0, 14, 14, 0, 0, 14, 14)
  ctx.restore()
}

function drawItem (ctx, item, x, y) {
  if (!item) return
  const name = item.name?.replace(/^minecraft:/, '')
  if (name === 'ender_chest') {
    enderChest(ctx, x, y)
  } else {
    const tile = itemTextures[name] || itemTextures[name?.replace(/_pane$/, '')] || itemTextures[name + '_front']
    if (tile) {
      ctx.drawImage(texture('items.png'), ...tile, 16, 16, x, y, 16, 16)
    } else {
      drawLine(ctx, styled('?'), x + 5, y + 4)
    }
  }
  if (item.count > 1) {
    const count = styled(String(item.count))
    drawLine(ctx, count, x + 17 - drawLine(null, count), y + 9)
  }
}

function tooltip (item) {
  const rawLore = unwrapNbt(item.customLore)
  const lore = Array.isArray(rawLore) ? rawLore : rawLore == null ? [] : [rawLore]
  const title = item.customName || item.componentMap?.get('item_name')?.data || 'Эндер-сундук'
  const rows = [title, ...lore].flatMap(line => textLines(styled(line)))
  rows.push(styled('minecraft:ender_chest', { color: 'dark_gray' }))
  if (item.components?.length) {
    const n = item.components.length
    const suffix = n % 100 >= 11 && n % 100 <= 14 ? 'ов' : n % 10 === 1 ? '' : n % 10 >= 2 && n % 10 <= 4 ? 'а' : 'ов'
    rows.push(styled(`${n} компонент${suffix}`, { color: 'dark_gray' }))
  }
  return rows
}

function windowPhoto (window) {
  const end = window.inventoryStart
  return prepareWindow({
    title: window.title,
    slots: window.slots.slice(0, end),
    inventory: window.slots.slice(end, end + 36)
  }).canvas.toBuffer('image/png')
}

function prepareWindow (menu) {
  const rows = Math.max(1, Math.ceil(menu.slots.length / 9))
  const left = 8
  const top = 8
  const splitsAt = rows * 18 + 17
  const title = styled(menu.title, { color: 'dark_red' })
  const width = Math.max(left + 176 + 8, left + 8 + drawLine(null, title) + 6)
  const height = top + splitsAt + 96 + 8
  const { canvas, ctx } = surface(width, height, 2)
  fill(ctx, '#343942', 0, 0, width, height)
  const container = texture('container.png')
  ctx.drawImage(container, 0, 0, 176, splitsAt, left, top, 176, splitsAt)
  ctx.drawImage(container, 0, 126, 176, 96, left, top + splitsAt, 176, 96)
  drawLine(ctx, title, left + 8, top + 6, false)
  menu.slots.forEach((item, i) => drawItem(ctx, item, left + 8 + i % 9 * 18, top + 18 + Math.floor(i / 9) * 18))
  menu.inventory?.forEach((item, i) => drawItem(ctx, item, left + 8 + i % 9 * 18, top + rows * 18 + 31 + Math.floor(i / 9) * 18 + (i >= 27 ? 4 : 0)))
  return { canvas, width, height, left, top }
}

function reportFrame (background, item, slot) {
  const { left, top } = background
  const slotX = left + 8 + slot % 9 * 18
  const slotY = top + 18 + Math.floor(slot / 9) * 18
  const lines = tooltip(item)
  const tipX = slotX + 12
  const tipY = Math.max(13, slotY - 8)
  const tipWidth = Math.max(...lines.map(line => drawLine(null, line)))
  const tipHeight = lines.length * 10 + 2
  const width = Math.max(background.width, tipX + tipWidth + 12)
  const height = Math.max(background.height, tipY + tipHeight + 12)
  const { canvas, ctx } = surface(width, height, 2)
  fill(ctx, '#343942', 0, 0, width, height)

  ctx.drawImage(background.canvas, 0, 0, background.width, background.height)
  ctx.drawImage(texture('slot-highlight.png'), slotX - 4, slotY - 4)

  nineSlice(ctx, 'tooltip-background.png', 9, tipX - 12, tipY - 12, tipWidth + 24, tipHeight + 24)
  nineSlice(ctx, 'tooltip-frame.png', 10, tipX - 12, tipY - 12, tipWidth + 24, tipHeight + 24)
  lines.forEach((line, i) => drawLine(ctx, line, tipX, tipY + i * 10 + (i ? 2 : 0)))
  return canvas
}

function combineFrames (frames) {
  if (frames.length === 1) return frames[0]
  const gap = 6
  const width = Math.max(...frames.map(frame => frame.width))
  const height = Math.max(...frames.map(frame => frame.height))
  const rows = Math.ceil(frames.length / 2)
  const { canvas, ctx } = surface(width * 2 + gap, height * rows + gap * (rows - 1), 1)
  fill(ctx, '#23272e', 0, 0, canvas.width, canvas.height)
  frames.forEach((frame, i) => ctx.drawImage(frame, i % 2 * (width + gap), Math.floor(i / 2) * (height + gap)))
  return canvas
}

function reportPhotos (menu, maxAttachments) {
  const background = prepareWindow(menu)
  const framesPerPhoto = Math.ceil(menu.chests.length / maxAttachments)
  const photos = []
  for (let offset = 0; offset < menu.chests.length; offset += framesPerPhoto) {
    const frames = menu.chests.slice(offset, offset + framesPerPhoto).map(slot => reportFrame(background, menu.slots[slot], slot))
    photos.push(combineFrames(frames))
  }
  return photos
}

module.exports = { windowPhoto, reportMenu, reportPhotos }
