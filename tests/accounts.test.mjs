import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AccountManager } from '../lib/host/accounts.js'
import { accountApi } from '../lib/host/api.js'
import { resolveConfig } from '../lib/config.js'
import { AccountStore, accountId } from '../lib/host/store.js'
import { FakeRpc, until } from './fixtures/accounts.mjs'
async function setup(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'codex-account-test-'))
  const config = resolveConfig({ dataDirectory: root, ...options })
  const rpcs = new Map()
  const manager = new AccountManager(config, undefined, home => {
    const rpc = new FakeRpc(home); rpcs.set(home.split('/').at(-1), rpc); return rpc
  }, 'test')
  await manager.open()
  t.after(async () => { await manager.close(); await rm(root, { recursive: true, force: true }) })
  return { manager, root, rpcs }
}
async function signedIn(manager, rpcs, name = '隔离测试账号', expiration) {
  const account = await manager.create(name)
  await manager.login(account.id, 'device')
  await rpcs.get(account.id).authorize(expiration)
  await until(() => manager.snapshot().accounts.find(value => value.id === account.id)?.status === 'signed-in')
  await until(() => manager.snapshot().activeAccountId !== null)
  return account.id
}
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
  assert.equal((await stat(root)).mode & 0o777, 0o700)
  assert.equal((await stat(join(root, 'accounts.json'))).mode & 0o777, 0o600)
  assert.equal((await stat(join(root, a, 'auth.json'))).mode & 0o777, 0o600)
  const reloaded = new AccountStore(root); await reloaded.open()
  assert.equal(reloaded.snapshot().activeAccountId, b); assert.equal(reloaded.get(b).label, '工作测试重命名')
})
test('near-expired access tokens refresh once under concurrent captures', async t => {
  const { manager, rpcs } = await setup(t)
  const id = await signedIn(manager, rpcs, undefined, Date.now() - 1000)
  const values = await Promise.all([manager.capture(), manager.capture(), manager.capture()])
  assert.equal(rpcs.get(id).refreshes, 1); assert.ok(values.every(value => value.token === values[0].token))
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
  const call = (body, headers = {}) => accountApi(manager, new Request('http://localhost/api/fndsh-codex/accounts', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  }))
  assert.equal((await call({ action: 'select', id: '../escape' })).status, 400)
  assert.equal((await call({ action: 'create', label: 'another' })).status, 400)
  assert.equal((await call({ action: 'rename', id, label: '\n' })).status, 400)
  assert.equal((await call({ action: 'remove', id }, { origin: 'https://evil.invalid' })).status, 403)
  assert.equal((await call({ action: 'remove', id }, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await call({ action: 'create', label: 'x'.repeat(5000) })).status, 413)
  const response = await accountApi(manager, new Request('http://localhost/api/fndsh-codex/accounts'))
  const text = await response.text(); assert.ok(!text.includes('access_token')); assert.ok(!text.includes('synthetic-refresh'))
  assert.equal(JSON.parse(text).accounts[0].id, id); assert.equal(response.headers.get('cache-control'), 'no-store')
  const bridged = new Request('http://dsh.internal/api/fndsh-codex/accounts', {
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
