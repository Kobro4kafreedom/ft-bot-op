const AMOUNT = String.raw`(?:\d{1,3}(?:[ ,.\u00a0\u202f]\d{3})+|\d+)(?:[.,]\d{1,2})?`
const PAYMENT = new RegExp(String.raw`(?:(?<![а-яё])за(?![а-яё])|на сумму|вы получили|вам начислено)\s*[:+]?\s*(?:[$＄]\s*(${AMOUNT})(?!\d|[.,]\d)|(${AMOUNT})\s*(?:[$＄]|монет))`, 'iu')

function parseAuctionSale (text, position = 'system') {
  text = text.replace(/§.|[\p{Cf}\uE000-\uF8FF]/gu, '').trim()
  const receipt = /^(?:\[[^\]\p{L}\p{N}\n]*\]\s*)?у вас купили\s+(.+?)\s+за\s+[$＄].*?\s+на\s+\/ah(?:[.!]?\s*)$/iu.exec(text)
  if (!receipt && (position !== 'system' ||
      !/(?:купил[аи]?|приобр[её]л[аи]?)\s+(?:ваш|тво[йияё])|(?:ваш|тво[йияё])[^!\n]*(?:куплен|продан)|вы\s+продали|предмет[^!\n]+(?:куплен|продан)\s+на аукционе/iu.test(text))) return null
  const item = receipt?.[1] ?? text
  const potion = /^зелье скорости\s+[xх×]\s*8$/iu.test(receipt?.[1] ?? '') ||
    /скрещ[её]н|(?=.*зель)(?=.*скорость\s*(?:III|3))(?=.*сил[аы]\s*(?:III|3))/iu.test(item)
  const trap = /трапк|незеритов[а-яё]*\s+лом|netherite_scrap/iu.test(item)
  if (potion === trap) return null

  const payment = PAYMENT.exec(text)
  if (!payment) return null
  // Strip grouping separators, preserving an optional one- or two-digit decimal fraction.
  const amount = (payment[1] || payment[2]).replace(/[ \u00a0\u202f]/g, '')
  const [, fraction = ''] = /[.,](\d{1,2})$/.exec(amount) || []
  const whole = (fraction ? amount.slice(0, -fraction.length - 1) : amount).replace(/[,\.]/g, '')
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
  const itemText = text.slice(0, payment.index)
  const count = Number(/(?:[xх×]\s*(\d+)|(\d+)\s*(?:шт\.?|[xх×]))/iu.exec(itemText)?.slice(1).find(Boolean) || (potion ? 8 : 1))
  if (!Number.isSafeInteger(count) || count < 1 || cents < 1n) return null
  return { kind: potion ? 'potion' : 'trap', count, cents }
}

function auctionSalesText ({ trap, potion }) {
  const format = value => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  const line = (label, count, cents, unit) => {
    const total = BigInt(cents)
    const fraction = String(total % 100n).padStart(2, '0')
    const amount = format(total / 100n) + (fraction === '00' ? '' : ',' + fraction)
    return `${label}  ·  ${format(count)} ${unit}  ·  ${amount} $`
  }
  return ['📊 Продажи', line('🧱 Трапки', trap.count, trap.cents, 'шт.'),
    line('🧪 Скрещёнки', potion.purchases ?? Math.floor(potion.count / 8), potion.cents, 'пок.')].join('\n')
}

module.exports = { parseAuctionSale, auctionSalesText }
