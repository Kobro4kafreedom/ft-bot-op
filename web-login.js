const readline = require('node:readline/promises')
const { chromium } = require('playwright-core')
const { SITES } = require('./src/webLogin')
const { DEFAULT_STATE_PATH, saveAuthState } = require('./src/webAuthState')

require('dotenv').config()

async function main () {
  const chromePath = process.env.WEB_CHROME_PATH
  const browser = await chromium.launch({
    headless: false,
    chromiumSandbox: true,
    ...(chromePath ? { executablePath: chromePath } : { channel: 'chrome' })
  })
  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    const context = await browser.newContext()
    const pages = new Map()
    for (const [name, site] of Object.entries(SITES)) {
      const page = await context.newPage()
      pages.set(name, page)
      await page.goto(site.origin, { waitUntil: 'domcontentloaded', timeout: 18000 }).catch(() => {})
    }
    console.log('В отдельных вкладках открыты Dash и Tink. Войди через FunID в обе панели и пройди проверку вручную.')
    for (;;) {
      await terminal.question('После успешного входа в ОБЕ панели нажми Enter здесь. ')
      const pending = []
      for (const [name, site] of Object.entries(SITES)) {
        // FunID may open the authenticated panel in a new tab.
        const candidates = context.pages().filter(page => !page.isClosed() && new URL(page.url()).origin === site.origin)
        let opened = false
        for (const page of candidates) {
          if (!await page.getByText(site.login, { exact: true }).isVisible()) {
            opened = true
            break
          }
        }
        if (!opened) {
          const origin = pages.get(name).isClosed() ? 'вкладка закрыта' : new URL(pages.get(name).url()).origin
          pending.push(`${site.label} (${origin})`)
        }
      }
      if (pending.length) {
        console.log(`Ещё требуется вход: ${pending.join(', ')}.`)
        continue
      }
      break
    }
    await saveAuthState(context, DEFAULT_STATE_PATH)
    console.log('Состояние авторизации сохранено в web-auth.json. Файл содержит данные сессий, загружай его только в свой закрытый BotHost.')
  } finally {
    terminal.close()
    await browser.close()
  }
}

main().catch(error => {
  console.error(`Не удалось завершить вход (${error.name}).`)
  process.exitCode = 1
})
