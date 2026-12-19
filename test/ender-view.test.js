const { test } = require('node:test')
const assert = require('node:assert/strict')
const { PNG } = require('pngjs')
const { isEnderChest, takeTraps } = require('../src/enderChest')
const { renderView } = require('../src/view')

const trap = (count, customName = '§6Трапка') => ({ name: 'netherite_scrap', count, customName })

function chest () {
  const slots = Array(63).fill(null)
  const window = { inventoryStart: 27, title: { translate: 'container.enderchest' }, slots }
  const bot = {
    _client: { state: 'play' },
    currentWindow: window,
    async clickWindow (slot, button, mode) {
      assert.deepEqual([button, mode], [0, 1])
      slots[slots.findIndex((item, index) => index >= 27 && !item)] = slots[slot]
      slots[slot] = null
    }
  }
  return { slots, window, bot }
}

test('recognizes localized ender chests only', () => {
  const { window } = chest()
  assert.ok(isEnderChest(window))
  assert.ok(isEnderChest({ ...window, title: '§5Эндер-сундук' }))
  assert.ok(!isEnderChest({ ...window, title: 'Аукцион' }))
  assert.ok(!isEnderChest({ ...window, inventoryStart: 9 }))
})

test('takes named scrap from chest only, including custom components', async () => {
  const { slots, window, bot } = chest()
  slots[0] = trap(4)
  slots[1] = trap(1, '')
  slots[2] = { ...trap(2), name: 'stone' }
  slots[3] = trap(3, 'Не трапка')
  slots[26] = { ...trap(6, ''), componentMap: new Map([['custom_name', { data: { text: '✦ Трапки' } }]]) }
  slots[27] = trap(1)
  assert.deepEqual(await takeTraps(bot, window, () => true), { count: 10 })
  assert.deepEqual(slots.slice(0, 4).map(i => i?.count), [undefined, 1, 2, 3])
  assert.equal(slots[27].count, 1)
})

test('stops after last free slot and on cancellation', async () => {
  const { slots, window, bot } = chest()
  slots.fill({ name: 'stone', count: 64 }, 28)
  slots[1] = trap(64)
  slots[2] = trap(5)
  assert.equal((await takeTraps(bot, window, () => false)).count, 0)
  const result = await takeTraps(bot, window, () => true)
  assert.equal(result.count, 64)
  assert.match(result.error, /заполнен/)
  assert.equal(slots[2].count, 5)
})

function point (x, y, z) {
  return { x, y, z, offset: (a, b, c) => point(x + a, y + b, z + c) }
}

test('view follows yaw, pitch and missing chunks', () => {
  const entity = { position: point(0.5, 0, 0.5), yaw: 0, pitch: 0 }
  const bot = { entity, blockAt: p => ({ name: p.z < -2 ? 'bricks' : p.y < 0 ? 'grass_block' : 'air' }) }
  function pixel () {
    const png = PNG.sync.read(renderView(bot))
    assert.deepEqual([png.width, png.height], [960, 540])
    const offset = (png.width * 270 + 400) * 4
    return [...png.data.subarray(offset, offset + 3)]
  }
  const wall = pixel()
  assert.ok(wall[0] > wall[2])
  entity.yaw = Math.PI
  const sky = pixel()
  assert.ok(sky[2] > sky[0])
  entity.pitch = -Math.PI / 2
  const ground = pixel()
  assert.ok(ground[1] > ground[2])
  bot.blockAt = () => null
  assert.equal(renderView(bot), null)
})
