// Картинка может ещё отправляться, когда игрок уже ввёл ответ.
function relayCaptcha (mc, { deliver, send, remove, onError }) {
  let current = null
  const removePhoto = async ref => {
    try { await remove(ref) } catch (e) { console.error('[captcha] не удалось удалить сообщение:', e.message) }
  }
  const clear = () => {
    const ref = current?.ref
    current = null
    if (ref) void removePhoto(ref)
  }

  mc.on('captcha', ({ front }) => {
    clear()
    const request = current = {}
    const active = () => request === current
    void deliver(async peer => {
      if (!active()) return
      try {
        const ref = await send(peer, front, active)
        if (!ref) return
        if (active()) request.ref = ref
        else await removePhoto(ref)
      } catch (e) {
        if (active()) return onError(e)
      }
    })
  })
  mc.on('captcha_answered', clear)
  mc.on('login_confirmation', clear)
  mc.on('kicked', clear)
  mc.on('stopped', clear)
}

module.exports = { relayCaptcha }
