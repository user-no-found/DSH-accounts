import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fetchBudgets, fetchGoUsage, OpenCodeQuotaError, OpenCodeStatus, parseBudgets, parseGoUsage } from '../lib/host/opencode/usage.js'
import { budgetsPayload, fakeFetch, json, usagePayload } from './opencode-fixtures.mjs'
const server = 'https://opencode.ai/console'
const id = '11111111-1111-4111-9111-111111111111'
test('official Go meters keep used percentages, limit state and reset instants', () => {
  const go = parseGoUsage(usagePayload)
  assert.equal(go.rolling.percent, 42)
  assert.equal(go.rolling.limited, false)
  assert.equal(go.rolling.resetsAt, Date.parse('2026-11-02T09:00:00.000Z'))
  assert.equal(go.monthly.percent, 100)
  assert.equal(go.monthly.limited, true)
  for (const value of [{ usage: { rolling: { status: 'ok', percent: 101, resetsAt: '2026-11-02T09:00:00.000Z' },
    weekly: usagePayload.usage.weekly, monthly: usagePayload.usage.monthly } },
  { usage: { ...usagePayload.usage, weekly: { status: 'maybe', percent: 1, resetsAt: '2026-11-02T09:00:00.000Z' } } },
  { usage: { ...usagePayload.usage, monthly: { status: 'ok', percent: 1, resetsAt: 'bad' } } }]) {
    assert.throws(() => parseGoUsage(value))
  }
})
test('Console budgets map limits, spend and covered models', () => {
  const budgets = parseBudgets(budgetsPayload)
  assert.equal(budgets.length, 1)
  assert.equal(budgets[0].id, 'rule-fixture')
  assert.equal(budgets[0].limit, 20)
  assert.equal(budgets[0].spent, 5)
  assert.equal(budgets[0].resetsAt, Date.parse('2026-12-01T00:00:00.000Z'))
  assert.deepEqual(budgets[0].models, ['Fixture Chat'])
  assert.equal(budgets[0].label, 'Fixture Chat')
  assert.equal(budgets[0].scope, 'each')
  assert.equal(budgets[0].per, 'set')
  assert.equal(budgets[0].coverage, 'models')
  assert.deepEqual(budgets[0].vendors, ['Fixture Vendor'])
  assert.deepEqual(budgets[0].vendorIDs, ['vendor-fixture'])
  assert.equal(budgets[0].inputPriceAtLeast, 0.1)
  assert.equal(budgets[0].picked, true)
  assert.equal(budgets[0].shared, false)
  assert.deepEqual(budgets[0].modelSpend,
    [{ providerID: 'opencode', modelID: 'fixture-chat', name: 'Fixture Chat', spent: 2 }])
  assert.throws(() => parseBudgets({}))
  assert.throws(() => parseBudgets([{ ruleID: 'x', limitDollars: -1, spentDollars: 0, resetsAt: '2026-12-01T00:00:00.000Z' }]))
})
test('quota transport separates revoked grants, unsubscribed workspaces and transport failures', async () => {
  const ok = fakeFetch(() => usagePayload)
  const go = await fetchGoUsage(server, 'access-token-fixture', 'wrk_fixture', ok.request)
  assert.equal(go.rolling.percent, 42)
  assert.equal(ok.calls[0].headers.get('authorization'), 'Bearer access-token-fixture')
  assert.equal(ok.calls[0].headers.get('x-opencode-org-id'), 'wrk_fixture')
  const budgets = await fetchBudgets(server, 'access-token-fixture', 'wrk_fixture', fakeFetch(() => budgetsPayload).request)
  assert.equal(budgets.length, 1)
  const unauthorized = fakeFetch(() => json({ error: 'unauthorized' }, 401))
  await assert.rejects(fetchGoUsage(server, 'x', 'wrk', unauthorized.request),
    error => error instanceof OpenCodeQuotaError && error.kind === 'unauthorized')
  // The official client treats a Go 403 as "no allowance", not as a failed query.
  const unsubscribed = fakeFetch(() => json({ error: 'forbidden' }, 403))
  assert.equal(await fetchGoUsage(server, 'x', 'wrk', unsubscribed.request), null)
  const noBudgets = fakeFetch(() => json({ error: 'forbidden' }, 403))
  assert.deepEqual(await fetchBudgets(server, 'x', 'wrk', noBudgets.request), [])
  // An org-less account still reads budgets, without a workspace header.
  const orgless = fakeFetch(() => budgetsPayload)
  assert.equal((await fetchBudgets(server, 'x', null, orgless.request)).length, 1)
  assert.equal(orgless.calls[0].headers.get('x-org-id'), null)
})
test('usage cache keeps the last successful allowance after a failed refresh and clears on sign-out', async t => {
  const root = await mkdtemp(join(tmpdir(), 'opencode-usage-cache-')), path = join(root, 'usage.json')
  t.after(() => rm(root, { recursive: true, force: true }))
  const first = new OpenCodeStatus(path)
  await first.open([id])
  let fail = false
  await first.refresh(id, async () => {
    if (fail) throw new Error('synthetic refusal')
    return { go: parseGoUsage(usagePayload), budgets: parseBudgets(budgetsPayload) }
  })
  assert.equal(first.get(id).status, 'ready')
  assert.equal(first.get(id).go.rolling.percent, 42)
  fail = true
  await assert.rejects(first.refresh(id, async () => { throw new Error('synthetic refusal') }), /synthetic refusal/)
  assert.equal(first.get(id).status, 'failed')
  assert.equal(first.get(id).go.rolling.percent, 42)
  assert.equal(first.get(id).budgets.length, 1)
  await first.close()
  const reloaded = new OpenCodeStatus(path)
  await reloaded.open([id])
  assert.equal(reloaded.get(id).go.rolling.percent, 42)
  assert.equal(reloaded.get(id).cached, true)
  reloaded.clear(id)
  assert.equal(reloaded.get(id).status, 'unavailable')
  await reloaded.close()
  first.clear(id)
  await first.close()
})
test('an unsubscribed or workspace-less account reports usage as unavailable, never failed', async () => {
  const status = new OpenCodeStatus()
  await status.refresh(id, async () => ({ go: null, goUnavailable: 'not-subscribed', budgets: parseBudgets(budgetsPayload) }))
  assert.equal(status.get(id).status, 'ready')
  assert.equal(status.get(id).go, null)
  assert.equal(status.get(id).goUnavailable, 'not-subscribed')
  assert.equal(status.get(id).budgets.length, 1)
  await status.refresh(id, async () => ({ go: null, goUnavailable: 'no-workspace', budgets: null }))
  assert.equal(status.get(id).status, 'ready')
  assert.equal(status.get(id).goUnavailable, 'no-workspace')
  await status.close()
})
test('concurrent refreshes share one official query', async () => {
  const status = new OpenCodeStatus()
  let release, calls = 0
  const gate = new Promise(resolve => { release = resolve })
  const load = async () => { calls += 1; await gate; return { go: parseGoUsage(usagePayload), budgets: null } }
  const first = status.refresh(id, load), second = status.refresh(id, load)
  assert.equal(calls, 1)
  assert.equal(status.get(id).refreshing, true)
  release()
  await Promise.all([first, second])
  assert.equal(status.get(id).refreshing, false)
  assert.equal(status.get(id).go.rolling.percent, 42)
  await status.close()
})
test('a late quota response cannot restore a cleared account or block a new query', async () => {
  const status = new OpenCodeStatus()
  let release, calls = 0
  const gate = new Promise(resolve => { release = resolve })
  const stale = status.refresh(id, async () => { calls += 1; await gate; return { go: parseGoUsage(usagePayload), budgets: null } })
  status.clear(id)
  const fresh = status.refresh(id, async () => { calls += 1; return { go: parseGoUsage(usagePayload), budgets: null } })
  assert.equal(calls, 2, 'a cleared account must not reuse the stale in-flight query')
  release()
  await Promise.all([stale, fresh])
  assert.equal(status.get(id).status, 'ready')
  assert.equal(status.get(id).go.rolling.percent, 42)
  status.clear(id)
  assert.equal(status.get(id).status, 'unavailable')
  await status.close()
})
