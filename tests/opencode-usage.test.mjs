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
  const unsubscribed = fakeFetch(() => json({ error: 'forbidden' }, 403))
  await assert.rejects(fetchGoUsage(server, 'x', 'wrk', unsubscribed.request),
    error => error instanceof OpenCodeQuotaError && error.kind === 'not-subscribed')
  const noBudgets = fakeFetch(() => json({ error: 'forbidden' }, 403))
  assert.deepEqual(await fetchBudgets(server, 'x', 'wrk', noBudgets.request), [])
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
test('concurrent refreshes share one official query and stale commits are dropped', async () => {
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
