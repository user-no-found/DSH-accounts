import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertPrivateMode } from './fixtures/private-mode.mjs'
import { AccountStatus } from '../lib/host/account-status.js'
const id = '11111111-1111-4111-9111-111111111111'
const limits = { rateLimits: { limitId: 'codex', primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 2000000000 } },
  rateLimitResetCredits: { availableCount: 1, credits: [{ id: 'fixture-card', status: 'available', resetType: 'codexRateLimits', grantedAt: 1 }] } }
const activity = { summary: { lifetimeTokens: 120 }, dailyUsageBuckets: [{ startDate: '2026-10-26', tokens: 20 }] }
const rpc = { request: async method => method === 'account/rateLimits/read' ? limits : activity }
test('quota cache survives restart with private permissions and only restores selected local accounts', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-quota-cache-')), file = join(root, 'status.json')
  t.after(() => rm(root, { recursive: true, force: true }))
  const first = new AccountStatus(file); await first.open([id]); await first.refresh(id, rpc); await first.close()
  const reloaded = new AccountStatus(file); await reloaded.open([id]); t.after(() => reloaded.close())
  assert.equal(reloaded.get(id).limits.value.buckets[0].primary.remainingPercent, 75)
  assert.equal(reloaded.get(id).limits.cached, true)
  assert.equal(reloaded.get(id).activity.value.daily[0].tokens, 20)
  assert.equal(reloaded.get('different-account').limits.value, null)
  await assertPrivateMode(file, 0o600)
  assert.ok(!(await readFile(file, 'utf8')).includes('access_token'))
  await assert.rejects(reloaded.consume(id, { request: async method => method === 'account/rateLimits/read'
    ? { rateLimits: {}, rateLimitResetCredits: { availableCount: 0, credits: [] } } : activity }, crypto.randomUUID(), 'fixture-card'), /未查到/)
  reloaded.clear(id); await reloaded.close()
  const signedOut = new AccountStatus(file); await signedOut.open([id]); assert.equal(signedOut.get(id).limits.value, null)
})
test('slow subqueries do not hold fast results and concurrent refreshes share the same official calls', async () => {
  let release, calls = 0
  const slow = new Promise(resolve => { release = resolve }), status = new AccountStatus()
  const request = { request: async method => { calls++; return method === 'account/rateLimits/read' ? limits : slow } }
  const first = status.refresh(id, request), second = status.refresh(id, request)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(status.get(id).limits.value.buckets[0].primary.remainingPercent, 75)
  assert.equal(status.get(id).activity.refreshing, true)
  assert.equal(calls, 2)
  release(activity); await Promise.all([first, second]); await status.close()
})
test('a late quota response cannot restore a logged-out account or write it back to cache', async () => {
  let release
  const pending = new Promise(resolve => { release = resolve }), status = new AccountStatus()
  const work = status.refresh(id, { request: async method => { await pending; return method === 'account/rateLimits/read' ? limits : activity } })
  status.clear(id); release(); await work
  assert.equal(status.get(id).limits.value, null)
  assert.equal(status.get(id).activity.value, null)
})
test('a newer official quota notification is not overwritten by an older pending query', async () => {
  let release
  const status = new AccountStatus(), gate = new Promise(resolve => { release = resolve })
  const pending = status.refresh(id, { request: async method => { if (method === 'account/rateLimits/read') await gate; return method === 'account/rateLimits/read' ? limits : activity } })
  status.updateLimits(id, { rateLimits: { limitId: 'codex', primary: { usedPercent: 90 } } })
  release(); await pending
  assert.equal(status.get(id).limits.value.buckets[0].primary.remainingPercent, 10)
})
