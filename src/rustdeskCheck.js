const { execFile, spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const { PNG } = require('pngjs')

const STATUS = [
  ['ready', /^(?:password required|confirm rustdesk password|требуется пароль|необходим пароль|введите пароль|подтвердить пароль rustdesk)[.!]?$/iu],
  ['ready', /^(?:please wait for the remote side to accept(?: your)? (?:session|connection) request|подождите,? пока удал[её]нная сторона примет ваш запрос на сеанс|ожидайте подтверждения подключения удалённой стороной|ожидание подтверждения подключения)[.!…\s]*$/iu],
  // The approval dialog wraps across independently recognized OCR blocks.
  ['ready', /^(?:please wait for the remote side(?: to accept)?|(?:to )?accept your (?:session|connection) request|remote side (?:to )?accept your (?:session|connection) request|waiting for (?:the )?remote side to (?:accept|confirm)(?: your (?:session|connection) request)?|подождите,? пока удал[её]нная сторона|примет ваш запрос на сеанс|ожидание подтверждения удал[её]нной стороной)[.!…\s]*$/iu],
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

// RustDesk's session tab prefers the peer's saved alias over its numeric ID.
// Set the alias in the bot's local client config before opening the window.
function setRustDeskTabId (id, configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')) {
  if (!/^\d+$/.test(id)) throw new Error('Invalid RustDesk ID')
  const directory = path.join(configHome, 'rustdesk', 'peers')
  const file = path.join(directory, `${id}.toml`)
  let original = ''
  try {
    original = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const newline = original.includes('\r\n') ? '\r\n' : '\n'
  const lines = original.split(/\r?\n/)
  const section = lines.findIndex(line => /^[ \t]*\[options\][ \t]*(?:#.*)?$/.test(line))
  const alias = `alias = "${id}"`
  if (section === -1) {
    if (lines.at(-1) !== '') lines.push('')
    lines.push('[options]', alias, '')
  } else {
    let end = section + 1
    while (end < lines.length && !/^[ \t]*\[/.test(lines[end])) end++
    const index = lines.findIndex((line, i) => i > section && i < end && /^[ \t]*(?:alias|"alias"|'alias')[ \t]*=/.test(line))
    if (index === -1) lines.splice(section + 1, 0, alias)
    else lines[index] = alias
  }
  const contents = lines.join(newline)
  if (contents === original) return
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const temporary = `${file}.bot-${process.pid}.tmp`
  fs.writeFileSync(temporary, contents, { mode: 0o600 })
  fs.renameSync(temporary, file)
}

// Match the pre-authentication dialog and keep the original frame from the
// verified RustDesk window. OCR coordinates are only used to join text lines.
function statusScreenshot (png, tsv) {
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
  const rows = [...lines.values()].sort((a, b) => a[0].top - b[0].top || a[0].left - b[0].left)
  const candidates = []
  for (let i = 0; i < rows.length; i++) {
    const words = rows[i]
    candidates.push(words)
    let combined = words
    for (let j = i + 1; j < Math.min(rows.length, i + 4); j++) {
      const next = rows[j]
      const previous = rows[j - 1]
      const gap = next[0].top - previous[0].top
      const height = Math.max(previous[0].height, next[0].height)
      const previousRight = Math.max(...previous.map(word => word.left + word.width))
      const nextRight = Math.max(...next.map(word => word.left + word.width))
      if (gap < height / 2 || gap > Math.max(50, height * 3)) break
      if (next[0].left > previousRight + height || previous[0].left > nextRight + height) break
      combined = [...combined, ...next]
      candidates.push(combined)
    }
  }
  for (const [status, pattern] of STATUS) {
    for (const candidate of candidates) {
      const text = candidate.map(word => word.text).join(' ')
      if (pattern.test(text)) return { status, png }
    }
  }
  return null
}

async function recognizeStatus (host, languages, screenshot, attempt) {
  // The dialog is centered. Use just that area for most OCR passes and
  // periodically scan the whole window with the configured languages.
  const fullScan = attempt % 3 === 2
  let input = screenshot
  if (!fullScan) {
    const source = PNG.sync.read(screenshot)
    const left = Math.floor(source.width * 0.12)
    const top = Math.floor(source.height * 0.22)
    const crop = new PNG({ width: source.width - left * 2, height: source.height - top * 2 })
    PNG.bitblt(source, crop, left, top, crop.width, crop.height, 0, 0)
    input = PNG.sync.write(crop, { deflateLevel: 1, filterType: 0 })
  }
  const language = attempt % 3 === 0 ? languages.split('+')[0] : languages
  const mode = attempt % 3 === 1 ? '6' : '11'
  const tsv = await run(host.ocr, ['stdin', 'stdout', '-l', language, '--psm', mode, 'tsv'], input)
  return statusScreenshot(screenshot, tsv.toString())
}

function run (program, args, input, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, OMP_THREAD_LIMIT: '1' }
    const child = execFile(program, args, { encoding: 'buffer', timeout, env, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

function findExecutable (command, env = process.env) {
  const candidates = /[\\/]/.test(command)
    ? [command]
    : String(env.PATH || '').split(path.delimiter).filter(Boolean).map(dir => path.join(dir, command))
  for (const candidate of candidates) {
    try {
      if (!fs.statSync(candidate).isFile()) continue
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch (_) {}
  }
  return null
}

function inspectRustDeskHost (cfg, env = process.env, platform = process.platform) {
  const configured = String(cfg.rustDeskExecutable || '').trim()
  const executable = configured
    ? findExecutable(configured, env)
    : findExecutable('rustdesk', env) || findExecutable('/usr/bin/rustdesk', env) || findExecutable('/opt/rustdesk/rustdesk', env)
  const problems = []
  if (platform !== 'linux') problems.push(`ОС хоста: ${platform}. Проверка рассчитана на Linux/X11.`)
  else if (!env.DISPLAY) problems.push('На хосте не задан DISPLAY. Нужен доступ к графическому сеансу X11.')
  if (!executable) problems.push(configured ? 'Клиент по пути RUSTDESK_EXECUTABLE не найден.' : 'RustDesk не найден на хосте. Установи клиент или укажи RUSTDESK_EXECUTABLE.')
  const xdotool = findExecutable('xdotool', env)
  const capture = findExecutable('import', env)
  const ocr = findExecutable('tesseract', env)
  const missing = [['xdotool', xdotool], ['ImageMagick (import)', capture], ['Tesseract', ocr]].filter(([, binary]) => !binary).map(([name]) => name)
  if (platform === 'linux' && missing.length) problems.push(`Отсутствуют утилиты: ${missing.join(', ')}.`)
  return { executable, xdotool, capture, ocr, problems }
}

async function desktopProblem (host, languages) {
  try {
    await run(host.xdotool, ['getdisplaygeometry'])
  } catch (_) {
    return 'Графический сеанс X11 недоступен процессу бота. Проверь DISPLAY и права на этот сеанс.'
  }
  try {
    const available = (await run(host.ocr, ['--list-langs'])).toString().split(/\s+/)
    const missing = languages.split('+').filter(lang => !available.includes(lang))
    if (missing.length) return `Не установлены языки Tesseract: ${missing.join(', ')}.`
  } catch (_) {
    return 'Tesseract найден, но не запускается.'
  }
  return null
}

function createRustDeskCheck (cfg) {
  let busy = false
  let lastCheckAt = 0
  let desktopReady = false
  const windowClass = cfg.rustDeskWindowClass || 'rustdesk'
  const languages = cfg.rustDeskOcrLanguages || 'eng+rus'

  async function windows (xdotool) {
    try {
      const found = await run(xdotool, ['search', '--onlyvisible', '--class', windowClass])
      return found.toString().trim().split(/\s+/).filter(value => /^\d+$/.test(value))
    } catch (error) {
      if (error.code === 1) return []
      throw error
    }
  }

  async function check (value) {
    const id = parseId(value)
    if (!id) return { error: 'Укажи один числовой ID RustDesk.' }
    const host = inspectRustDeskHost(cfg)
    if (host.problems.length) return { error: `Проверка недоступна на хосте.\n${host.problems.join('\n')}` }
    if (busy) return { error: 'Предыдущая проверка ещё выполняется.' }
    if (Date.now() - lastCheckAt < 15_000) return { error: 'Подожди 15 секунд перед следующей проверкой.' }
    busy = true
    lastCheckAt = Date.now()
    let child
    let selected
    let launchError
    let resultStatus
    let attempt = 0
    const started = Date.now()
    try {
      if (!desktopReady) {
        const problem = await desktopProblem(host, languages)
        if (problem) return { error: problem }
        desktopReady = true
      }
      const before = new Set(await windows(host.xdotool))
      setRustDeskTabId(id)
      // Only ask for approval. RustDesk must ignore any remembered password.
      child = spawn(host.executable, ['--connect', id, '--request-approval'], { stdio: 'ignore' })
      child.once('error', error => { launchError = error })
      const deadline = Date.now() + 25_000
      while (Date.now() < deadline) {
        if (launchError) throw launchError
        for (const windowId of await windows(host.xdotool)) {
          if (before.has(windowId)) continue
          if (selected !== windowId) {
            // Follow the same verified window even if RustDesk changes its title.
            if (selected) continue
            const title = await run(host.xdotool, ['getwindowname', windowId]).catch(() => null)
            const titleIds = title?.toString().match(/\d(?:[\d \t\u00a0\u202f]*\d)?/g) || []
            if (!titleIds.some(value => parseId(value) === id)) continue
            selected = windowId
            console.log(`[rustdesk] окно открыто за ${Date.now() - started} мс`)
          }
          const screenshot = await run(host.capture, ['-window', windowId, '-depth', '8', '-define', 'png:compression-level=1', 'png:-']).catch(() => null)
          if (!screenshot) continue
          const result = await recognizeStatus(host, languages, screenshot, attempt++)
          if (result) {
            resultStatus = result.status
            console.log(`[rustdesk] состояние ${resultStatus} распознано за ${Date.now() - started} мс`)
            return { id, ...result }
          }
        }
        await sleep(100)
      }
      return { error: selected ? 'Окно RustDesk найдено, но состояние подключения не распознано за 25 секунд.' : 'Не удалось найти новое окно RustDesk для этого ID за 25 секунд.' }
    } catch (error) {
      desktopReady = false
      console.error('[rustdesk] ошибка проверки:', error.code || error.name)
      return { error: 'Не удалось проверить подключение. Проверь клиент RustDesk, X11, xdotool, ImageMagick и Tesseract на хосте.' }
    } finally {
      if (child && child.exitCode === null && !child.killed) child.kill()
      if (selected) await run(host.xdotool, ['windowclose', selected], undefined, 750).catch(() => {})
      if (resultStatus) console.log(`[rustdesk] завершение проверки за ${Date.now() - started} мс`)
      busy = false
    }
  }

  const status = async () => {
    const host = inspectRustDeskHost(cfg)
    const problems = host.problems
    if (!problems.length) {
      const problem = await desktopProblem(host, languages)
      if (problem) problems.push(problem)
    }
    return problems.length ? `⚠️ RustDesk: проверка недоступна.\n${problems.join('\n')}` : '✅ Клиент RustDesk и графический сеанс доступны. Можно проверить ID.'
  }
  return { check, status }
}

module.exports = { createRustDeskCheck, inspectRustDeskHost, parseId, statusScreenshot, setRustDeskTabId }
