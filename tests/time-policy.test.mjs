import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveConfig } from '../lib/config.js'
import { dayAt } from '../lib/host/balance-ledger.js'
import { formatDateTime, formatTime, TIME_ZONE } from '../lib/shared/time.js'

test('balances and official account reset timestamps use the same east-eight calendar', () => {
  const config = resolveConfig({ balanceTimezone: 'America/Los_Angeles' })
  assert.equal(config.balanceTimezone, TIME_ZONE)
  const before = Date.parse('2026-10-26T15:59:59Z'), after = before + 1000
  assert.equal(dayAt(before, config.balanceTimezone), '2026-10-26')
  assert.equal(dayAt(after, config.balanceTimezone), '2026-10-27')
  assert.equal(formatDateTime(after), '2026-10-27 00:00:00')
  assert.equal(formatTime(after), '00:00:00')
})
