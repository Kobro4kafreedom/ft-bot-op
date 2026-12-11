const fs = require('fs')
const path = require('path')
const { createCanvas, Image } = require('@napi-rs/canvas')
const { PNG } = require('pngjs')
const { unwrapNbt } = require('./text')

const assets = path.join(__dirname, '../assets/minecraft')
const textures = new Map()
const glyphs = new Map()
const tintedFonts = new Map()
const colors = {
  black: '#000000', dark_blue: '#0000aa', dark_green: '#00aa00', dark_aqua: '#00aaaa',
  dark_red: '#aa0000', dark_purple: '#aa00aa', gold: '#ffaa00', gray: '#aaaaaa',
  dark_gray: '#555555', blue: '#5555ff', green: '#55ff55', aqua: '#55ffff',
  red: '#ff5555', light_purple: '#ff55ff', yellow: '#ffff55', white: '#ffffff'
}
const legacyColors = Object.keys(colors)
const decorations = { l: 'bold', m: 'strikethrough', n: 'underlined', o: 'italic' }

function texture (name) {
  if (!textures.has(name)) {
    const img = new Image()
    img.src = fs.readFileSync(path.join(assets, name))
    textures.set(name, img)
  }
  return textures.get(name)
}

function surface (width, height, scale) {
  const canvas = createCanvas(Math.ceil(width) * scale, Math.ceil(height) * scale)
  const ctx = canvas.getContext('2d')
  ctx.scale(scale, scale)
  ctx.imageSmoothingEnabled = false
  return { canvas, ctx }
}

function fill (ctx, color, x, y, w, h) {
  ctx.fillStyle = color
  ctx.fillRect(x, y, w, h)
}

function loadGlyphs () {
  const { providers } = require('../assets/minecraft/glyphs.json')
  for (const provider of providers) {
    const file = path.basename(provider.file)
    const img = PNG.sync.read(fs.readFileSync(path.join(assets, file)))
    const w = img.width / [...provider.chars[0]].length
    const h = img.height / provider.chars.length
    const height = provider.height ?? 8
    const ratio = height / h
    provider.chars.forEach((row, y) => [...row].forEach((char, x) => {
      if (char === '\0' || glyphs.has(char)) return
      let ink = w
      for (; ink >= 1; ink--) {
        let found = false
        for (let dy = 0; dy < h; dy++) {
          if (img.data[((y * h + dy) * img.width + x * w + ink - 1) * 4 + 3]) { found = true; break }
        }
        if (found) break
      }
      glyphs.set(char, { file, x: x * w, y: y * h, w, h, width: w * ratio, height, top: 7 - provider.ascent, advance: Math.round(ink * ratio) + 1 })
    }))
  }
}

function coloredFont (file, color) {
  const key = file + color
  if (tintedFonts.has(key)) return tintedFonts.get(key)
  if (tintedFonts.size >= 48) tintedFonts.delete(tintedFonts.keys().next().value)
  const img = texture(file)
  const { canvas, ctx } = surface(img.width, img.height, 1)
  ctx.drawImage(img, 0, 0)
  ctx.globalCompositeOperation = 'source-in'
  fill(ctx, color, 0, 0, img.width, img.height)
  tintedFonts.set(key, canvas)
  return canvas
}

function styled (value, base = {}, out = []) {
  value = unwrapNbt(value)
  if (value == null) return out
  if (typeof value === 'string') {
    if (/^[{["]/.test(value.trim())) {
      try {
        const parsed = JSON.parse(value)
        if (parsed !== value) return styled(parsed, base, out)
      } catch (_) {}
    }
    let style = base
    for (const part of value.split(/(§x(?:§[0-9a-f]){6}|§[0-9a-fklmnor])/ig)) {
      if (!part) continue
      const code = /^§([0-9a-fklmnor])$/i.exec(part)?.[1].toLowerCase()
      if (/^§x(?:§[0-9a-f]){6}$/i.test(part)) style = { ...base, color: '#' + part.slice(2).replace(/§/g, '') }
      else if (code === 'r') style = base
      else if (code && /^[0-9a-f]$/.test(code)) style = { color: legacyColors[parseInt(code, 16)] }
      else if (code && decorations[code]) style = { ...style, [decorations[code]]: true }
      else if (!code) out.push({ ...style, text: part })
    }
  } else if (Array.isArray(value)) {
    // В массиве Minecraft первый компонент задаёт стиль следующим.
    const first = unwrapNbt(value[0])
    for (const child of value) styled(child, { ...base, ...componentStyle(first) }, out)
  } else if (typeof value === 'object') {
    const style = { ...base, ...componentStyle(value) }
    styled(value.text ?? value[''] ?? value.fallback ?? value.translate, style, out)
    if (value.extra) for (const child of value.extra) styled(child, style, out)
  }
  return out
}

function componentStyle (value) {
  const style = {}
  for (const key of ['color', 'bold', 'italic', 'underlined', 'strikethrough']) {
    if (value?.[key] != null) style[key] = value[key]
  }
  return style
}

function glyph (char) {
  if (!glyphs.size) loadGlyphs()
  return glyphs.get(char) || glyphs.get(({ '━': '─', '┃': '│' })[char]) || glyphs.get('?')
}

function colorOf (name) {
  return colors[name] || (/^#[0-9a-f]{6}$/i.test(name) ? name : '#ffffff')
}

function darkened (hex) {
  return '#' + [1, 3, 5].map(pos => Math.floor(parseInt(hex.slice(pos, pos + 2), 16) / 4).toString(16).padStart(2, '0')).join('')
}

function drawLine (ctx, parts, x = 0, y = 0, shadow = true) {
  const start = x
  for (const part of parts) {
    const color = colorOf(part.color)
    for (const char of part.text) {
      if (char === '\uFE0F' || char === '\u200D') continue
      const g = char === ' ' ? null : glyph(char)
      const advance = g ? g.advance + (part.bold ? 1 : 0) : 4
      if (ctx) {
        const paint = (value, offset) => {
          if (g) {
            const font = coloredFont(g.file, value)
            const drawGlyph = (dx, dy) => ctx.drawImage(font, g.x, g.y, g.w, g.h, dx, dy, g.width, g.height)
            if (part.italic) {
              ctx.save()
              ctx.translate(x + offset + 1.5, y + offset)
              ctx.transform(1, 0, -0.25, 1, 0, 0)
              drawGlyph(0, g.top)
              if (part.bold) drawGlyph(1, g.top)
              ctx.restore()
            } else {
              drawGlyph(x + offset, y + offset + g.top)
              if (part.bold) drawGlyph(x + offset + 1, y + offset + g.top)
            }
          }
          if (part.strikethrough) fill(ctx, value, x + offset, y + offset + 3, advance, 1)
          if (part.underlined) fill(ctx, value, x + offset, y + offset + 8, advance, 1)
        }
        if (shadow) paint(darkened(color), 1)
        paint(color, 0)
      }
      x += advance
    }
  }
  return x - start
}

function textLines (parts) {
  const rows = [[]]
  for (const part of parts) {
    part.text.split(/\r?\n/).forEach((text, i) => {
      if (i) rows.push([])
      if (text) rows.at(-1).push({ ...part, text })
    })
  }
  return rows
}

function nineSlice (ctx, name, border, x, y, w, h) {
  const img = texture(name)
  const sw = [border, img.width - border * 2, border]
  const sh = [border, img.height - border * 2, border]
  const dw = [border, w - border * 2, border]
  const dh = [border, h - border * 2, border]
  let sy = 0; let dy = y
  for (let row = 0; row < 3; row++) {
    let sx = 0; let dx = x
    for (let col = 0; col < 3; col++) {
      ctx.drawImage(img, sx, sy, sw[col], sh[row], dx, dy, dw[col], dh[row])
      sx += sw[col]; dx += dw[col]
    }
    sy += sh[row]; dy += dh[row]
  }
}

module.exports = { texture, surface, fill, styled, drawLine, textLines, nineSlice }
