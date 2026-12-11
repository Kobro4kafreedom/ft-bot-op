const path = require('node:path')

const FUNID_ORIGIN = 'https://id.funtime.su'
const SITES = {
  dash: { origin: 'https://dash.funtime.su', label: 'Dash', login: 'FUN ID | Перейти' },
  tink: { origin: 'https://tink.work', label: 'Tink', login: 'Войти через FunTime' }
}

const originOf = url => URL.canParse(url) ? new URL(url).origin : null
const isFunIdLogin = url => {
  const page = new URL(url)
  return page.origin === FUNID_ORIGIN && /^\/login\/?$/.test(page.pathname)
}

async function prefillFunId (page, { username, password }) {
  if (!isFunIdLogin(page.url())) return false
  return page.evaluate(({ origin, username, password }) => {
    // Проверяем адрес ещё раз в самом документе на случай перенаправления.
    if (location.origin !== origin || !/^\/login\/?$/.test(location.pathname)) return false
    const login = document.querySelector('input[placeholder="Введите логин"]')
    const pass = document.querySelector('input[type="password"][placeholder="Введите пароль"]')
    if (!login?.getClientRects().length || !pass?.getClientRects().length || login.disabled || pass.disabled) return false
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    for (const [input, value] of [[login, username], [pass, password]]) {
      setValue.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }
    return true
  }, { origin: FUNID_ORIGIN, username, password })
}

async function openBrowser (cfg) {
  const { chromium } = require('playwright-core')
  if (cfg.cdpUrl) {
    const url = new URL(cfg.cdpUrl)
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (!['https:', 'wss:'].includes(url.protocol) && !(loopback && ['http:', 'ws:'].includes(url.protocol))) {
      throw new Error('Для удалённого браузера нужен защищённый CDP-адрес.')
    }
    const browser = await chromium.connectOverCDP(url.href, {
      timeout: 12000,
      headers: cfg.cdpAuth ? { Authorization: cfg.cdpAuth } : undefined
    })
    const [context] = browser.contexts()
    if (!context) throw new Error('В удалённом браузере нет доступного профиля.')
    return { context, close: async () => {} }
  }
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw new Error('В этом окружении нет рабочего стола для Chrome.')
  }
  const context = await chromium.launchPersistentContext(path.join(__dirname, '..', '.web-profile'), {
    headless: false,
    chromiumSandbox: true,
    ...(cfg.chromePath ? { executablePath: cfg.chromePath } : { channel: 'chrome' }),
    args: ['--no-first-run']
  })
  return { context, close: () => context.close() }
}

function createWebLogin (cfg) {
  const sessions = new Map()
  const jobs = new Map()
  let browserTask

  function getBrowser () {
    if (!browserTask) {
      browserTask = openBrowser(cfg).then(browser => {
        browser.context.once('close', () => { browserTask = null })
        return browser
      }).catch(error => {
        browserTask = null
        throw error
      })
    }
    return browserTask
  }

  async function openSite (name) {
    const site = SITES[name]
    if (!site) throw new Error('Неизвестный сайт.')
    const { context } = await getBrowser()
    let session = sessions.get(name)
    if (!session || session.page.isClosed()) {
      const page = await context.newPage()
      session = { page, signedIn: false, visitedFunId: false }
      sessions.set(name, session)
      page.on('framenavigated', frame => {
        if (frame === page.mainFrame() && originOf(frame.url()) === FUNID_ORIGIN) session.visitedFunId = true
      })
      if (name === 'tink') page.on('response', response => {
        const url = new URL(response.url())
        if (url.origin === site.origin && url.pathname === '/auth/me') {
          if (response.status() === 401 || response.status() === 403) session.signedIn = false
          if (response.ok() && response.headers()['content-type']?.includes('application/json')) session.signedIn = true
        }
      })
    }
    const { page } = session
    await page.bringToFront()
    if (page.url() === 'about:blank') await page.goto(site.origin, { waitUntil: 'domcontentloaded', timeout: 18000 })

    let openedLogin = false
    if (originOf(page.url()) === site.origin && !session.signedIn) {
      const button = page.getByText(site.login, { exact: true })
      if (await button.waitFor({ state: 'visible', timeout: 6500 }).then(() => true, () => false)) {
        await button.click({ timeout: 8000 })
        openedLogin = true
      }
    }
    if (openedLogin || originOf(page.url()) === FUNID_ORIGIN) {
      const password = page.getByPlaceholder('Введите пароль', { exact: true })
      await password.waitFor({ state: 'visible', timeout: 6500 }).catch(() => {})
      if (await prefillFunId(page, cfg)) {
        return `${site.label}: логин и пароль подставлены в FunID. В открытом браузере нажми «Войти» и пройди проверку, если она появится.`
      }
    }
    return `${site.label}: ${await describe(site, session)}`
  }

  async function describe (site, session) {
    if (!session || session.page.isClosed()) return 'вкладка ещё не открыта.'
    const { page } = session
    const origin = originOf(page.url())
    if (origin === FUNID_ORIGIN) return 'ожидается подтверждение в браузере FunID.'
    if (origin !== site.origin) return 'сайт ещё не вернулся на ожидаемый адрес.'
    if (session.signedIn) return 'вход подтверждён.'
    if (await page.getByText(site.login, { exact: true }).isVisible()) return 'сайт ждёт входа через FunID.'
    if (session.visitedFunId) return 'сайт открыт после FunID. Доступ к панели можно проверить в браузере.'
    return 'сайт открыт. Состояние входа пока неизвестно.'
  }

  return {
    start (name) {
      if (!jobs.has(name)) jobs.set(name, openSite(name).finally(() => jobs.delete(name)))
      return jobs.get(name)
    },
    status (name) {
      const sites = name ? [[name, SITES[name]]] : Object.entries(SITES)
      return Promise.all(sites.map(async ([key, site]) => `${site.label}: ${await describe(site, sessions.get(key))}`))
    },
    async close () {
      const browser = await browserTask?.catch(() => null)
      if (browser) await browser.close()
    }
  }
}

module.exports = { createWebLogin, prefillFunId }
