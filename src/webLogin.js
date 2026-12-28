const path = require('node:path')
const { DEFAULT_STATE_PATH, hasAuthState, saveAuthState } = require('./webAuthState')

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
  const statePath = cfg.webAuthStatePath || DEFAULT_STATE_PATH
  if (cfg.webLoginBaseUrl || hasAuthState(statePath)) {
    const browser = await chromium.launch({
      headless: true,
      chromiumSandbox: process.platform !== 'linux' || process.getuid() !== 0,
      ...(cfg.chromePath ? { executablePath: cfg.chromePath } : { channel: 'chrome' })
    })
    try {
      const imported = hasAuthState(statePath)
      const context = await browser.newContext({ ...(imported ? { storageState: statePath } : {}), viewport: { width: 900, height: 760 } })
      return { context, imported, statePath, close: () => browser.close() }
    } catch (error) {
      await browser.close()
      throw error
    }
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

  async function openSite (name, checkOnly = false, interactive = false) {
    const site = SITES[name]
    if (!site) throw new Error('Неизвестный сайт.')
    const { context, imported, statePath } = await getBrowser()
    let session = sessions.get(name)
    if (!session || session.page.isClosed()) {
      const page = await context.newPage()
      session = { page, imported, signedIn: false, visitedFunId: false }
      sessions.set(name, session)
      page.on('framenavigated', frame => {
        if (frame === page.mainFrame() && originOf(frame.url()) === FUNID_ORIGIN) session.visitedFunId = true
      })
      page.on('response', response => {
        const request = response.request()
        try {
          if (request.isNavigationRequest() && request.frame() === page.mainFrame()) session.pageStatus = response.status()
        } catch (_) {}
      })
      if (name === 'tink') page.on('response', async response => {
        const url = new URL(response.url())
        if (url.origin === site.origin && url.pathname === '/auth/me') {
          if (response.status() === 401 || response.status() === 403) {
            session.signedIn = false
            session.authRejected = true
          }
          if (response.ok() && response.headers()['content-type']?.includes('application/json')) {
            const body = await response.json().catch(() => null)
            session.signedIn = Boolean(body?.user)
            session.authRejected = !session.signedIn
          }
        }
      })
    }
    const { page } = session
    if (interactive) session.viewerUntil = Date.now() + 15 * 60_000
    await page.bringToFront()
    if (page.url() === 'about:blank' || checkOnly || (interactive && ![site.origin, FUNID_ORIGIN].includes(originOf(page.url())))) {
      session.signedIn = false
      session.authRejected = false
      const response = await page.goto(site.origin, { waitUntil: 'domcontentloaded', timeout: 18000 })
      session.pageStatus = response?.status()
    }

    if ((imported && !interactive) || checkOnly) {
      // Allow the site's own identity request and rendered login controls to settle.
      await page.waitForLoadState('networkidle', { timeout: 3500 }).catch(() => {})
      if (statePath && (session.signedIn || (session.ownerConfirmed && await panelVisible(site, session)))) await saveAuthState(context, statePath)
      return `${site.label}: ${await describe(site, session)}`
    }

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
      if (cfg.username && cfg.password && await prefillFunId(page, cfg)) {
        return `${site.label}: логин и пароль подставлены в FunID. В открытом браузере нажми «Войти» и пройди проверку, если она появится.`
      }
    }
    return `${site.label}: ${await describe(site, session)}`
  }

  async function panelVisible (site, session) {
    return session && !session.page.isClosed() && originOf(session.page.url()) === site.origin &&
      !(session.pageStatus >= 400) && !session.authRejected && !await session.page.getByText(site.login, { exact: true }).isVisible()
  }

  async function describe (site, session) {
    if (!session || session.page.isClosed()) return 'вкладка ещё не открыта.'
    const { page } = session
    const origin = originOf(page.url())
    if (origin === FUNID_ORIGIN) return session.imported ? 'сессия требует повторного входа через FunID.' : 'ожидается подтверждение в браузере FunID.'
    if (origin !== site.origin) return 'сайт ещё не вернулся на ожидаемый адрес.'
    if (session.pageStatus >= 400) return `сайт ответил HTTP ${session.pageStatus}.`
    if (session.signedIn) return 'вход подтверждён.'
    if (session.authRejected || await page.getByText(site.login, { exact: true }).isVisible()) return session.imported ? 'сессия требует повторного входа через FunID.' : 'сайт ждёт входа через FunID.'
    if (session.visitedFunId || hasAuthState(cfg.webAuthStatePath || DEFAULT_STATE_PATH)) return 'страница открыта. Подтверждение авторизации через API пока не получено.'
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
    async check () {
      if (!hasAuthState(cfg.webAuthStatePath || DEFAULT_STATE_PATH) && !cfg.cdpUrl) return this.status()
      const results = await Promise.all(Object.keys(SITES).map(async name => {
        if (sessions.get(name)?.viewerUntil > Date.now()) return `${SITES[name].label}: идёт авторизация в Telegram.`
        try { return await openSite(name, true) } catch (error) { return `${SITES[name].label}: проверка недоступна (${error.name}).` }
      }))
      return results
    },
    async viewerOpen (name, width, height) {
      await openSite(name, false, true)
      const session = sessions.get(name)
      session.viewerUntil = Date.now() + 15 * 60_000
      await session.page.setViewportSize({ width, height })
      return session.page
    },
    viewerPage (name) {
      const session = sessions.get(name)
      if (!session || session.page.isClosed() || !(session.viewerUntil > Date.now())) throw new Error('Окно входа закрыто. Открой его снова.')
      const origin = originOf(session.page.url())
      if (origin !== SITES[name].origin && origin !== FUNID_ORIGIN) throw new Error('Открылся другой сайт. Вернись к входу через FunID.')
      return session.page
    },
    async viewerSave (name) {
      const session = sessions.get(name)
      const site = SITES[name]
      await session?.page.waitForLoadState('networkidle', { timeout: 3500 }).catch(() => {})
      if (!await panelVisible(site, session) || (name === 'tink' && !session.signedIn)) throw new Error('Сначала войди в аккаунт и дождись открытия панели.')
      const { context, statePath } = await getBrowser()
      await saveAuthState(context, statePath || DEFAULT_STATE_PATH)
      session.ownerConfirmed = true
      session.imported = true
      session.viewerUntil = 0
      return `${site.label}: сессия сохранена на хосте.`
    },
    async refresh () {
      if (!hasAuthState(cfg.webAuthStatePath || DEFAULT_STATE_PATH)) return []
      const results = []
      for (const [name, site] of Object.entries(SITES)) {
        if (sessions.get(name)?.viewerUntil > Date.now()) continue
        try { results.push(await openSite(name, true)) } catch (_) { results.push(`${site.label}: сайт временно недоступен.`) }
      }
      return results
    },
    async close () {
      const browser = await browserTask?.catch(() => null)
      if (browser) await browser.close()
    }
  }
}

module.exports = { createWebLogin, prefillFunId, SITES }
