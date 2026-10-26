/** Infer integer top-ups and spending from separate official wallet snapshots. */
import type { BalanceChange, BalanceSample, DailyWallet, DeepSeekKeyView } from '../shared/deepseek.js'
import { addMoney, ceilMoney, positiveMoney, subtractMoney } from './money.js'

function calendarDay(formatter: Intl.DateTimeFormat, at: number): string {
  const parts = formatter.formatToParts(at)
  return ['year', 'month', 'day'].map(name => parts.find(part => part.type === name)!.value).join('-')
}
export function dayAt(at: number, timezone: string): string {
  return calendarDay(new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }), at)
}
export function dailyLedger(samples: readonly BalanceSample[], now: number, timezone: string, topUpUnit: number): DeepSeekKeyView['today'] {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const date = calendarDay(formatter, now), totals = new Map<string, DailyWallet>(), changes: BalanceChange[] = []
  let observedSince: number | null = null
  for (let index = 1; index < samples.length; index++) {
    const previous = samples[index - 1]!, current = samples[index]!
    if (current.at > now || current.at < now - 172800000 || calendarDay(formatter, current.at) !== date) continue
    if (observedSince === null) observedSince = previous.at
    for (const wallet of current.wallets) {
      const before = previous.wallets.find(entry => entry.currency === wallet.currency)
      if (!before) continue
      const paidChange = subtractMoney(wallet.toppedUp, before.toppedUp)
      const giftChange = subtractMoney(wallet.granted, before.granted)
      const topUp = positiveMoney(paidChange) ? ceilMoney(paidChange, topUpUnit) : '0'
      const grantIncrease = positiveMoney(giftChange) ? giftChange : '0'
      const change = subtractMoney(wallet.total, before.total)
      const calculated = subtractMoney(addMoney(topUp, grantIncrease), change)
      // A mismatch or unobserved income must not turn into negative expenditure.
      const spent = calculated.startsWith('-') ? '0' : calculated
      const entry: BalanceChange = { from: previous.at, at: current.at, currency: wallet.currency,
        previous: before.total, current: wallet.total, change, topUp, grantIncrease, spent,
        crossesDay: calendarDay(formatter, previous.at) !== date }
      changes.push(entry)
      const total = totals.get(wallet.currency) ?? { currency: wallet.currency, spent: '0', topUp: '0', grantIncrease: '0' }
      total.spent = addMoney(total.spent, spent); total.topUp = addMoney(total.topUp, topUp)
      total.grantIncrease = addMoney(total.grantIncrease, grantIncrease); totals.set(wallet.currency, total)
    }
  }
  return { date, timezone, observedSince, wallets: [...totals.values()], changes: changes.slice(-48) }
}
