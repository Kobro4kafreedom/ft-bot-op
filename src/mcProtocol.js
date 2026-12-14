const { log } = require('./log')

function fixPositionTicks (client) {
  if (!client._supportFeature?.('sendsClientTickEndPacket')) return
  const write = client.write.bind(client)
  let sentPosition = false
  let loggedSplit = false
  client.on('state', () => {
    sentPosition = false
    loggedSplit = false
  })
  client.write = (name, params) => {
    if (client.state === 'play') {
      if (name === 'tick_end') sentPosition = false
      if (name === 'position' || name === 'position_look') {
        // Телепорты могут поставить два ответа в очередь на один тик (Mineflayer #4201).
        if (sentPosition) {
          write('tick_end', {})
          if (!loggedSplit) log('[mc] разделил два пакета позиции границей тика')
          loggedSplit = true
        }
        sentPosition = true
      }
    }
    return write(name, params)
  }
}

function clearConfigurationListeners (client) {
  const packets = ['code_of_conduct', 'select_known_packs']
  let existing
  client.on('state', (state, previous) => {
    if (state === 'configuration' && previous !== 'configuration') {
      existing = new Map(packets.map(name => [name, new Set(client.rawListeners(name))]))
    } else if (previous === 'configuration' && state !== 'configuration' && existing) {
      for (const [name, before] of existing) {
        for (const listener of client.rawListeners(name)) {
          // Протокол ставит одноразовые обработчики заново при каждом переходе.
          if (listener.listener && !before.has(listener)) client.removeListener(name, listener)
        }
      }
      existing = null
    }
  })
}

function watchConnection (client, timeoutMs = 60_000) {
  let lastPacketAt = Date.now()
  let lastKeepAliveAt = null
  let lastPacket = 'ещё не получен'

  client.on('packet', (_, metadata) => {
    lastPacketAt = Date.now()
    lastPacket = metadata.name
  })
  client.on('keep_alive', ({ keepAliveId }) => {
    lastKeepAliveAt = Date.now()
    client.write('keep_alive', { keepAliveId })
  })

  let timer
  function check () {
    const now = Date.now()
    const remaining = timeoutMs - (now - lastPacketAt)
    if (remaining > 0) {
      timer = setTimeout(check, remaining)
      timer.unref()
      return
    }

    const keepAlive = lastKeepAliveAt == null ? 'не было' : `${Math.round((now - lastKeepAliveAt) / 1000)} с назад`
    log(`[mc] входящих пакетов нет ${Math.round((now - lastPacketAt) / 1000)} с, последний: ${lastPacket}, keep_alive: ${keepAlive}, протокол: ${client.state}`)
    client.end('packetTimeout')
    // Не ждать закрытия соединения сервером, когда входящий поток уже остановился.
    client.socket?.destroy()
  }

  timer = setTimeout(check, timeoutMs)
  timer.unref()
  client.once('end', () => clearTimeout(timer))
}

function attachProtocolFixes (client) {
  fixPositionTicks(client)
  clearConfigurationListeners(client)
}

module.exports = { attachProtocolFixes, watchConnection }
