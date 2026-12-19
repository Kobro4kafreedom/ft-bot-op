const { PNG } = require('pngjs')

const width = 320
const height = 180
const scale = 3
const range = 32
const focal = height / (2 * Math.tan(35 * Math.PI / 180))
const colors = [
  [/water|ice/, 0x448adc], [/lava|fire/, 0xff7623], [/grass|leaves|moss|vine/, 0x70aa47],
  [/sand|birch|end_stone/, 0xe7d59b], [/snow|quartz|white|iron/, 0xe7ebed],
  [/obsidian|black|ender_chest/, 0x342c47], [/diamond|prismarine/, 0x47c6bd],
  [/brick|nether|red/, 0xae5242], [/gold|yellow|torch/, 0xf3cb45],
  [/dirt|mud|soil/, 0x936444], [/oak|log|planks|chest|wood|spruce|door/, 0xb18552]
]

function material (block) {
  if (!block) return -1
  if (/^(?:.*_)?air$|glass|barrier|^light$/.test(block.name)) return 0
  if (block.boundingBox === 'empty' && !/water|lava/.test(block.name)) return 0
  return colors.find(([pattern]) => pattern.test(block.name))?.[1] ?? 0x99999d
}

// Traverse voxel boundaries in increasing distance from the camera.
function trace (sample, eye, dx, dy, dz) {
  let x = Math.floor(eye.x), y = Math.floor(eye.y), z = Math.floor(eye.z)
  const sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz)
  const ax = Math.abs(1 / dx), ay = Math.abs(1 / dy), az = Math.abs(1 / dz)
  let tx = dx ? (x + (dx > 0) - eye.x) / dx : Infinity
  let ty = dy ? (y + (dy > 0) - eye.y) / dy : Infinity
  let tz = dz ? (z + (dz > 0) - eye.z) / dz : Infinity
  let depth = 0, shade = 1
  while (depth < range) {
    if (tx < ty && tx < tz) {
      depth = tx; tx += ax; x += sx; shade = 0.74
    } else if (ty < tz) {
      depth = ty; ty += ay; y += sy; shade = sy < 0 ? 1 : 0.59
    } else {
      depth = tz; tz += az; z += sz; shade = 0.86
    }
    if (depth >= range) break
    const rgb = sample(x, y, z)
    if (rgb < 0) break
    if (rgb) {
      const variation = ((x * 13 ^ y * 31 ^ z * 7) & 7) / 100
      return [rgb, depth, shade - variation]
    }
  }
  return [0x93caff, range, 1]
}

function renderView (bot) {
  const { position, yaw, pitch } = bot.entity
  const eye = position.offset(0, bot.entity.eyeHeight ?? 1.62, 0)
  const cache = new Map()
  function sample (x, y, z) {
    // All coordinates in this view span fewer than 256 cells per axis.
    const key = x * 65536 + y * 256 + z
    if (!cache.has(key)) cache.set(key, material(bot.blockAt(eye.offset(x - eye.x, y - eye.y, z - eye.z), false)))
    return cache.get(key)
  }
  if (sample(Math.floor(eye.x), Math.floor(eye.y), Math.floor(eye.z)) < 0) return null
  const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch)
  const png = new PNG({ width: width * scale, height: height * scale })
  const depths = new Float32Array(width * height)
  function paint (x, y, rgb, depth, shade = 1) {
    const index = y * width + x
    if (depths[index] && depth > depths[index]) return
    depths[index] = depth
    const fog = depth / range * 0.65
    const channel = (shift, sky) => Math.round(((rgb >> shift) & 255) * shade * (1 - fog) + sky * fog)
    const rgba = channel(16, 147) * 16777216 + channel(8, 202) * 65536 + channel(0, 255) * 256 + 255
    for (let j = 0; j < scale; j++) {
      let offset = ((y * scale + j) * png.width + x * scale) * 4
      for (let i = 0; i < scale; i++, offset += 4) png.data.writeUInt32BE(rgba, offset)
    }
  }
  for (let y = 0; y < height; y++) {
    const v = (height / 2 - y - 0.5) / focal
    const horizontal = cp - v * sp
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5 - width / 2) / focal
      paint(x, y, ...trace(sample, eye, u * cy - horizontal * sy, sp + v * cp, -u * sy - horizontal * cy))
    }
  }
  // Project nearby players as silhouettes, occluded by the block depth buffer.
  for (const entity of Object.values(bot.entities || {})) {
    if (entity.type !== 'player' || entity.id === bot.entity.id || entity.isInvisible) continue
    const dx = entity.position.x - eye.x, dz = entity.position.z - eye.z
    const dy = entity.position.y + 0.9 - eye.y
    const forward = -dx * sy - dz * cy
    const depth = forward * cp + dy * sp
    if (depth < 0.4 || depth >= range) continue
    const unit = focal / depth
    const cx = width / 2 + unit * (dx * cy - dz * sy)
    const center = height / 2 - unit * (dy * cp - forward * sp)
    for (let y = Math.max(0, Math.floor(center - unit * 0.9)); y < Math.min(height, center + unit * 0.9); y++) {
      const h = (center - y) / unit
      const half = unit * (h > 0.4 ? 0.24 : h > -0.2 ? 0.36 : 0.23)
      for (let x = Math.max(0, Math.floor(cx - half)); x < Math.min(width, cx + half); x++) {
        paint(x, y, h > 0.4 ? 0xe1ac83 : h > -0.2 ? 0x19b5be : 0x464597, depth)
      }
    }
  }
  for (let i = -4; i <= 4; i++) {
    paint(width / 2 + i, height / 2, 0xffffff, 0)
    paint(width / 2, height / 2 + i, 0xffffff, 0)
  }
  return PNG.sync.write(png)
}

module.exports = { renderView }
