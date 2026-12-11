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

function attachProtocolFixes (client) {
  fixPositionTicks(client)
  clearConfigurationListeners(client)
}

module.exports = { attachProtocolFixes }
