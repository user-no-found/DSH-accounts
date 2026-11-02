import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../lib/config.js'
import { opencodeApi } from '../lib/host/opencode/api.js'
import { managerFixture, officialRoutes, until, json, tokenPayload } from './opencode-fixtures.mjs'
test('OpenCode settings validate provider identity, server URL, client id and booleans', () => {
  const base = { dataDirectory: '/tmp/opencode-config-test' }
  const config = resolveConfig(base)
  assert.equal(config.opencodeProvider, 'opencode-go-account')
  assert.equal(config.opencodeServer, 'https://opencode.ai/console')
  assert.equal(config.opencodeIncludeFreeModels, false)
  assert.equal(config.opencodeClientId, 'opencode-cli')
  for (const invalid of [{ opencodeProvider: 'Bad Name' }, { opencodeProvider: 'codex' },
    { opencodeServer: 'http://opencode.ai/console' }, { opencodeServer: 'https://u:p@opencode.ai/console' },
    { opencodeClientId: 'Bad Client' }, { opencodeIncludeFreeModels: 'yes' },
    { opencodeRefreshSeconds: 1 }, { opencodeModelCacheSeconds: -1 }]) {
    assert.throws(() => resolveConfig({ ...base, ...invalid }))
  }
})
test('device sign-in stores the official grant privately and exposes only safe quota views', async t => {
  const { manager, secrets } = await managerFixture(t)
  assert.equal(manager.snapshot().modelsState, 'signed-out')
  assert.deepEqual(manager.snapshot().models, [])
  await manager.create('测试订阅')
  const [account] = manager.snapshot().accounts
  await manager.login(account.id)
  assert.equal(manager.snapshot().accounts[0].status, 'pending')
  assert.equal(manager.snapshot().accounts[0].login.userCode, 'ABCD-EFGH')
  await until(() => manager.snapshot().accounts[0].status === 'signed-in' && manager.snapshot().usage[account.id].status === 'ready'
    && manager.snapshot().modelsState === 'ready')
  const snapshot = manager.snapshot()
  assert.deepEqual(snapshot.models.map(model => model.id), ['fixture-chat', 'fixture-claude'])
  assert.equal(snapshot.activeAccountId, account.id)
  assert.equal(snapshot.accounts[0].email, 'fixture@example.invalid')
  assert.equal(snapshot.accounts[0].orgName, 'Fixture Workspace')
  assert.equal(snapshot.accounts[0].login, null)
  assert.equal(snapshot.usage[account.id].go.rolling.percent, 42)
  assert.equal(snapshot.usage[account.id].budgets.length, 1)
  const text = JSON.stringify(snapshot)
  assert.ok(!text.includes('access-token-fixture'))
  assert.ok(!text.includes('refresh-token-fixture'))
  assert.equal(secrets.records.get(account.id).access, 'access-token-fixture')
  await manager.logout(account.id)
  assert.equal(manager.snapshot().accounts[0].status, 'signed-out')
  assert.equal(manager.snapshot().activeAccountId, null)
  assert.equal(secrets.records.size, 0)
  assert.equal(manager.snapshot().usage[account.id].status, 'unavailable')
  assert.equal(manager.snapshot().modelsState, 'signed-out')
  assert.deepEqual(manager.snapshot().models, [])
})
test('expiring grants rotate through the official refresh grant without losing the account', async t => {
  let now = Date.now(), refreshed = 0
  const handler = async call => {
    if (call.url.endsWith('/auth/device/token') && call.body?.includes('refresh_token')) {
      refreshed += 1
      return { ...tokenPayload, access_token: 'access-token-rotated', refresh_token: 'refresh-token-rotated' }
    }
    return officialRoutes()(call)
  }
  const { manager, secrets } = await managerFixture(t, { handler, now: () => now })
  await manager.create('轮换账号')
  const [account] = manager.snapshot().accounts
  await manager.login(account.id)
  await until(() => manager.snapshot().accounts[0].status === 'signed-in')
  now += 3_600_000
  const capture = await manager.capture()
  assert.equal(refreshed, 1)
  assert.equal(capture.token, 'access-token-rotated')
  assert.equal(secrets.records.get(account.id).access, 'access-token-rotated')
  assert.equal(manager.snapshot().accounts[0].status, 'signed-in')
})
test('login failures and cancellation return the account to a safe signed-out state', async t => {
  const denied = await managerFixture(t, { handler: call => call.url.endsWith('/auth/device/token')
    ? json({ error: 'access_denied' }) : officialRoutes()(call) })
  await denied.manager.create('拒绝账号')
  const [deniedAccount] = denied.manager.snapshot().accounts
  await denied.manager.login(deniedAccount.id)
  await until(() => ['error', 'signed-out'].includes(denied.manager.snapshot().accounts[0].status))
  assert.equal(denied.manager.snapshot().accounts[0].status, 'error')
  assert.match(denied.manager.snapshot().accounts[0].error, /拒绝/)
  const pending = await managerFixture(t, { handler: call => call.url.endsWith('/auth/device/token')
    ? json({ error: 'authorization_pending' }) : officialRoutes()(call),
  sleep: (ms, signal) => new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, 5)
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')) }, { once: true })
  }) })
  await pending.manager.create('取消账号')
  const [pendingAccount] = pending.manager.snapshot().accounts
  await pending.manager.login(pendingAccount.id)
  assert.equal(pending.manager.snapshot().accounts[0].status, 'pending')
  await pending.manager.cancel(pendingAccount.id)
  assert.equal(pending.manager.snapshot().accounts[0].status, 'signed-out')
  assert.equal(pending.secrets.records.size, 0)
})
test('account commands reject unauthenticated selection, invalid ids and duplicate logins', async t => {
  const { manager } = await managerFixture(t, { config: { maxAccounts: 1 } })
  await manager.create('唯一账号')
  const [account] = manager.snapshot().accounts
  await assert.rejects(manager.select(account.id), /先登录/)
  await assert.rejects(manager.rename('../escape', 'x'))
  await manager.login(account.id)
  await assert.rejects(manager.login(account.id), /登录进行中/)
  await manager.cancel(account.id)
  await assert.rejects(manager.create('第二个账号'), /上限/)
})
test('the authenticated Host API keeps backend validation and never leaks credentials', async t => {
  const { manager } = await managerFixture(t)
  const call = (body, headers = {}) => opencodeApi(manager, new Request('http://localhost/api/fndsh-accounts/opencode', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }))
  assert.equal((await call({ action: 'create', label: '接口账号' })).status, 200)
  const [account] = manager.snapshot().accounts
  assert.equal((await call({ action: 'rename', id: '../escape', label: 'x' })).status, 400)
  assert.equal((await call({ action: 'login', id: account.id, method: 'browser' })).status, 400)
  assert.equal((await call({ action: 'remove', id: account.id }, { origin: 'https://evil.invalid' })).status, 403)
  assert.equal((await call({ action: 'remove', id: account.id }, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await call({ action: 'create', label: 'x'.repeat(5000) })).status, 413)
  assert.equal((await call({ action: 'unknown', id: account.id })).status, 400)
  const response = await opencodeApi(manager, new Request('http://localhost/api/fndsh-accounts/opencode'))
  const text = await response.text()
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.ok(!text.includes('access_token'))
  assert.equal(JSON.parse(text).provider, 'opencode-go-account')
  assert.equal(JSON.parse(text).accounts[0].label, '接口账号')
})
