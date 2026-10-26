import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { AccountStatus } from '../lib/host/account-status.js'
import { parseActivity, parseLimits } from '../lib/host/account-status-protocol.js'

const response = () => ({ rateLimits: { limitId: 'codex', planType: 'free', primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 2000000000 },
  secondary: { usedPercent: 80, windowDurationMins: 10080, resetsAt: null }, credits: { balance: '12.50', hasCredits: true, unlimited: false } },
  rateLimitResetCredits: { availableCount: 3, credits: [{ id: 'owned-card', status: 'available', resetType: 'codexRateLimits', grantedAt: 1700000000 }] } })
const activity = { summary: { lifetimeTokens: 12345, peakDailyTokens: null }, dailyUsageBuckets: null }
test('official windows, exact credit strings and unknown fields retain their meanings', () => {
  const parsed = parseLimits(response())
  assert.equal(parsed.buckets[0].primary.remainingPercent, 75)
  assert.equal(parsed.buckets[0].secondary.remainingPercent, 20)
  assert.equal(parsed.buckets[0].secondary.resetsAt, null)
  assert.equal(parsed.buckets[0].credits.balance, '12.50')
  assert.equal(parsed.resetCredits.availableCount, 3)
  assert.equal(parsed.resetCredits.credits.length, 1, 'detail rows do not replace authoritative count')
  assert.equal(parseActivity(activity).peakDailyTokens, null)
  assert.equal(parseActivity(activity).daily, null)
  assert.equal(parseLimits({ rateLimits: {} }).buckets[0].primary, null)
  assert.throws(() => parseLimits({ rateLimits: { primary: { usedPercent: -1 } } }))
  assert.throws(() => parseActivity({ summary: {}, dailyUsageBuckets: [{ startDate: 'bad', tokens: -1 }] }))
})
test('failed refresh retains last successful data and quota notifications preserve unrelated buckets and cards', async () => {
  const status = new AccountStatus()
  const rpc = { request: async method => method === 'account/usage/read' ? activity : response() }
  await status.refresh('a', rpc)
  const first = status.get('a')
  const broken = await status.refresh('a', { request: async () => { throw new Error('secret must not be projected') } })
  assert.equal(broken.limits.status, 'failed'); assert.deepEqual(broken.limits.value, first.limits.value)
  assert.ok(!JSON.stringify(broken).includes('secret must'))
  status.updateLimits('a', { rateLimits: { limitId: 'other', primary: { usedPercent: 5 } } })
  assert.equal(status.get('a').limits.value.buckets.length, 2)
  assert.equal(status.get('a').limits.value.resetCredits.availableCount, 3)
})
test('quota reset validates ownership and retains one intent after an ambiguous timeout', async () => {
  const status = new AccountStatus(), calls = [], key = randomUUID()
  let timeout = true
  const rpc = { request: async (method, params) => {
    calls.push({ method, params })
    if (method === 'account/usage/read') return activity
    if (method === 'account/rateLimits/read') return response()
    if (timeout) { timeout = false; throw new Error('unknown delivery') }
    return { outcome: 'alreadyRedeemed' }
  } }
  await assert.rejects(status.consume('a', rpc, randomUUID(), 'another-account-card'))
  assert.ok(!calls.some(call => call.method.endsWith('/consume')))
  await assert.rejects(status.consume('a', rpc, key, 'owned-card'))
  await assert.rejects(status.consume('a', rpc, key, 'different-card'))
  assert.equal(await status.consume('a', rpc, key, 'owned-card'), 'alreadyRedeemed')
  const count = calls.filter(call => call.method.endsWith('/consume')).length
  assert.equal(await status.consume('a', rpc, key, 'owned-card'), 'alreadyRedeemed')
  assert.equal(calls.filter(call => call.method.endsWith('/consume')).length, count)
  assert.ok(calls.filter(call => call.method.endsWith('/consume')).every(call => call.params.idempotencyKey === key))
  status.clear('a'); assert.equal(status.get('a').limits.status, 'unavailable')
})
