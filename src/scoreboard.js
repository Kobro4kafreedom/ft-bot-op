const { unwrapNbt } = require('./text')
const { surface, fill, styled, drawLine } = require('./gameImage')

// В 1.21.4 пакеты строк больше не содержат action. Читаем их напрямую,
// включая отдельный reset_score и имя строки, заданное сервером.
class Sidebar {
  constructor (bot, onChange) {
    this.bot = bot
    this.reset()
    const on = (event, update) => bot._client.on(event, packet => {
      update(packet)
      onChange()
    })
    on('scoreboard_objective', p => {
      if (p.action === 1) {
        this.boards.delete(p.name)
        for (const [slot, name] of this.positions) {
          if (name === p.name) this.positions.delete(slot)
        }
      } else if (p.action === 0 || p.action === 2) {
        const board = this.boards.get(p.name) || { scores: new Map() }
        board.title = p.displayText
        board.numberFormat = p.number_format
        board.styling = p.styling
        this.boards.set(p.name, board)
      }
    })
    on('scoreboard_display_objective', p => this.positions.set(p.position, p.name))
    on('scoreboard_score', p => {
      if (p.action === 1) return this.remove(p.itemName, p.scoreName)
      this.boards.get(p.scoreName)?.scores.set(p.itemName, p)
    })
    on('reset_score', p => this.remove(p.entity_name, p.objective_name))
    for (const event of ['teamCreated', 'teamUpdated', 'teamRemoved', 'teamMemberAdded', 'teamMemberRemoved']) {
      bot.on(event, onChange)
    }
  }

  reset () {
    this.boards = new Map()
    this.positions = new Map()
  }

  remove (entry, objective) {
    if (objective) this.boards.get(objective)?.scores.delete(entry)
    else for (const board of this.boards.values()) board.scores.delete(entry)
  }

  current () {
    const team = this.bot.teamMap?.[this.bot.username]
    const teamColors = ['black', 'dark_blue', 'dark_green', 'dark_aqua', 'dark_red', 'dark_purple', 'gold', 'gray', 'dark_gray', 'blue', 'green', 'aqua', 'red', 'light_purple', 'yellow', 'white']
    const color = teamColors.indexOf(team?.color)
    const name = (color >= 0 && this.positions.get(3 + color)) || this.positions.get(1)
    return this.boards.get(name)
  }

  snapshot () {
    const board = this.current()
    if (!board) return null
    const rows = [...board.scores.values()]
      .filter(p => !p.itemName.startsWith('#'))
      .sort((a, b) => b.value - a.value || a.itemName.localeCompare(b.itemName, 'en'))
      .slice(0, 15)
      .map(p => {
        const team = this.bot.teamMap?.[p.itemName]
        const name = p.display_name ?? (team ? team.displayName(p.itemName).json : p.itemName)
        const format = p.number_format ?? board.numberFormat
        const style = p.number_format != null ? p.styling : board.styling
        let score = null
        if (format === 1) score = { ...unwrapNbt(style), text: String(p.value) }
        else if (format === 2) score = style
        else if (format !== 0) score = { text: String(p.value), color: 'red' }
        return { name, score }
      })
    return { title: board.title, rows }
  }
}

function renderScoreboard ({ title, rows }) {
  const heading = styled(title)
  const display = rows.map(({ name, score }) => ({ name: styled(name), score: styled(score) }))
  const scoreWidths = display.map(row => drawLine(null, row.score))
  const width = Math.max(40, drawLine(null, heading), ...display.map((row, i) =>
    drawLine(null, row.name) + (scoreWidths[i] ? 8 + scoreWidths[i] : 0)
  ))
  const lineHeight = 9
  const pad = 3
  const box = width + pad * 2
  const { canvas, ctx } = surface(box, (display.length + 1) * lineHeight + pad * 2, 3)
  fill(ctx, '#343942', 0, 0, box, (display.length + 1) * lineHeight + pad * 2)
  fill(ctx, '#00000060', 1, pad, box - 2, lineHeight)
  fill(ctx, '#00000040', 1, pad + lineHeight, box - 2, display.length * lineHeight)
  drawLine(ctx, heading, Math.floor((box - drawLine(null, heading)) / 2), pad)
  display.forEach((row, i) => {
    const y = pad + (i + 1) * lineHeight
    drawLine(ctx, row.name, pad, y)
    drawLine(ctx, row.score, box - pad - scoreWidths[i], y)
  })
  return canvas.toBuffer('image/png')
}

module.exports = { Sidebar, renderScoreboard }
