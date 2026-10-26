import assert from 'node:assert/strict'
import test from 'node:test'
import { addMoney, subtractMoney, ceilMoney } from '../lib/host/money.js'
import { dailyLedger } from '../lib/host/balance-ledger.js'
const at = value => Date.parse('2026-10-25T' + value + '+08:00')
const sample = (time, total, paid = total, gift = '0', currency = 'CNY') => ({ at: time, wallets: [{ currency, total, toppedUp: paid, granted: gift }] })
test('money calculations preserve all decimal digits and round inferred top-ups to multiples of ten', () => {
  assert.equal(addMoney('0.1', '0.2'), '0.3')
  assert.equal(subtractMoney('10.000000000000000001', '9.999999999999999999'), '0.000000000000000002')
  assert.equal(ceilMoney('99.70', 10), '100')
  assert.equal(ceilMoney('95.80', 10), '100')
  assert.equal(ceilMoney('100', 10), '100')
  assert.equal(ceilMoney('9.999999999999999999', 10), '10')
  assert.equal(addMoney('0E-16', '.5'), '0.5')
  assert.equal(addMoney('1e+3', '2'), '1002')
})
test('daily spending includes normal decreases and expense hidden by an observed integer top-up', () => {
  const samples = [sample(at('08:00'), '10'), sample(at('09:00'), '9.7'), sample(at('10:00'), '105.5')]
  const result = dailyLedger(samples, at('11:00'), 'Asia/Shanghai', 10)
  assert.equal(result.date, '2026-10-25')
  assert.equal(result.wallets[0].topUp, '100')
  assert.equal(result.wallets[0].spent, '4.5')
  assert.equal(result.changes[1].spent, '4.2')
})
test('grants stay separate from paid top-ups, currencies never merge and cross-day intervals are explicit', () => {
  const first = sample(at('00:10') - 3600000, '10', '8', '2')
  first.wallets.push({ currency: 'USD', total: '20', toppedUp: '20', granted: '0' })
  const next = sample(at('00:10'), '14.5', '7.5', '7')
  next.wallets.push({ currency: 'USD', total: '19', toppedUp: '19', granted: '0' })
  const result = dailyLedger([first, next], at('12:00'), 'Asia/Shanghai', 10)
  const cny = result.wallets.find(row => row.currency === 'CNY'), usd = result.wallets.find(row => row.currency === 'USD')
  assert.equal(cny.grantIncrease, '5'); assert.equal(cny.topUp, '0'); assert.equal(cny.spent, '0.5')
  assert.equal(usd.spent, '1'); assert.ok(result.changes.every(change => change.crossesDay))
  assert.equal(dailyLedger([next], at('12:00'), 'Asia/Shanghai', 10).wallets.length, 0)
  assert.equal(dailyLedger([first, next], at('12:00') + 86400000, 'Asia/Shanghai', 10).wallets.length, 0)
})
