const { execFile, spawn } = require('node:child_process')
const { setTimeout: sleep } = require('node:timers/promises')
const { PNG } = require('pngjs')

const STATUS = [
  ['ready', /^(?:password required|требуется пароль|необходим пароль|введите пароль)[.!]?$/iu],
  ['ready', /^(?:please wait for the remote side to accept(?: your)? (?:session|connection) request|подождите,? пока удал[её]нная сторона примет ваш запрос на сеанс|ожидайте подтверждения подключения удалённой стороной|ожидание подтверждения подключения)[.!…\s]*$/iu],
  ['unavailable', /^(?:id does not exist|id не существует|invalid id|неверный id|недействительный id)[.!]?$/iu],
  ['unavailable', /^(?:the target device is offline or does not exist|remote (?:desktop|device) is offline|удал[её]нное устройство не в сети|устройство не в сети или не существует)[.!]?$/iu],
  ['unavailable', /^failed to connect:\s*(?:the target device is offline or does not exist|id does not exist)[.!:\s]*(?:please try later[.!]?)?$/iu],
  ['error', /^(?:failed to connect(?: to (?:rendezvous|relay) server)?|connection failed|connection error|не удалось подключиться|ошибка подключения|невозможно подключиться к (?:промежуточному серверу|ретранслятору))[.!:]?$/iu]
]

function parseId (value) {
  const text = String(value || '').trim()
  if (/^\d+$/.test(text)) return text
  if (/^\d{1,3}(?:[ \t\u00a0\u202f]+\d{3})+$/.test(text) || /^\d{3}[ \t\u00a0\u202f]+\d{3}[ \t\u00a0\u202f]+\d{4}$/.test(text)) return text.replace(/\s/g, '')
  return null
}

// Tesseract returns coordinates of each recognized word. Only a recognized
// connection-status phrase is exported, as a crop of the actual window image.
function statusCrop (png, tsv) {
  const lines = new Map()
  for (const row of String(tsv).split(/\r?\n/).slice(1)) {
    const cells = row.split('\t')
    if (cells[0] !== '5' || Number(cells[10]) < 45 || !cells[11]?.trim()) continue
    const [left, top, width, height] = cells.slice(6, 10).map(Number)
    if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue
    const key = cells.slice(1, 5).join(':')
    if (!lines.has(key)) lines.set(key, [])
    lines.get(key).push({ text: cells[11].trim(), left, top, width, height })
  }
  const rows = [...lines.entries()]
  const candidates = []
  for (let i = 0; i < rows.length; i++) {
    const [key, words] = rows[i]
    candidates.push(words)
    let combined = words
    for (let j = i + 1; j < Math.min(rows.length, i + 3); j++) {
      const next = rows[j]
      if (key.split(':').slice(0, 3).join(':') !== next[0].split(':').slice(0, 3).join(':')) break
      combined = [...combined, ...next[1]]
      candidates.push(combined)
    }
  }
  for (const [status, pattern] of STATUS) {
    for (const candidate of candidates) {
      const text = candidate.map(word => word.text).join(' ')
      if (!pattern.test(text)) continue
      const source = PNG.sync.read(png)
      const left = Math.max(0, Math.min(...candidate.map(word => word.left)))
      const top = Math.max(0, Math.min(...candidate.map(word => word.top)))
      const right = Math.min(source.width, Math.max(...candidate.map(word => word.left + word.width)))
      const bottom = Math.min(source.height, Math.max(...candidate.map(word => word.top + word.height)))
      if (right <= left || bottom <= top) continue
      const crop = new PNG({ width: right - left, height: bottom - top })
      PNG.bitblt(source, crop, left, top, crop.width, crop.height, 0, 0)
      return { status, png: PNG.sync.write(crop) }
    }
  }
  return null
}

function run (program, args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(program, args, { encoding: 'buffer', timeout: 5000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

function createRustDeskCheck (cfg) {
  let busy = false
  let lastCheckAt = 0
  const executable = cfg.rustDeskExecutable
  const windowClass = cfg.rustDeskWindowClass || 'rustdesk'
  const languages = cfg.rustDeskOcrLanguages || 'eng+rus'

  async function windows () {
    try {
      const found = await run('xdotool', ['search', '--onlyvisible', '--class', windowClass])
      return found.toString().trim().split(/\s+/).filter(value => /^\d+$/.test(value))
    } catch (error) {
      if (error.code === 1) return []
      throw error
    }
  }

  async function check (value) {
    const id = parseId(value)
    if (!id) return { error: 'Укажи один числовой ID RustDesk.' }
    if (!executable) return { error: 'Проверка RustDesk не настроена на хосте (RUSTDESK_EXECUTABLE).' }
    if (process.platform !== 'linux' || !process.env.DISPLAY) return { error: 'Для проверки нужен графический Linux/X11-сеанс на хосте.' }
    if (busy) return { error: 'Предыдущая проверка ещё выполняется.' }
    if (Date.now() - lastCheckAt < 15_000) return { error: 'Подожди 15 секунд перед следующей проверкой.' }
    busy = true
    lastCheckAt = Date.now()
    let child
    let selected
    let launchError
    try {
      await run('xdotool', ['getdisplaygeometry'])
      const before = new Set(await windows())
      // Only ask for approval. RustDesk must ignore any remembered password.
      child = spawn(executable, ['--connect', id, '--request-approval'], { stdio: 'ignore' })
      child.once('error', error => { launchError = error })
      const deadline = Date.now() + 25_000
      while (Date.now() < deadline) {
        if (launchError) throw launchError
        for (const windowId of await windows()) {
          if (before.has(windowId)) continue
          const title = await run('xdotool', ['getwindowname', windowId]).catch(() => null)
          const titleIds = title?.toString().match(/\d(?:[\d \t\u00a0\u202f]*\d)?/g) || []
          if (!titleIds.some(value => parseId(value) === id)) continue
          selected = windowId
          const screenshot = await run('import', ['-window', windowId, 'png:-']).catch(() => null)
          if (!screenshot) continue
          const tsv = await run('tesseract', ['stdin', 'stdout', '-l', languages, 'tsv'], screenshot)
          const result = statusCrop(screenshot, tsv.toString())
          if (result) return { id, ...result }
        }
        await sleep(600)
      }
      return { error: 'Не удалось распознать окно подключения RustDesk за 25 секунд.' }
    } catch (error) {
      console.error('[rustdesk] ошибка проверки:', error.code || error.name)
      return { error: 'Не удалось проверить подключение. Проверь клиент RustDesk, X11, xdotool, ImageMagick и Tesseract на хосте.' }
    } finally {
      if (selected) await run('xdotool', ['windowclose', selected]).catch(() => {})
      if (child && child.exitCode === null && !child.killed) child.kill()
      busy = false
    }
  }

  return { check }
}

module.exports = { createRustDeskCheck, parseId, statusCrop }
