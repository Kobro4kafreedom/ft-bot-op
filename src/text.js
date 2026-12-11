// Превращает текстовый компонент Minecraft (JSON, NBT или строку) в обычный текст

function unwrapNbt (n) {
  if (!n || typeof n !== 'object' || !('type' in n)) return n
  switch (n.type) {
    case 'compound': return mapCompound(n.value)
    case 'list': {
      const inner = n.value || {}
      return (inner.value || []).map(v => inner.type === 'compound' ? mapCompound(v) : unwrapNbt({ type: inner.type, value: v }))
    }
    default: return n.value
  }
}

function mapCompound (o) {
  const r = {}
  for (const k of Object.keys(o || {})) r[k] = unwrapNbt(o[k])
  return r
}

function toPlain (x) {
  if (x == null) return ''
  if (typeof x === 'string') {
    const s = x.trim()
    if (s.startsWith('{') || s.startsWith('[')) {
      try { return toPlain(JSON.parse(s)) } catch (_) {}
    }
    return x.replace(/§./g, '')
  }
  if (typeof x !== 'object') return String(x)
  if (Array.isArray(x)) return x.map(toPlain).join('')
  if ('type' in x && 'value' in x && Object.keys(x).length <= 2 && typeof x.type === 'string') {
    return toPlain(unwrapNbt(x))
  }
  let out = ''
  if (x.text != null) out += toPlain(x.text)
  else if (x[''] != null) out += toPlain(x[''])
  else if (x.translate) out += x.translate + (x.with ? ' ' + toPlain(x.with) : '')
  if (x.extra) out += toPlain(x.extra)
  return out.replace(/§./g, '')
}

// Ищет в сообщении всплывающую подсказку (hoverEvent / hover_event) и возвращает её текст
function findHover (obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 10) return null
  const h = obj.hoverEvent || obj.hover_event
  if (h && typeof h === 'object') {
    const c = h.contents ?? h.value ?? h.text ?? h.content
    const text = toPlain(c)
    if (text && text.trim()) return text.trim()
  }
  for (const k of Object.keys(obj)) {
    if (k === 'hoverEvent' || k === 'hover_event') continue
    const r = findHover(obj[k], depth + 1)
    if (r) return r
  }
  return null
}

// Старые цветовые коды §x → названия цветов
const LEGACY = {
  0: 'black', 1: 'dark_blue', 2: 'dark_green', 3: 'dark_aqua', 4: 'dark_red', 5: 'dark_purple', 6: 'gold', 7: 'gray',
  8: 'dark_gray', 9: 'blue', a: 'green', b: 'aqua', c: 'red', d: 'light_purple', e: 'yellow', f: 'white'
}

function hoverOf (node) {
  const h = node.hoverEvent || node.hover_event
  if (!h || typeof h !== 'object') return null
  const t = toPlain(h.contents ?? h.value ?? h.text ?? h.content)
  return t && t.trim() ? t.trim() : null
}

// Разбирает сообщение на куски с цветом: [{ text, color, hover }]
function segments (node, color = null, hover = null, out = []) {
  if (node == null) return out
  if (typeof node === 'string') {
    // внутри текста могут быть старые коды §c и т.п.
    let cur = color
    for (const part of node.split(/(§[0-9a-fk-or])/i)) {
      const m = /^§([0-9a-fk-or])$/i.exec(part)
      if (m) { const k = m[1].toLowerCase(); if (LEGACY[k]) cur = LEGACY[k]; else if (k === 'r') cur = color; continue }
      if (part) out.push({ text: part, color: cur, hover })
    }
    return out
  }
  if (Array.isArray(node)) { for (const n of node) segments(n, color, hover, out); return out }
  if (typeof node !== 'object') return out
  if ('type' in node && 'value' in node && typeof node.type === 'string' && Object.keys(node).length <= 2) {
    return segments(unwrapNbt(node), color, hover, out)
  }
  const c = node.color || color
  const h = hoverOf(node) || hover
  const t = node.text ?? node['']
  if (t != null && t !== '') segments(String(t), c, h, out)
  if (node.extra) segments(node.extra, c, h, out)
  return out
}

// Цвет → категория: 'red' | 'green' | null
function colorKind (color) {
  if (!color) return null
  const c = String(color).toLowerCase()
  if (c === 'red' || c === 'dark_red') return 'red'
  if (c === 'green' || c === 'dark_green') return 'green'
  const m = /^#([0-9a-f]{6})$/.exec(c)
  if (m) {
    const n = parseInt(m[1], 16)
    const r = n >> 16; const g = (n >> 8) & 255; const b = n & 255
    if (r > 170 && g < 120 && b < 120) return 'red'
    if (g > 150 && r < 140 && b < 140) return 'green'
  }
  return null
}

module.exports = { toPlain, findHover, segments, colorKind, unwrapNbt }
