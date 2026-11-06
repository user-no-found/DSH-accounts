import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveConfig } from '../lib/config.js'
import { dateKey, formatDateTime, formatTime, TIME_ZONE } from '../lib/shared/time.js'

test('balances and official account reset timestamps use the same east-eight calendar', () => {
  assert.equal(TIME_ZONE, 'Asia/Shanghai')
  // The removed balanceTimezone setting is rejected instead of being silently ignored.
  assert.throws(() => resolveConfig({ balanceTimezone: 'America/Los_Angeles' }), /balanceTimezone/)
  assert.equal(resolveConfig({}).provider, 'codex')
  const before = Date.parse('2026-10-26T15:59:59Z'), after = before + 1000
  assert.equal(dateKey(before), '2026-10-26')
  assert.equal(dateKey(after), '2026-10-27')
  assert.equal(formatDateTime(after), '2026-10-27 00:00:00')
  assert.equal(formatTime(after), '00:00:00')
})
