const fs = require('node:fs')
const path = require('node:path')

const DEFAULT_STATE_PATH = path.join(__dirname, '..', 'web-auth.json')
const ORIGINS = new Set(['https://dash.funtime.su', 'https://tink.work', 'https://id.funtime.su'])
const COOKIE_DOMAINS = new Set(['funtime.su', 'dash.funtime.su', 'id.funtime.su', 'tink.work'])

function filterAuthState (state) {
  return {
    cookies: state.cookies.filter(cookie => COOKIE_DOMAINS.has(cookie.domain.toLowerCase().replace(/^\./, ''))),
    origins: state.origins.filter(origin => ORIGINS.has(origin.origin))
  }
}

async function saveAuthState (context, filename = DEFAULT_STATE_PATH) {
  const state = filterAuthState(await context.storageState({ indexedDB: true }))
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 })
  const temporary = `${filename}.tmp`
  fs.writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 })
  fs.renameSync(temporary, filename)
  return state
}

function hasAuthState (filename = DEFAULT_STATE_PATH) {
  return fs.existsSync(filename)
}

module.exports = { DEFAULT_STATE_PATH, filterAuthState, saveAuthState, hasAuthState }
