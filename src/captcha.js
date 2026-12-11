// Чтение капчи: картинки — это карты в рамках на 4 стенах вокруг игрока.
// Собираем каждую стену в PNG и определяем, какая стоит перед прицелом.
const { PNG } = require('pngjs')
const { colorOf } = require('./mapColors')

// Подпись стены — где она стоит относительно бота (рамка смотрит в обратную сторону)
const FACING_NAMES = { 2: 'юг', 3: 'север', 4: 'восток', 5: 'запад' }
const MAP_SIZE = 128
const BG = [40, 40, 40] // фон для прозрачных пикселей

// Ищем id карты внутри предмета из метаданных рамки (формат 1.20.5+: components[].type === 'map_id')
function findMapId (v, depth = 0) {
  if (!v || typeof v !== 'object' || depth > 6) return null
  if (Array.isArray(v.components)) {
    for (const c of v.components) {
      if (!c) continue
      const t = String(c.type || '')
      if (t === 'map_id' || t === 'minecraft:map_id') {
        const d = c.data
        const id = typeof d === 'object' && d !== null ? (d.value ?? d.id) : d
        if (Number.isInteger(id)) return id
      }
    }
  }
  for (const k of Object.keys(v)) {
    if ((k === 'map_id' || k === 'mapId') && Number.isInteger(v[k])) return v[k]
    const r = findMapId(v[k], depth + 1)
    if (r != null) return r
  }
  return null
}

// Если направление рамки неизвестно — считаем, что она смотрит на игрока (стены вокруг него)
function guessFacing (framePos, playerPos) {
  const dx = playerPos.x - framePos.x
  const dz = playerPos.z - framePos.z
  if (Math.abs(dx) > Math.abs(dz)) return dx > 0 ? 5 : 4
  return dz > 0 ? 3 : 2
}

// Координата «вправо» для зрителя, который смотрит на стену
function rightCoord (facing, bx, bz) {
  switch (facing) {
    case 3: return bx // стена смотрит на юг, зритель смотрит на север, справа +x
    case 2: return -bx
    case 5: return -bz
    case 4: return bz
    default: return bx
  }
}

// Пиксель карты с учётом поворота рамки (rot шагами по 90° по часовой)
function sample (buf, rot, x, y) {
  const n = MAP_SIZE - 1
  let sx, sy
  switch (rot & 3) {
    case 1: sx = y; sy = n - x; break
    case 2: sx = n - x; sy = n - y; break
    case 3: sx = n - y; sy = x; break
    default: sx = x; sy = y
  }
  return buf[sy * MAP_SIZE + sx]
}

class CaptchaReader {
  constructor (bot) {
    this.bot = bot
    this.maps = new Map() // id карты -> Uint8Array(128*128)
    this.spawnData = new Map() // id сущности -> objectData (направление рамки)

    bot._client.on('map', p => this._onMap(p))
    bot._client.on('spawn_entity', p => {
      this.spawnData.set(p.entityId, p.objectData ?? p.data)
    })
  }

  _onMap (p) {
    const id = p.itemDamage ?? p.mapId ?? p.map_id
    if (id == null) return
    let buf = this.maps.get(id)
    if (!buf) {
      buf = new Uint8Array(MAP_SIZE * MAP_SIZE)
      this.maps.set(id, buf)
    }
    const cols = p.columns || 0
    if (!cols || !p.data) return
    const rows = p.rows || 0
    const x0 = p.x || 0
    const y0 = p.y || 0
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const tx = x0 + c
        const ty = y0 + r
        if (tx >= MAP_SIZE || ty >= MAP_SIZE) continue
        buf[ty * MAP_SIZE + tx] = p.data[r * cols + c]
      }
    }
  }

  // Все рамки (в т.ч. невидимые) и «дисплеи предметов» с картами рядом с ботом
  listFrames (radius = 16) {
    const me = this.bot.entity
    if (!me) return []
    const out = []
    for (const e of Object.values(this.bot.entities)) {
      if (!e || e === me || !e.name) continue
      const isFrame = e.name.includes('item_frame')
      if (!isFrame && e.name !== 'item_display') continue
      if (e.position.distanceTo(me.position) > radius) continue
      const meta = e.metadata || []
      let mapId = null
      for (const v of meta) {
        mapId = findMapId(v)
        if (mapId != null) break
      }
      if (mapId == null) continue
      let facing = isFrame ? (this.spawnData.get(e.id) ?? e.objectData) : null
      if (!(facing >= 2 && facing <= 5)) facing = guessFacing(e.position, me.position)
      const rot = isFrame && Number.isInteger(meta[9]) ? meta[9] % 4 : 0
      out.push({ entityId: e.id, pos: e.position, facing, mapId, rot })
    }
    return out
  }

  // Группируем рамки в стены, проверяем, что все карты загружены
  readWalls () {
    const frames = this.listFrames()
    const groups = new Map()
    for (const f of frames) {
      if (!groups.has(f.facing)) groups.set(f.facing, [])
      groups.get(f.facing).push(f)
    }
    const walls = []
    for (const [facing, list] of groups) {
      if (!list.every(f => this.maps.has(f.mapId))) continue // картинки этой стены ещё не пришли
      walls.push({ facing, name: FACING_NAMES[facing] || String(facing), frames: list })
    }
    return walls
  }

  // Какая стена ближе всего к направлению взгляда
  pickFront (walls) {
    const me = this.bot.entity
    const dx = -Math.sin(me.yaw)
    const dz = -Math.cos(me.yaw)
    let best = null
    let bestScore = -Infinity
    for (const w of walls) {
      let cx = 0; let cz = 0
      for (const f of w.frames) { cx += f.pos.x; cz += f.pos.z }
      cx = cx / w.frames.length - me.position.x
      cz = cz / w.frames.length - me.position.z
      const len = Math.hypot(cx, cz) || 1
      const score = (dx * cx + dz * cz) / len
      if (score > bestScore) { bestScore = score; best = w }
    }
    return best
  }

  renderWall (wall) {
    // Раскладываем карты по сетке по их реальным координатам (столбцы и строки — «кучки» близких значений)
    const raw = wall.frames.map(f => ({ f, u: rightCoord(wall.facing, f.pos.x, f.pos.z), v: -f.pos.y }))
    const clusters = vals => {
      const sorted = [...new Set(vals)].sort((a, b) => a - b)
      const idx = new Map()
      let n = -1
      let last = -Infinity
      for (const x of sorted) { if (x - last > 0.4) n++; idx.set(x, n); last = x }
      return { idx, count: n + 1 }
    }
    const U = clusters(raw.map(c => c.u))
    const Vv = clusters(raw.map(c => c.v))
    const cells = raw.map(c => ({ f: c.f, u: U.idx.get(c.u), v: Vv.idx.get(c.v) }))
    const minU = 0
    const minV = 0
    const cols = Math.min(10, U.count)
    const rows = Math.min(10, Vv.count)
    const w0 = cols * MAP_SIZE
    const h0 = rows * MAP_SIZE
    const scale = Math.max(1, Math.min(5, Math.floor(640 / Math.max(w0, h0))))
    const png = new PNG({ width: w0 * scale, height: h0 * scale })

    for (let i = 0; i < png.data.length; i += 4) {
      png.data[i] = BG[0]; png.data[i + 1] = BG[1]; png.data[i + 2] = BG[2]; png.data[i + 3] = 255
    }
    for (const { f, u, v } of cells) {
      const gx = (u - minU) * MAP_SIZE
      const gy = (v - minV) * MAP_SIZE
      if (gx >= w0 || gy >= h0) continue
      const buf = this.maps.get(f.mapId)
      for (let y = 0; y < MAP_SIZE; y++) {
        for (let x = 0; x < MAP_SIZE; x++) {
          const col = colorOf(sample(buf, f.rot, x, y))
          if (!col) continue
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              const idx = (((gy + y) * scale + sy) * png.width + (gx + x) * scale + sx) * 4
              png.data[idx] = col[0]; png.data[idx + 1] = col[1]; png.data[idx + 2] = col[2]
            }
          }
        }
      }
    }
    return PNG.sync.write(png)
  }

  // Запасной вариант: карта с капчей в инвентаре (в руке)
  heldMap () {
    const inv = this.bot.inventory
    const slots = inv ? inv.slots : []
    const held = this.bot.heldItem
    for (const it of [held, ...slots]) {
      if (!it) continue
      const id = findMapId(it)
      if (id != null && this.maps.has(id)) return id
    }
    return null
  }

  // Что бот видит вокруг — для лога, если капчу найти не удалось
  diagnostics () {
    const me = this.bot.entity
    const near = {}
    for (const e of Object.values(this.bot.entities)) {
      if (!e || e === me || !me || e.position.distanceTo(me.position) > 16) continue
      near[e.name || e.type || '?'] = (near[e.name || e.type || '?'] || 0) + 1
    }
    return `карт получено: ${this.maps.size}, объекты рядом: ${JSON.stringify(near)}, найдено рамок/дисплеев с картами: ${this.listFrames().length}`
  }

  // Главный метод: null, если капчи пока нет; иначе картинка перед прицелом
  detect () {
    if (!this.bot.entity) return null
    const walls = this.readWalls()
    if (!walls || walls.length === 0) {
      const id = this.heldMap()
      if (id == null) return null
      const wall = { facing: 3, name: 'карта в руке', frames: [{ pos: { x: 0, y: 0, z: 0 }, mapId: id, rot: 0 }] }
      return { front: { name: wall.name, png: this.renderWall(wall) } }
    }
    const front = this.pickFront(walls)
    return { front: { name: front.name, png: this.renderWall(front) } }
  }
}

module.exports = { CaptchaReader, findMapId }
