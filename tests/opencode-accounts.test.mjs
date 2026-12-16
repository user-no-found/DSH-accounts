import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../lib/config.js'
import { opencodeApi } from '../lib/host/opencode/api.js'
import { OpenCodeAdapter } from '../lib/host/opencode/adapter.js'
import { managerFixture, officialRoutes, until, json, tokenPayload, orglessTokenPayload, identityPayload, devicePayload } from './opencode-fixtures.mjs'
test('OpenCode settings validate provider identity, server URL, client id and booleans', () => {
  const base = { dataDirectory: '/tmp/opencode-config-test' }
  const config = resolveConfig(base)
  assert.equal(config.opencodeProvider, 'opencode-go-account')
  assert.equal(config.opencodeServer, 'https://opencode.ai/console')
  assert.equal(config.opencodeIncludeFreeModels, true)
  assert.equal(config.opencodeClientId, 'opencode-cli')
  assert.equal(config.opencodeModelCacheSeconds, 60)
  for (const invalid of [{ opencodeProvider: 'Bad Name' }, { opencodeProvider: 'codex' },
    { opencodeServer: 'http://opencode.ai/console' }, { opencodeServer: 'https://u:p@opencode.ai/console' },
    { opencodeClientId: 'Bad Client' }, { opencodeIncludeFreeModels: 'yes' },
    { opencodeRefreshSeconds: 1 }, { opencodeModelCacheSeconds: -1 }, { unknownSetting: true }]) {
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
  assert.equal(snapshot.primaryAccountId, account.id)
  assert.deepEqual(snapshot.providers, [{ provider: 'opencode-go-account', accountId: account.id, label: '测试订阅' }])
  assert.equal(snapshot.accounts[0].email, 'fixture@example.invalid')
  assert.equal(snapshot.accounts[0].orgName, 'Fixture Workspace')
  assert.equal(snapshot.accounts[0].login, null)
  assert.equal(snapshot.usage[account.id].go.rolling.percent, 42)
  assert.equal(snapshot.usage[account.id].budgets.length, 1)
  assert.equal(snapshot.usageURL, 'https://opencode.ai/console/wrk_fixture/activity/overview')
  const text = JSON.stringify(snapshot)
  assert.ok(!text.includes('access-token-fixture'))
  assert.ok(!text.includes('refresh-token-fixture'))
  assert.equal(secrets.records.get(account.id).access, 'access-token-fixture')
  await manager.logout(account.id)
  assert.equal(manager.snapshot().accounts[0].status, 'signed-out')
  assert.equal(manager.snapshot().primaryAccountId, account.id)
  assert.deepEqual(manager.snapshot().providers, [])
  assert.equal(secrets.records.size, 0)
  assert.equal(manager.snapshot().usage[account.id].status, 'unavailable')
  assert.equal(manager.snapshot().modelsState, 'signed-out')
  assert.deepEqual(manager.snapshot().models, [])
})
test('an OpenCode account added without a name uses the login email after sign-in', async t => {
  const { manager } = await managerFixture(t)
  await manager.create('')
  const [account] = manager.snapshot().accounts
  assert.equal(account.autoLabel, true)
  assert.match(account.label, /^OpenCode 账号 /)
  await manager.login(account.id)
  await until(() => manager.snapshot().accounts[0].status === 'signed-in')
  assert.equal(manager.snapshot().accounts[0].label, 'fixture@example.invalid')
  assert.equal(manager.snapshot().accounts[0].autoLabel, true)
  await manager.rename(account.id, '工作号')
  assert.equal(manager.snapshot().accounts[0].label, '工作号')
  assert.equal(manager.snapshot().accounts[0].autoLabel, false)
})
test('pausing an OpenCode account removes it from routing but preserves its last quota view', async t => {
  const { manager } = await managerFixture(t)
  await manager.create('主账号'); await manager.create('备用账号')
  const [first, second] = manager.snapshot().accounts
  for (const account of [first, second]) {
    await manager.login(account.id)
    await until(() => manager.snapshot().accounts.find(value => value.id === account.id).status === 'signed-in')
  }
  const last = manager.snapshot().usage[first.id]
  await manager.pause(first.id, true)
  assert.equal(manager.snapshot().accounts.find(value => value.id === first.id).paused, true)
  assert.deepEqual(manager.snapshot().providers.map(provider => provider.accountId), [second.id])
  assert.equal(manager.providerId(first.id), 'opencode-go-account')
  assert.equal(manager.providerId(second.id), `opencode-go-account-${second.id}`)
  assert.equal(manager.accountForProvider(manager.providerId(second.id)).id, second.id)
  assert.equal((await manager.capture(second.id)).id, second.id)
  assert.deepEqual(manager.snapshot().usage[first.id], last)
  await manager.pause(second.id, true)
  assert.deepEqual(manager.snapshot().providers, [])
  await assert.rejects(manager.capture())
  await manager.pause(first.id, false)
  assert.equal((await manager.capture()).id, first.id)
})
test('each signed-in OpenCode account exposes its own model provider without switching', async t => {
  const { manager, config } = await managerFixture(t)
  await manager.create('主账号'); await manager.create('备用账号')
  const [first, second] = manager.snapshot().accounts
  for (const account of [first, second]) {
    await manager.login(account.id)
    await until(() => manager.snapshot().accounts.find(value => value.id === account.id).status === 'signed-in')
  }
  const providers = manager.snapshot().providers
  assert.deepEqual(providers.map(provider => provider.accountId), [first.id, second.id])
  assert.equal(providers[0].provider, 'opencode-go-account')
  assert.equal(providers[1].provider, `opencode-go-account-${second.id}`)
  const adapter = new OpenCodeAdapter(config, manager)
  assert.equal(adapter.providerInfo(providers[0].provider).name, 'OpenCode Go · 主账号')
  assert.equal(adapter.providerInfo(providers[1].provider).name, 'OpenCode Go · 备用账号')
  assert.equal((await adapter.listModels(providers[0].provider)).length, 2)
  assert.equal((await adapter.listModels(providers[1].provider)).length, 2)
  assert.equal(manager.accountForProvider(providers[1].provider).id, second.id)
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
  await until(() => manager.snapshot().accounts[0].status === 'signed-in' && manager.snapshot().primaryAccountId === account.id
    && manager.snapshot().usage[account.id].status === 'ready' && manager.snapshot().modelsState === 'ready')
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
test('account commands reject invalid ids and duplicate logins', async t => {
  const { manager } = await managerFixture(t, { config: { maxAccounts: 1 } })
  await manager.create('唯一账号')
  const [account] = manager.snapshot().accounts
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
test('concurrent captures rotate an expiring grant only once and keep the account signed in', async t => {
  let now = Date.now(), rotations = 0
  const handler = async call => {
    if (call.url.endsWith('/auth/device/token') && call.body?.includes('refresh_token')) {
      rotations += 1
      return { ...tokenPayload, access_token: 'access-token-rotated', refresh_token: 'refresh-token-rotated' }
    }
    return officialRoutes()(call)
  }
  const { manager, secrets } = await managerFixture(t, { handler, now: () => now })
  await manager.create('并发账号')
  const [account] = manager.snapshot().accounts
  await manager.login(account.id)
  await until(() => manager.snapshot().accounts[0].status === 'signed-in'
    && manager.snapshot().usage[account.id].status === 'ready' && manager.snapshot().modelsState === 'ready')
  now += 3_600_000
  const captures = await Promise.all([manager.capture(), manager.capture(), manager.capture()])
  assert.equal(rotations, 1)
  assert.ok(captures.every(capture => capture.token === 'access-token-rotated'))
  assert.equal(manager.snapshot().accounts[0].status, 'signed-in')
  assert.equal(secrets.records.get(account.id).access, 'access-token-rotated')
})
test('cancelling during the identity exchange cannot revive the account or store credentials', async t => {
  let releaseIdentity
  const identityGate = new Promise(resolve => { releaseIdentity = resolve })
  let identityStarted = false
  const handler = call => {
    if (call.url.endsWith('/api/user')) { identityStarted = true; return identityGate.then(() => identityPayload.user) }
    return officialRoutes()(call)
  }
  const { manager, secrets } = await managerFixture(t, { handler })
  await manager.create('取消账号')
  const [account] = manager.snapshot().accounts
  await manager.login(account.id)
  await until(() => identityStarted)
  await manager.cancel(account.id)
  assert.equal(manager.snapshot().accounts[0].status, 'signed-out')
  releaseIdentity()
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(manager.snapshot().accounts[0].status, 'signed-out')
  assert.equal(manager.snapshot().accounts[0].email, null)
  assert.equal(secrets.records.size, 0)
})
test('logging out during the identity exchange cannot write credentials back', async t => {
  let releaseIdentity
  const identityGate = new Promise(resolve => { releaseIdentity = resolve })
  let identityStarted = false
  const handler = call => {
    if (call.url.endsWith('/api/user')) { identityStarted = true; return identityGate.then(() => identityPayload.user) }
    return officialRoutes()(call)
  }
  const { manager, secrets } = await managerFixture(t, { handler })
  await manager.create('退出账号')
  const [account] = manager.snapshot().accounts
  await manager.login(account.id)
  await until(() => identityStarted)
  await manager.logout(account.id)
  releaseIdentity()
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(manager.snapshot().accounts[0].status, 'signed-out')
  assert.equal(manager.snapshot().accounts[0].email, null)
  assert.deepEqual(manager.snapshot().providers, [])
  assert.equal(secrets.records.size, 0)
})
test('cancelling while the device code is requested still ends the pending login', async t => {
  let releaseCode
  const codeGate = new Promise(resolve => { releaseCode = resolve })
  const handler = call => call.url.endsWith('/auth/device/code') ? codeGate.then(() => devicePayload) : officialRoutes()(call)
  const { manager, secrets } = await managerFixture(t, { handler })
  await manager.create('提前取消')
  const [account] = manager.snapshot().accounts
  const starting = manager.login(account.id)
  await until(() => manager.snapshot().accounts[0].status === 'pending')
  const cancelling = manager.cancel(account.id)
  releaseCode()
  await Promise.all([starting, cancelling])
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(manager.snapshot().accounts[0].status, 'signed-out')
  assert.equal(manager.snapshot().accounts[0].login, null)
  assert.equal(secrets.records.size, 0)
})
test('manual refresh reports official failures instead of hiding them', async t => {
  const { manager } = await managerFixture(t, { handler: call => call.url.endsWith('/zen/go/v1/usage')
    ? json({ error: 'synthetic upstream failure' }, 500) : officialRoutes()(call) })
  await manager.create('失败账号')
  const [account] = manager.snapshot().accounts
  await manager.login(account.id)
  await until(() => manager.snapshot().accounts[0].status === 'signed-in')
  await assert.rejects(manager.refreshUsage(account.id), /官方额度查询失败/)
  const call = body => opencodeApi(manager, new Request('http://localhost/api/fndsh-accounts/opencode', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  const response = await call({ action: 'refresh', id: account.id })
  assert.equal(response.status, 400)
  assert.match((await response.json()).error, /官方额度查询失败/)
})

test('a Console without a config document keeps the complete official catalog', async t => {
  const { manager } = await managerFixture(t, { handler: call => call.url.endsWith('/api/v2/config')
    ? json({}, 404) : officialRoutes()(call) })
  await manager.create('无配置账号')
  const [account] = manager.snapshot().accounts
  await manager.login(account.id)
  await until(() => manager.snapshot().accounts[0].status === 'signed-in' && manager.snapshot().modelsState === 'ready')
  const snapshot = manager.snapshot()
  assert.deepEqual(snapshot.models.map(model => model.id),
    ['fixture-chat', 'fixture-reasoning', 'fixture-claude', 'fixture-gemini'])
  assert.equal(snapshot.modelsError, null)
  assert.equal(snapshot.modelsErrorURL, null)
  // The full catalog still reaches the native selector.
  assert.equal((await manager.models()).length, 4)
})

test('a personal account without a workspace signs in and reports Go as unavailable', async t => {
  const { manager, secrets, calls } = await managerFixture(t, { handler: call => {
    if (call.url.endsWith('/api/orgs')) return []
    if (call.url.endsWith('/auth/device/token')) return orglessTokenPayload
    if (call.url.endsWith('/api/v2/config')) return json({}, 404)
    return officialRoutes()(call)
  } })
  await manager.create('无 workspace 账号')
  const [account] = manager.snapshot().accounts
  await manager.login(account.id)
  await until(() => manager.snapshot().accounts[0].status === 'signed-in' && manager.snapshot().modelsState === 'ready')
  const snapshot = manager.snapshot()
  assert.equal(snapshot.accounts[0].orgName, null)
  assert.equal(secrets.records.get(account.id).orgID, null)
  assert.equal(snapshot.usage[account.id].status, 'ready')
  assert.equal(snapshot.usage[account.id].goUnavailable, 'no-workspace')
  assert.equal(snapshot.usageURL, null)
  assert.equal(snapshot.usage[account.id].budgets, null)
  // No workspace means neither official usage endpoint is queried.
  assert.equal(calls.some(call => call.url.endsWith('/zen/go/v1/usage')), false)
  assert.equal(calls.some(call => call.url.endsWith('/api/policies/current-budgets')), false)
})

test('a Console SSO requirement shows the official entry point without signing the account out', async t => {
  const { manager } = await managerFixture(t, { handler: call => call.url.endsWith('/api/v2/config')
    ? json({ _tag: 'SsoRequired', orgId: 'wrk_fixture', connectionId: 'conn-fixture' }, 403) : officialRoutes()(call) })
  await manager.create('SSO 账号')
  const [account] = manager.snapshot().accounts
  await manager.login(account.id)
  await until(() => manager.snapshot().accounts[0].status === 'signed-in' && manager.snapshot().modelsState === 'failed')
  const snapshot = manager.snapshot()
  assert.equal(snapshot.accounts[0].status, 'signed-in')
  assert.match(snapshot.modelsError, /SSO/)
  assert.equal(snapshot.modelsErrorURL,
    'https://opencode.ai/console/auth/sso/conn-fixture/start?redirectTo=%2Fconsole%2F')
})

test('one combined deadline covers the Go allowance and Console budgets together', async t => {
  const signals = []
  const handler = call => {
    if (call.url.endsWith('/zen/go/v1/usage') || call.url.endsWith('/api/policies/current-budgets')) {
      signals.push(call.signal)
      return new Promise((_, reject) => call.signal?.addEventListener('abort',
        () => reject(new Error('synthetic abort')), { once: true }))
    }
    return officialRoutes()(call)
  }
  const { manager } = await managerFixture(t, { handler, usageTimeoutMs: 40 })
  await manager.create('超时账号')
  const [account] = manager.snapshot().accounts
  await manager.login(account.id)
  await until(() => manager.snapshot().accounts[0].status === 'signed-in'
    && manager.snapshot().usage[account.id].status === 'failed')
  assert.match(manager.snapshot().usage[account.id].error, /超时/)
  const [goSignal, budgetSignal] = signals.slice(-2)
  // requestJson combines the shared deadline with its own per-request timeout, so both queries carry
  // distinct composite signals that abort together from the same combined deadline.
  assert.equal(goSignal.aborted, true)
  assert.equal(budgetSignal.aborted, true)
  assert.equal(goSignal.reason?.name, 'TimeoutError')
  assert.equal(budgetSignal.reason?.name, 'TimeoutError')
  await assert.rejects(manager.refreshUsage(account.id), /超时/)
})

test('Console model defaults and variants reach the official inference request', async t => {
  const { manager, config } = await managerFixture(t)
  await manager.create('样式账号')
  const [account] = manager.snapshot().accounts
  await manager.login(account.id)
  await until(() => manager.snapshot().accounts[0].status === 'signed-in' && manager.snapshot().modelsState === 'ready')
  const overlay = manager.consoleModelOverlay('fixture-chat')
  assert.equal(overlay.settings.temperature, 0.3)
  assert.equal(overlay.headers['x-console-model'], 'chat')
  assert.deepEqual(overlay.variants.high, { body: { thinking: { type: 'enabled' } }, headers: { 'x-console-variant': 'high' } })
  let sent
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) }
    const events = [
      { id: 'completion-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture-chat',
        choices: [{ index: 0, delta: { role: 'assistant', content: 'Console defaults' }, finish_reason: null }] },
      { id: 'completion-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture-chat',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
    ]
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } })
  })
  const adapter = new OpenCodeAdapter(config, manager)
  const prepared = await adapter.prepareCall('opencode-go-account', 'fixture-chat')
  await Array.fromAsync(prepared.stream({ provider: 'opencode-go-account', model: 'fixture-chat', reasoningEffort: 'high',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Console 默认参数' }] }] }))
  assert.equal(sent.headers.get('x-console-model'), 'chat')
  assert.equal(sent.headers.get('x-console-variant'), 'high')
  assert.equal(sent.body.temperature, 0.3)
  assert.deepEqual(sent.body.thinking, { type: 'enabled' })
})
