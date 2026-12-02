import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { AccountManager } from '../lib/host/accounts.js'
import { accountApi } from '../lib/host/api.js'
import { resolveConfig } from '../lib/config.js'
import { AccountStore, accountId } from '../lib/host/store.js'
import { FakeRpc, until } from './fixtures/accounts.mjs'
import { assertPrivateMode } from './fixtures/private-mode.mjs'
import { SettingsStore } from '../lib/host/settings.js'
async function setup(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'codex-account-test-'))
  const config = resolveConfig({ dataDirectory: root, ...options })
  const rpcs = new Map()
  const manager = new AccountManager(config, undefined, home => {
    const rpc = new FakeRpc(home); rpcs.set(basename(home), rpc); return rpc
  }, 'test')
  await manager.open()
  t.after(async () => { await manager.close(); await rm(root, { recursive: true, force: true }) })
  return { manager, root, rpcs }
}
async function signedIn(manager, rpcs, name = '隔离测试账号', expiration) {
  const account = await manager.create(name)
  await manager.login(account.id, 'device')
  await rpcs.get(account.id).authorize(expiration)
  // Wait for the login handler to finish its catalog/usage work, not only the status write.
  await until(() => {
    const value = manager.snapshot().accounts.find(item => item.id === account.id)
    return value?.status === 'signed-in' && manager.snapshot().usage[account.id]?.limits.status === 'ready'
  })
  await until(() => manager.snapshot().activeAccountId !== null)
  return account.id
}
test('background quota queries do not block model capture or model catalog refresh', async t => {
  const { manager, rpcs } = await setup(t)
  const id = await signedIn(manager, rpcs), rpc = rpcs.get(id), original = rpc.request.bind(rpc)
  await new Promise(resolve => setImmediate(resolve))
  let release, entered
  const gate = new Promise(resolve => { release = resolve }), started = new Promise(resolve => { entered = resolve })
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 301000 })
  rpc.request = async (method, params) => {
    if (method === 'account/rateLimits/read' || method === 'account/usage/read') { entered(); await gate }
    return original(method, params)
  }
  try {
    manager.poll(); await started
    const value = await Promise.race([manager.capture(), new Promise((_, reject) => setTimeout(() => reject(new Error('capture blocked by quota')), 500))])
    assert.equal(value.id, id)
    assert.ok(value.models.length)
  } finally { release() }
})
test('multiple isolated accounts persist safe metadata, rename and switch without sharing credentials', async t => {
  const { manager, root, rpcs } = await setup(t)
  const a = await signedIn(manager, rpcs, '个人测试'), b = await signedIn(manager, rpcs, '工作测试')
  assert.equal(manager.snapshot().activeAccountId, a)
  const before = await manager.capture()
  await manager.rename(b, '工作测试重命名'); await manager.select(b)
  const after = await manager.capture()
  assert.equal(before.id, a); assert.equal(after.id, b); assert.notEqual(before.token, after.token)
  assert.equal(after.label, '工作测试重命名')
  const metadata = await readFile(join(root, 'accounts.json'), 'utf8')
  assert.ok(!metadata.includes(before.token)); assert.ok(!metadata.includes('refresh_token')); assert.ok(!metadata.includes('TEST-ONLY'))
  await assertPrivateMode(root, 0o700)
  await assertPrivateMode(join(root, 'accounts.json'), 0o600)
  await assertPrivateMode(join(root, a, 'auth.json'), 0o600)
  const reloaded = new AccountStore(root); await reloaded.open()
  assert.equal(reloaded.snapshot().activeAccountId, b); assert.equal(reloaded.get(b).label, '工作测试重命名')
})
test('an account added without a name uses the login email as its default name', async t => {
  const { manager, rpcs } = await setup(t)
  const account = await manager.create('')
  assert.equal(account.autoLabel, true)
  assert.match(account.label, /^Codex 账号 /)
  await manager.login(account.id, 'device')
  await rpcs.get(account.id).authorize()
  await until(() => manager.snapshot().accounts[0].status === 'signed-in')
  const signedIn = manager.snapshot().accounts[0]
  assert.equal(signedIn.label, 'fixture@example.invalid')
  assert.equal(signedIn.autoLabel, true)
  await manager.rename(account.id, '工作号')
  const renamed = manager.snapshot().accounts[0]
  assert.equal(renamed.label, '工作号')
  assert.equal(renamed.autoLabel, false)
})
test('near-expired access tokens refresh once under concurrent captures', async t => {
  const { manager, rpcs } = await setup(t)
  const id = await signedIn(manager, rpcs, undefined, Date.now() - 1000)
  const values = await Promise.all([manager.capture(), manager.capture(), manager.capture()])
  assert.equal(rpcs.get(id).refreshes, 1); assert.ok(values.every(value => value.token === values[0].token))
})
test('manual refresh forces official credentials and changes a stale subscription without losing model access', async t => {
  const { manager, rpcs } = await setup(t)
  const id = await signedIn(manager, rpcs)
  assert.equal(manager.snapshot().accounts[0].plan, 'plus')
  rpcs.get(id).serverPlan = 'free'
  await manager.refresh(id)
  const snapshot = manager.snapshot()
  assert.equal(rpcs.get(id).refreshes, 1)
  assert.equal(snapshot.accounts[0].plan, 'free')
  assert.equal(snapshot.usage[id].limits.status, 'ready')
  assert.equal(snapshot.usage[id].limits.value.buckets[0].secondary.remainingPercent, 35)
  await assert.rejects(manager.resetQuota(id, crypto.randomUUID(), 'card-' + id, false))
  const key = crypto.randomUUID()
  await manager.resetQuota(id, key, 'card-' + id, true)
  await manager.resetQuota(id, key, 'card-' + id, true)
  assert.equal(rpcs.get(id).calls.filter(call => call.method.endsWith('/consume')).length, 1)
  assert.equal(manager.snapshot().usage[id].reset.outcome, 'reset')
})
test('logout cancels captured inference and clears selection; deletion removes only its own home', async t => {
  const { manager, root, rpcs } = await setup(t)
  const a = await signedIn(manager, rpcs), b = await signedIn(manager, rpcs, '保留测试')
  const capture = await manager.capture()
  await manager.remove(a)
  assert.equal(capture.signal.aborted, true); assert.equal(manager.snapshot().activeAccountId, null)
  await assert.rejects(stat(join(root, a)), { code: 'ENOENT' })
  assert.ok((await stat(join(root, b))).isDirectory()); await assert.rejects(manager.capture())
  await manager.select(b); assert.equal((await manager.capture()).id, b)
})
test('pausing an account stops routing and polling but preserves its last quota snapshot', async t => {
  const { manager, rpcs } = await setup(t)
  const a = await signedIn(manager, rpcs), b = await signedIn(manager, rpcs, '备用账号')
  await manager.select(a)
  const lastUsage = manager.snapshot().usage[a]
  await manager.pause(a, true)
  assert.equal(manager.snapshot().accounts.find(account => account.id === a).paused, true)
  assert.equal(manager.snapshot().activeAccountId, b)
  assert.equal((await manager.capture()).id, b)
  assert.deepEqual(manager.snapshot().usage[a].limits, lastUsage.limits)
  await manager.pause(a, false)
  await manager.select(a)
  await manager.pause(a, true)
  await manager.pause(b, true)
  assert.equal(manager.snapshot().activeAccountId, null)
  await assert.rejects(manager.capture())
  await manager.pause(a, false)
  assert.equal((await manager.capture()).id, a)
})

test('pending login cancellation closes official process and ignores stale completion', async t => {
  const { manager, rpcs, root } = await setup(t)
  const { id } = await manager.create('待登录')
  await manager.login(id, 'browser')
  assert.equal(manager.snapshot().accounts[0].login.method, 'browser')
  await manager.cancel(id)
  assert.equal(rpcs.get(id).closed, true); assert.equal(manager.snapshot().accounts[0].status, 'signed-out')
  const reloaded = new AccountStore(root); await reloaded.open(); assert.equal(reloaded.get(id).login, null)
  assert.ok(!(await readFile(join(root, 'accounts.json'), 'utf8')).includes('authUrl'))
})
test('API enforces backend validation, Origin, content type, size and secret-free snapshots', async t => {
  const { manager, rpcs } = await setup(t, { maxAccounts: 1 })
  const id = await signedIn(manager, rpcs)
  const call = (body, headers = {}) => accountApi(manager, new Request('http://localhost/api/fndsh-accounts/accounts', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  }))
  assert.equal((await call({ action: 'select', id: '../escape' })).status, 400)
  assert.equal((await call({ action: 'create', label: 'another' })).status, 400)
  assert.equal((await call({ action: 'rename', id, label: '\n' })).status, 400)
  assert.equal((await call({ action: 'remove', id }, { origin: 'https://evil.invalid' })).status, 403)
  assert.equal((await call({ action: 'remove', id }, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await call({ action: 'create', label: 'x'.repeat(5000) })).status, 413)
  const response = await accountApi(manager, new Request('http://localhost/api/fndsh-accounts/accounts'))
  const text = await response.text(); assert.ok(!text.includes('access_token')); assert.ok(!text.includes('synthetic-refresh'))
  assert.equal(JSON.parse(text).accounts[0].id, id); assert.equal(response.headers.get('cache-control'), 'no-store')
  const bridged = new Request('http://dsh.internal/api/fndsh-accounts/accounts', {
    method: 'POST', headers: { host: '127.0.0.1:3456', origin: 'https://127.0.0.1:3456', 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'rename', id, label: '可信 Host 测试' }),
  })
  assert.equal((await accountApi(manager, bridged)).status, 200)
  assert.equal((await call({ action: 'remove', id }, { 'sec-fetch-site': 'cross-site' })).status, 403)
})
test('backend refuses invalid IDs, settings, sign-in method and unsigned account selection', async t => {
  for (const id of ['../a', '', '-option', '00000000-0000-0000-0000-000000000000']) assert.throws(() => accountId(id))
  for (const config of [{ provider: '' }, { maxAccounts: 0 }, { rpcTimeoutSeconds: -1 }, { dataDirectory: 'relative' }, { modelCacheSeconds: NaN }]) assert.throws(() => resolveConfig(config))
  const { manager } = await setup(t)
  const account = await manager.create('未登录')
  await assert.rejects(manager.select(account.id)); await assert.rejects(manager.login(account.id, 'invalid'))
  assert.deepEqual(await manager.models(), [])
})

test('model settings are account-scoped, validated, persisted privately and captured without mutable sharing', async t => {
  const { manager, root, rpcs } = await setup(t)
  const a = await signedIn(manager, rpcs, 'A'), b = await signedIn(manager, rpcs, 'B')
  const settings = { reasoningEffort: 'ultra', serviceTier: 'priority', reasoningSummary: 'detailed' }
  await manager.configureModel(a, 'fixture-model', settings)
  const old = await manager.capture()
  assert.equal(old.settings[0].reasoningEffort, 'ultra')
  await manager.configureModel(a, 'fixture-model', { ...settings, reasoningEffort: 'none', reasoningSummary: 'none' })
  assert.equal(old.settings[0].reasoningEffort, 'ultra', 'prepared settings stay immutable')
  await manager.select(b); assert.deepEqual((await manager.capture()).settings, [])
  const file = join(root, 'model-settings.json')
  await assertPrivateMode(file, 0o600)
  const reloaded = new SettingsStore(file); await reloaded.open()
  assert.equal(reloaded.get(a, 'fixture-model').reasoningEffort, 'none')
  const reopened = new AccountManager(resolveConfig({ dataDirectory: root }), undefined, home => new FakeRpc(home), 'test')
  await reopened.open()
  assert.equal(reopened.snapshot().settings[0].reasoningSummary, 'none')
  assert.equal(reopened.snapshot().accounts.find(item => item.id === a).status, 'signed-in')
  await reopened.close()
  for (const invalid of [
    { ...settings, reasoningEffort: 'invented' }, { ...settings, serviceTier: 'ultrafast' },
    { ...settings, reasoningSummary: 'raw-thoughts' }, { ...settings, extra: true },
  ]) await assert.rejects(manager.configureModel(a, 'fixture-model', invalid))
  await assert.rejects(manager.configureModel(a, 'not-in-catalog', settings))
  await manager.remove(a)
  assert.ok(manager.snapshot().settings.every(item => item.accountId !== a))
})
test('settings API preserves validation and authenticated same-origin boundaries', async t => {
  const { manager, rpcs } = await setup(t), id = await signedIn(manager, rpcs)
  const call = (settings, origin = 'http://localhost') => accountApi(manager, new Request('http://localhost/api/fndsh-accounts/accounts', {
    method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ action: 'settings', id, model: 'fixture-model', settings }),
  }))
  const settings = { reasoningEffort: 'none', serviceTier: 'priority', reasoningSummary: 'none' }
  const response = await call(settings)
  assert.equal(response.status, 200); assert.equal((await response.json()).settings[0].reasoningEffort, 'none')
  assert.equal((await call({ ...settings, serviceTier: 'unadvertised' })).status, 400)
  assert.equal((await call(settings, 'https://evil.invalid')).status, 403)
})
test('a crashed official process is dropped and rebuilt so logout and removal still work', async t => {
  const { manager, rpcs } = await setup(t)
  const id = await signedIn(manager, rpcs), crashed = rpcs.get(id)
  crashed.crash()
  // The next operation must start a fresh official process instead of reusing the dead channel.
  await manager.logout(id)
  assert.equal(manager.snapshot().accounts[0].status, 'signed-out')
  assert.notEqual(rpcs.get(id), crashed)
  await manager.login(id, 'device')
  await rpcs.get(id).authorize()
  await until(() => manager.snapshot().accounts[0].status === 'signed-in')
  await manager.remove(id)
  assert.equal(manager.snapshot().accounts.length, 0)
})
