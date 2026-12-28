const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { createHmac, timingSafeEqual } = require('node:crypto')
const { SITES } = require('./webLogin')

const VALID_AGE_SECONDS = 15 * 60
const VIEW = fs.readFileSync(path.join(__dirname, 'webLoginView.html'))

function verifyTelegram (initData, botToken, isOwner, now = Date.now()) {
  if (!initData || !botToken) return false
  const params = new URLSearchParams(initData)
  if (new Set(params.keys()).size !== [...params.keys()].length) return false
  const hash = params.get('hash') || ''
  if (!/^[\da-f]{64}$/i.test(hash)) return false
  params.delete('hash')
  const check = [...params.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => `${key}=${value}`).join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest()
  const expected = createHmac('sha256', secret).update(check).digest()
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return false
  const date = Number(params.get('auth_date'))
  const age = Math.floor(now / 1000) - date
  if (!Number.isInteger(date) || age < -30 || age > VALID_AGE_SECONDS) return false
  try {
    const id = JSON.parse(params.get('user')).id
    return Number.isSafeInteger(id) && id > 0 && isOwner(id)
  } catch (_) { return false }
}

function loginBaseUrl (value) {
  if (!value) return null
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    return url.origin
  } catch (_) { return null }
}

async function readJson (request) {
  const chunks = []
  let length = 0
  for await (const chunk of request) {
    length += chunk.length
    if (length > 8192) throw new Error('Слишком большой запрос.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}

const clamp = (value, min, max, fallback) => Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback
const KEYS = new Set(['Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'])
const PUBLIC_ERRORS = new Set([
  'Слишком большой запрос.', 'Неизвестный сайт.', 'Некорректная координата.', 'Неизвестное действие.',
  'Окно входа закрыто. Открой его снова.', 'Открылся другой сайт. Вернись к входу через FunID.',
  'Сначала войди в аккаунт и дождись открытия панели.'
])

function createWebLoginPortal (cfg, webLogin, isOwner, notify) {
  const baseUrl = loginBaseUrl(cfg.webLoginBaseUrl)
  let server
  let timer
  const expired = new Set()

  function json (res, code, payload) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(payload))
  }

  async function handle (req, res) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const url = new URL(req.url, 'http://localhost')
    if (req.method === 'GET' && url.pathname === '/') return json(res, 200, { ok: true })
    if (req.method === 'GET' && url.pathname === '/web-login') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline' https://telegram.org; style-src 'unsafe-inline'; img-src blob:; connect-src 'self'; base-uri 'none'; form-action 'none'" })
      return res.end(VIEW)
    }
    if (req.method !== 'POST' || url.pathname !== '/web-login/api') return json(res, 404, { error: 'Не найдено.' })
    const initData = String(req.headers.authorization || '').replace(/^tma /, '')
    if (!verifyTelegram(initData, cfg.tgToken, isOwner)) return json(res, 403, { error: 'Открой окно заново из личного диалога с ботом.' })
    try {
      const body = await readJson(req)
      if (!Object.hasOwn(SITES, body.site)) throw new Error('Неизвестный сайт.')
      if (body.action === 'open') {
        await webLogin.viewerOpen(body.site, clamp(body.width, 360, 1100, 900), clamp(body.height, 480, 1000, 760))
        return json(res, 200, { ok: true })
      }
      const page = webLogin.viewerPage(body.site)
      if (body.action === 'frame') {
        const origin = new URL(page.url()).origin
        const image = await page.screenshot({ type: 'jpeg', quality: 80, timeout: 5000 })
        if (new URL(webLogin.viewerPage(body.site).url()).origin !== origin) throw new Error('Переход между страницами.')
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'X-Login-Origin': origin })
        return res.end(image)
      }
      if (body.action === 'save') {
        const message = await webLogin.viewerSave(body.site)
        expired.delete(SITES[body.site].label)
        notify(`✅ ${message}`).catch(() => {})
        return json(res, 200, { message })
      }
      if (body.action === 'click') {
        const size = page.viewportSize()
        if (!size || !Number.isFinite(body.x) || !Number.isFinite(body.y)) throw new Error('Некорректная координата.')
        await page.mouse.click(clamp(body.x, 0, size.width - 1, 0), clamp(body.y, 0, size.height - 1, 0))
      } else if (body.action === 'text' && typeof body.text === 'string' && body.text.length <= 1024) {
        await page.keyboard.insertText(body.text)
      } else if (body.action === 'key' && KEYS.has(body.key)) {
        await page.keyboard.press(body.key)
      } else if (body.action === 'scroll') {
        await page.mouse.wheel(0, clamp(body.delta, -800, 800, 0))
      } else throw new Error('Неизвестное действие.')
      return json(res, 200, { ok: true })
    } catch (error) {
      // Browser exceptions may contain URL parameters or typed data. Keep them out of Telegram and logs.
      const message = PUBLIC_ERRORS.has(error.message) ? error.message : 'Не удалось выполнить действие браузера. Попробуй снова.'
      return json(res, 400, { error: message })
    }
  }

  async function refresh () {
    for (const result of await webLogin.refresh()) {
      const site = result.split(':', 1)[0]
      if (/требует повторного входа/.test(result)) {
        if (!expired.has(site)) {
          expired.add(site)
          await notify(`⚠️ ${result} Используй /${site.toLowerCase()} для повторной авторизации.`).catch(() => {})
        }
      } else if (/вход подтверждён/.test(result)) expired.delete(site)
    }
  }

  if (baseUrl) {
    server = http.createServer((req, res) => handle(req, res).catch(() => {
      if (!res.headersSent) json(res, 500, { error: 'Временная ошибка входа.' })
      else res.end()
    }))
    server.listen(cfg.webLoginPort ?? 3000, '0.0.0.0')
    server.on('error', error => console.error('[web-login] HTTP:', error.code))
    timer = setInterval(() => refresh().catch(() => {}), 5 * 60_000)
    timer.unref()
    refresh().catch(() => {})
  }
  return {
    url: name => baseUrl ? `${baseUrl}/web-login?site=${encodeURIComponent(name)}` : null,
    address: () => server?.address(),
    close () { if (timer) clearInterval(timer); server?.close() }
  }
}

module.exports = { createWebLoginPortal, verifyTelegram, loginBaseUrl }
