import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, stat, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DeepSeekManager } from '../lib/host/deepseek.js'
import { deepseekApi } from '../lib/host/deepseek-api.js'
import { fetchBalance, parseBalance } from '../lib/host/deepseek-protocol.js'
import { resolveConfig } from '../lib/config.js'
import { assertPrivateMode } from './fixtures/private-mode.mjs'

const secret = 'sk-synthetic-fixture-only-123456789'
const balance = total => ({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: total, granted_balance: '1.0000', topped_up_balance: '9.0000' }] })
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-deepseek-test-'))
  let current = balance('10.0000'), calls = 0, failure = false
  const sources = [{ label: '个人 API', provider: 'deepseek-official', secret }]
  const config = resolveConfig({ dataDirectory: root })
  const discover = async () => sources
  const request = async (url, options) => {
    calls++
    assert.equal(url, 'https://api.deepseek.com/user/balance')
    assert.equal(options.redirect, 'error'); assert.ok(sources.some(source => options.headers.authorization === 'Bearer ' + source.secret))
    if (failure) throw new Error('private secret:' + secret)
    return Response.json(current)
  }
  const manager = new DeepSeekManager(config, discover, request)
  await manager.open(); await manager.refreshAll()
  t.after(async () => { await manager.close(); await rm(root, { recursive: true, force: true }) })
  return { manager, root, sources, config, discover, request, calls: () => calls,
    fail: () => { failure = true }, amount: value => { current = balance(value) } }
}
test('official API preserves decimal precision, currency and wallet availability', async () => {
  assert.equal(parseBalance(balance('10.123456789012345678')).wallets[0].total, '10.123456789012345678')
  assert.throws(() => parseBalance({ ...balance('1'), is_available: 'true' }))
  assert.throws(() => parseBalance(balance('NaN')))
  assert.throws(() => parseBalance({ is_available: true, balance_infos: [{ currency: 'other' }] }))
  await assert.rejects(fetchBalance(secret, 1, undefined, async () => new Response('private upstream error', { status: 401 })), /拒绝/)
})
test('DSH Keys are discovered without copying secrets and duplicate routes share one wallet history', async t => {
  const { manager, root, sources } = await setup(t)
  const entry = manager.snapshot().keys[0]
  assert.equal(entry.status, 'ready'); assert.equal(entry.wallets[0].total, '10.0000')
  assert.ok(!JSON.stringify(manager.snapshot()).includes(secret))
  assert.ok(!JSON.stringify(manager.snapshot()).includes('fingerprint'))
  const path = join(root, 'deepseek')
  await assertPrivateMode(path, 0o700)
  await assert.rejects(stat(join(path, 'keys')), { code: 'ENOENT' })
  await assertPrivateMode(join(path, 'balances.json'), 0o600)
  assert.ok(!(await readFile(join(path, 'balances.json'), 'utf8')).includes(secret))
  sources.push({ label: '相同 Key', provider: 'deepseek', secret })
  await manager.sync()
  assert.equal(manager.snapshot().keys.length, 1)
  assert.equal(manager.snapshot().keys[0].sources.length, 2)
  sources[0].label = '新名称'; await manager.sync()
  assert.equal(manager.snapshot().keys[0].label, '新名称')
  sources.length = 0; await manager.poll()
  assert.equal(manager.snapshot().keys.length, 0)
  await assert.rejects(manager.refresh(entry.id))
  assert.ok((await readFile(join(path, 'balances.json'), 'utf8')).includes(entry.id), 'removing host configuration retains history')
})
test('automatic cache, concurrent refresh and failed queries preserve genuine observations', async t => {
  const state = await setup(t)
  const id = state.manager.snapshot().keys[0].id, first = state.calls()
  await state.manager.poll(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(state.calls(), first, 'hourly automatic refresh must not query on every UI poll')
  state.amount('8.5')
  await Promise.all([state.manager.refresh(id), state.manager.refresh(id), state.manager.refresh(id)])
  assert.equal(state.calls(), first + 1)
  assert.equal(state.manager.snapshot().keys[0].history.length, 2)
  state.fail(); await state.manager.refresh(id)
  const row = state.manager.snapshot().keys[0]
  assert.equal(row.status, 'failed'); assert.equal(row.wallets[0].total, '8.5')
  assert.equal(row.history.length, 2, 'a failed query is not a zero balance sample')
  assert.ok(!JSON.stringify(row).includes(secret))
})
test('balance mutations permit only refresh while retaining Origin and ID boundaries', async t => {
  const { manager } = await setup(t)
  const call = (body, origin = 'http://localhost') => deepseekApi(manager, new Request('http://dsh.internal/api/fndsh-accounts/deepseek', {
    method: 'POST', headers: { host: 'localhost', origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
  }))
  assert.equal((await call({ action: 'create', label: '测试', apiKey: secret }, 'https://other.invalid')).status, 403)
  assert.equal((await call({ action: 'refresh', id: '../escape' })).status, 400)
  for (const action of ['create', 'rename', 'remove']) assert.equal((await call({ action, label: '测试', apiKey: secret })).status, 400)
  assert.equal((await call({ action: 'refresh-all' })).status, 200)
  const response = await deepseekApi(manager, new Request('http://localhost/api/fndsh-accounts/deepseek'))
  assert.ok(!(await response.text()).includes(secret)); assert.equal(response.headers.get('cache-control'), 'no-store')
})
test('key changes isolate histories and reattaching a Key preserves its baseline and old private files', async t => {
  const state = await setup(t), previous = state.manager.snapshot().keys[0]
  const directory = join(state.root, 'deepseek', 'keys'), file = join(directory, previous.id + '.key')
  await mkdir(directory, { mode: 0o700 }); await writeFile(file, secret, { mode: 0o600 })
  state.sources[0].secret = 'sk-synthetic-new-account-987654321'
  await state.manager.sync(); await state.manager.refreshAll()
  assert.notEqual(state.manager.snapshot().keys[0].id, previous.id)
  assert.equal(state.manager.snapshot().keys[0].history.length, 1)
  state.sources[0].secret = secret
  await state.manager.sync()
  assert.equal(state.manager.snapshot().keys[0].id, previous.id)
  assert.equal(state.manager.snapshot().keys[0].history.length, previous.history.length)
  assert.equal(await readFile(file, 'utf8'), secret)
  await state.manager.close()
  const reopened = new DeepSeekManager(state.config, state.discover, state.request)
  t.after(() => reopened.close())
  await reopened.open(); await reopened.refreshAll()
  assert.equal(reopened.snapshot().keys[0].id, previous.id)
  assert.equal(await readFile(file, 'utf8'), secret)
})
test('discovery errors hide stale bindings and never leak credential errors', async t => {
  const { config, root } = await setup(t)
  const manager = new DeepSeekManager(config, async () => { throw new Error(secret) })
  t.after(() => manager.close())
  await manager.open()
  assert.deepEqual(manager.snapshot().keys, [])
  assert.match(manager.snapshot().sourceError, /DSH/)
  assert.ok(!JSON.stringify(manager.snapshot()).includes(secret))
  assert.ok((await readFile(join(root, 'deepseek', 'balances.json'), 'utf8')).includes('fingerprint'))
})
