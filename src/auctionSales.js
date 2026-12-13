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

const format = value => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
function formatMoney (total) {
  const cents = BigInt(total)
  const fraction = String(cents % 100n).padStart(2, '0')
  return format(cents / 100n) + (fraction === '00' ? '' : ',' + fraction) + ' $'
}

function auctionSalesText ({ trap, potion }) {
  const line = (label, count, cents, unit) => `${label}  ·  ${format(count)} ${unit}  ·  ${formatMoney(cents)}`
  return ['📊 Продажи', line('🧱 Трапки', trap.count, trap.cents, 'шт.'),
    line('🧪 Скрещёнки', potion.purchases ?? Math.floor(potion.count / 8), potion.cents, 'пок.')].join('\n')
}

function creditAuctionBatch (batches, sale) {
  let lots = sale.kind === 'potion' ? 1 : sale.count
  const quantity = BigInt(lots)
  if (sale.cents % quantity !== 0n) return
  const unitCents = sale.cents / quantity

  for (const batch of batches) {
    if (batch.kind !== sale.kind || BigInt(batch.price) * 100n !== unitCents) continue
    const sold = Math.min(lots, batch.count - batch.sold)
    batch.sold += sold
    lots -= sold
    if (!lots) break
  }
}

function auctionBatchesText (batches, requestedPage = 1) {
  if (!batches.length) return '📦 Партий пока нет. Здесь появятся подтверждённые выставления трапок и скрещёнок.'
  const perPage = 8
  const pages = Math.ceil(batches.length / perPage)
  const page = Math.min(requestedPage, pages)
  const end = batches.length - (page - 1) * perPage
  const start = Math.max(0, end - perPage)
  const date = new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
  })
  const rows = []
  for (let index = end - 1; index >= start; index--) {
    const { kind, price, count, sold, at } = batches[index]
    const potion = kind === 'potion'
    rows.push([
      `#${index + 1} · ${potion ? '🧪 Скрещёнки (×8)' : '🧱 Трапки'} · ${date.format(at)} UTC`,
      `Цена за лот: ${format(price)} $ · Выручка: ${formatMoney(BigInt(price) * BigInt(sold) * 100n)}`,
      `Выставлено: ${count} · Продано: ${sold} · Осталось: ${count - sold}`
    ].join('\n'))
  }
  const footer = page < pages ? `\n\nДальше: /партии ${page + 1}` : ''
  return `📦 Партии · ${page}/${pages}\n\n${rows.join('\n\n')}${footer}`
}

module.exports = { parseAuctionSale, auctionSalesText, creditAuctionBatch, auctionBatchesText }
