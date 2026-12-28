const path = require('node:path')
const { log } = require('./src/log')
require('dotenv').config()
const { McSession } = require('./src/minecraft')

function need (name) {
  const v = (process.env[name] || '').trim()
  if (!v) {
    console.error(`Не заполнено ${name} в файле .env`)
    process.exit(1)
  }
  return v
}

const env = (name, def) => (process.env[name] || '').trim() || def


const afterHubCommand = env('AFTER_HUB_COMMAND', '/an312')

const cfg = {
  host: env('MC_HOST', 'funtime.su'),
  port: Number(env('MC_PORT', '25565')),
  version: env('MC_VERSION', '1.21.4'),
  username: need('MC_USERNAME'),
  password: need('MC_PASSWORD'),
  afterHubCommand: /^\/?an\s*101$/i.test(afterHubCommand) ? '/an312' : afterHubCommand,
  afterAnarchyCommand: env('AFTER_ANARCHY_COMMAND', ''),
  farmStateFile: path.join(__dirname, 'farm_state.json'),
  histLimit: Number(env('HIST_LIMIT', '2')),
  forwardRegex: env('FORWARD_REGEX', '') ? new RegExp(env('FORWARD_REGEX', ''), 'i') : null
}

const mc = new McSession(cfg)
mc.on('captcha', () => log('[mc] капча найдена, отправляю'))
cfg.tgToken = need('TG_TOKEN')
cfg.ownerId = need('TG_OWNER_ID')
cfg.tgProxy = env('TG_PROXY', '')
cfg.chromePath = env('WEB_CHROME_PATH', '')
cfg.cdpUrl = env('WEB_CDP_URL', '')
cfg.cdpAuth = env('WEB_CDP_AUTH', '')
cfg.webLoginBaseUrl = env('WEB_LOGIN_BASE_URL', env('DOMAIN', ''))
cfg.webAuthStatePath = env('WEB_AUTH_STATE_PATH', cfg.webLoginBaseUrl ? path.join(__dirname, 'data', 'web-auth.json') : '')
cfg.webLoginPort = Number(env('PORT', '3000'))
cfg.rustDeskExecutable = env('RUSTDESK_EXECUTABLE', '')
cfg.rustDeskWindowClass = env('RUSTDESK_WINDOW_CLASS', 'rustdesk')
cfg.rustDeskOcrLanguages = env('RUSTDESK_OCR_LANGUAGES', 'eng+rus')
const { createTelegram } = require('./src/telegram')
const chat = createTelegram(cfg, mc)

process.on('unhandledRejection', e => console.error('[unhandled]', e))
process.on('uncaughtException', e => console.error('[uncaught]', e))

chat.launch().catch(e => {
  console.error('Не удалось запустить Telegram-бота:', e.message)
  process.exit(1)
})
log('Telegram-бот запущен')
mc.start()

const shutdown = sig => {
  setTimeout(() => process.exit(0), 1500).unref()
  Promise.resolve().then(() => chat.stop(sig)).catch(() => {})
  Promise.resolve().then(() => chat.close?.()).catch(() => {})
  mc.stop()
}
process.once('SIGINT', () => shutdown('SIGINT'))
process.once('SIGTERM', () => shutdown('SIGTERM'))
