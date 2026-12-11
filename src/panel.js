// Карточка игрока: пишешь ник → сообщение с кнопками Бан / Разбан / Анварн / Розыск / История.
// Всё происходит в одном сообщении: после действия оно показывает результат и снова кнопки.
// Новый ник — старая карточка удаляется, появляется новая.
// Логика не зависит от мессенджера — Telegram дают только «интерфейс» ui:
//   ui.sendCard(text, buttons) → Promise<ref>   — отправить сообщение с кнопками
//   ui.editCard(ref, text, buttons) → Promise   — заменить текст и кнопки (buttons = [] — убрать кнопки)
//   ui.deleteCard(ref) → Promise                — удалить сообщение бота (необязательно)
//   ui.deleteUserMessage(ref) → Promise         — удалить сообщение пользователя (необязательно)
// Кнопка: { label, data, color: 'negative' | 'positive' | 'primary' | 'secondary' }
const fmt = require('./messages')

const NICK = /^[A-Za-z0-9_]{3,16}$/

class Panel {
  // opts.notify(text) — сообщить владельцу о выполненном действии (для помощников)
  constructor (mc, ui, opts = {}) {
    this.mc = mc
    this.ui = ui
    this.notify = opts.notify || null
    this.waitReason = null // { nick, ref, action }
    this.card = null // { nick, ref } — текущая карточка
    this.reportRequest = null
    this.reportRefs = []
    this.reportNick = null
  }

  static isNick (text) {
    const t = String(text).trim()
    // «505», «an505» — это переход на режим, а не ник
    if (/^(?:an\s*)?\d{1,4}$/i.test(t)) return false
    return NICK.test(t)
  }

  _actions (nick) {
    const reports = this.ui.sendReportImages ? [[{ label: fmt.buttons.reports, data: `reports|${nick}` }]] : []
    if (this.ui.reportsOnly) return reports
    return [
      [
        { label: fmt.buttons.ban, data: `ban|${nick}`, color: 'negative' },
        { label: fmt.buttons.unban, data: `unban|${nick}`, color: 'positive' },
        { label: fmt.buttons.warn, data: `warn|${nick}`, color: 'negative' },
        { label: fmt.buttons.unwarn, data: `unwarn|${nick}`, color: 'primary' }
      ],
      [
        { label: fmt.buttons.wanted, data: `wanted|${nick}`, color: 'secondary' },
        { label: fmt.buttons.hist, data: `hist|${nick}`, color: 'secondary' },
        { label: fmt.buttons.dupeip, data: `dupeip|${nick}`, color: 'secondary' }
      ],
      ...reports
    ]
  }

  // Карточка с результатом действия сверху и снова кнопками
  _showCard (ref, nick, result) {
    const text = result ? `${result}\n\n${fmt.card(nick)}` : fmt.card(nick)
    return this.ui.editCard(ref, text, this._actions(nick))
  }

  // Показать «Загружаю…» в существующем сообщении или в новом; вернуть ref
  async _loading (ref, text) {
    if (ref) { await this.ui.editCard(ref, text, []); return ref }
    return this.ui.sendCard(text, [])
  }

  // История наказаний. fromCard — вызвано кнопкой карточки (результат + кнопки снова)
  async hist (nick, ref, limit, fromCard = false) {
    const job = this.mc.hist(nick, limit) // команда уходит на сервер сразу
    ref = await this._loading(ref, fmt.histChecking(nick))
    const out = fmt.hist(nick, await job)
    return fromCard ? this._showCard(ref, nick, out) : this.ui.editCard(ref, out, [])
  }

  // Мультиаккаунты (/dupeip)
  async dupeip (nick, ref, fromCard = false) {
    const job = this.mc.dupeip(nick)
    const [resultRef] = await Promise.all([
      this._loading(ref, fmt.dupeipChecking(nick)),
      fromCard ? null : this._clearReports()
    ])
    const out = fmt.dupeip(nick, await job)
    return fromCard ? this._showCard(resultRef, nick, out) : this.ui.editCard(resultRef, out, [])
  }

  // Проверка розыска
  async wanted (nick, ref, fromCard = false) {
    const job = this.mc.wanted(nick)
    ref = await this._loading(ref, fmt.wantedChecking(nick))
    const out = fmt.wanted(nick, await job)
    return fromCard ? this._showCard(ref, nick, out) : this.ui.editCard(ref, out, [])
  }

  // Если ждём причину бана — забираем текст как причину. true — если обработали.
  // msgRef — сообщение пользователя с причиной (после бана пробуем его удалить)
  async onReason (text, msgRef) {
    text = String(text).trim()
    if (!this.waitReason || !text || text.startsWith('/')) return false
    const { nick, ref, action } = this.waitReason
    this.waitReason = null
    const reason = text.replace(/(?:^|\s)-s$/i, '').replace(/\s+/g, ' ').trim()
    if (!reason) {
      await this.askReason(action, nick, ref)
      return true
    }
    const err = this.mc.runCommand(`/${action} ${nick} ${reason} -s`)
    const out = err ? fmt.failed(fmt.modName(action), nick, err) : fmt.result(action, nick, reason)
    const deletion = !err && msgRef ? this.ui.deleteUserMessage?.(msgRef) : null
    await Promise.all([this._showCard(ref, nick, out), deletion])
    if (!err && this.notify) this.notify(out)
    return true
  }

  // Если текст — ник, открываем карточку (старую удаляем). true — если обработали.
  async onNick (text) {
    text = String(text).trim()
    // во время входа (капча и т.п.) текст — это ответ серверу, а не ник
    if (!Panel.isNick(text) || ['connecting', 'captcha_search', 'captcha', 'login'].includes(this.mc.state)) return false
    this.waitReason = null
    const old = this.card
    this.card = null
    const request = this.nickRequest = {}
    const nick = text.toLowerCase()
    if (this.reportNick !== nick || (this.reportRequest && this.reportRequest.nick?.toLowerCase() !== nick)) await this._clearReports()
    if (old && this.ui.deleteCard) this.ui.deleteCard(old.ref).catch(() => {})
    if (this.nickRequest !== request) return true
    const ref = await this.ui.sendCard(fmt.card(text), this._actions(text))
    if (this.nickRequest === request) this.card = { nick: text, ref }
    else if (this.ui.deleteCard) await this.ui.deleteCard(ref)
    return true
  }

  async _clearReports () {
    this.reportRequest = null
    this.reportNick = null
    await Promise.all(this.reportRefs.splice(0).map(ref => this.ui.deleteCard(ref)))
  }

  async reports (nick) {
    // Если уже идёт запрос из этой карточки, он сам пришлёт результат.
    if (this.reportRequest) return
    const request = { nick }
    this.reportRequest = request
    const started = Date.now()
    try {
      const res = await this.mc.reports(nick)
      const menuReady = Date.now()
      if (this.reportRequest !== request) return
      if (res.error || !res.chests.length) {
        if (res.error) return await this.ui.sendCard(`⚠️ Репорты: ${res.error}`)
        return await this.ui.sendCard(`📕 ${res.nick}: репортов нет.`)
      }
      this.reportNick = res.nick.toLowerCase()
      const cleanup = this.reportRefs.splice(0).map(ref => this.ui.deleteCard(ref))
      const send = this.ui.sendReportImages(res, () => this.reportRequest === request, async ref => {
        if (this.reportRequest !== request) return this.ui.deleteCard(ref)
        this.reportRefs.push(ref)
        const delivered = Date.now()
        console.log(`[tg] репорты ${res.nick}: ${res.chests.length} кадров за ${delivered - started} мс (меню ${menuReady - started} мс, картинки и Telegram ${delivered - menuReady} мс)`)
      })
      await Promise.all([send, ...cleanup])
    } catch (e) {
      console.error('[tg] репорты:', e.message)
      if (this.reportRequest === request) await this.ui.sendCard('⚠️ Не удалось отправить картинки репортов.')
    } finally {
      if (this.reportRequest === request) this.reportRequest = null
    }
  }

  async askReason (action, nick, ref) {
    if (!ref) {
      if (this.card?.nick.toLowerCase() !== nick.toLowerCase()) await this.onNick(nick)
      if (this.card?.nick.toLowerCase() !== nick.toLowerCase()) return
      ref = this.card.ref
    }
    this.waitReason = { nick, ref, action }
    return this.ui.editCard(ref, fmt.askReason(nick, action), [
      { label: fmt.buttons.cancel, data: `cancel|${nick}`, color: 'secondary' }
    ])
  }

  // Нажата кнопка карточки
  async onButton (ref, data) {
    const [act, nick] = String(data).split('|')
    if (!NICK.test(nick || '') || this.card?.nick !== nick || this.card.ref?.cmid !== ref.cmid) return
    if (act === 'reports') return this.ui.sendReportImages ? this.reports(nick) : undefined
    if (this.ui.reportsOnly) return
    await Promise.all([this._clearReports(), this._runCardAction(ref, act, nick)])
  }

  async _runCardAction (ref, act, nick) {
    if (act === 'cancel') {
      if (this.waitReason && this.waitReason.nick === nick) this.waitReason = null
      return this._showCard(ref, nick)
    }

    if (act === 'ban' || act === 'warn') return this.askReason(act, nick, ref)

    if (this.waitReason && this.waitReason.nick === nick) this.waitReason = null

    if (act === 'wanted') return this.wanted(nick, ref, true)
    if (act === 'hist') return this.hist(nick, ref, null, true)
    if (act === 'dupeip') return this.dupeip(nick, ref, true)

    if (act === 'unban' || act === 'unwarn') {
      const err = this.mc.runCommand(`/${act} ${nick} -s`)
      const what = fmt.modName(act)
      const out = err ? fmt.failed(what, nick, err) : fmt.result(act, nick)
      await this._showCard(ref, nick, out)
      if (!err && this.notify) this.notify(out)
    }
  }
}

module.exports = { Panel }
