import assert from 'node:assert/strict'
import test from 'node:test'
import { availableGoModels, consoleModelConfigs, fetchAccountProviders, OpenCodeConfigError, ssoUrl } from '../lib/host/opencode/account-config.js'
import { fakeFetch, json } from './opencode-fixtures.mjs'
const server = 'https://opencode.ai/console'
const goProvider = (models, extra = {}) => ({
  providers: { 'opencode-go': { name: 'OpenCode Go', settings: { baseURL: 'https://opencode.ai/inference/go/openai/v1' },
    ...(models === undefined ? {} : { models }), ...extra } },
  policies: [],
})
test('account config exposes only models the signed-in workspace lists', () => {
  const config = goProvider({ first: {}, second: { modelID: 'second-alias' }, hidden: { disabled: true } })
  assert.deepEqual(availableGoModels(config), { providerID: 'opencode-go', ids: ['first', 'second-alias'], denied: false })
  assert.deepEqual(availableGoModels(goProvider(undefined)), { providerID: 'opencode-go', ids: null, denied: false })
  assert.deepEqual(availableGoModels(goProvider({})), { providerID: 'opencode-go', ids: null, denied: false })
  assert.deepEqual(availableGoModels({ providers: {}, policies: [] }), { providerID: null, ids: [], denied: false })
  // A Console without a config document keeps the complete official catalog usable.
  assert.deepEqual(availableGoModels({ providers: {}, policies: [], absent: true }),
    { providerID: null, ids: null, denied: false, absent: true })
  assert.deepEqual(availableGoModels(goProvider({ broken: { modelID: 42, disabled: false } })),
    { providerID: 'opencode-go', ids: ['broken'], denied: false })
})
test('a Go gateway provider is recognized by its base URL and denied by workspace policy', () => {
  const custom = { providers: { companyGo: { settings: { baseURL: 'https://opencode.ai/inference/go/openai/v1' },
    models: { m: {} } } }, policies: [] }
  assert.deepEqual(availableGoModels(custom), { providerID: 'companyGo', ids: ['m'], denied: false })
  const denied = { ...goProvider({ m: {} }), policies: [{ action: 'provider.use', resource: '*', effect: 'deny' },
    { action: 'provider.use', resource: 'companyGo', effect: 'allow' },
    { action: 'provider.use', resource: 'opencode-*', effect: 'deny' }] }
  assert.deepEqual(availableGoModels(denied), { providerID: 'opencode-go', ids: [], denied: true })
  const allowed = { ...goProvider({ m: {} }), policies: [{ action: 'provider.use', resource: 'opencode-*', effect: 'deny' },
    { action: 'provider.use', resource: 'opencode-go', effect: 'allow' }] }
  assert.deepEqual(availableGoModels(allowed), { providerID: 'opencode-go', ids: ['m'], denied: false })
  assert.throws(() => availableGoModels(goProvider('not-an-object')))
})
test('console config transport treats 404 as no config, reuses SSO instructions and separates auth failures', async () => {
  const ok = fakeFetch(() => ({ providers: { 'opencode-go': { models: { m: {} } } }, policies: [] }))
  const config = await fetchAccountProviders(server, 'access-token-fixture', 'wrk_fixture', ok.request)
  assert.deepEqual(config.policies, [])
  assert.equal(ok.calls[0].headers.get('authorization'), 'Bearer access-token-fixture')
  assert.equal(ok.calls[0].headers.get('x-org-id'), 'wrk_fixture')
  // An org-less personal account sends no workspace header.
  assert.equal((await fetchAccountProviders(server, 'token', null, ok.request)).providers['opencode-go'] !== undefined, true)
  assert.equal(ok.calls.at(-1).headers.get('x-org-id'), null)
  // 404 is a normal "no Console document" answer, not a failed connection.
  const absent = fakeFetch(() => json({}, 404))
  assert.deepEqual(await fetchAccountProviders(server, 'token', 'wrk', absent.request),
    { providers: {}, policies: [], absent: true })
  // SSO-required 403 carries the official entry point so the panel can offer it.
  const sso = fakeFetch(() => json({ _tag: 'SsoRequired', orgId: 'org', connectionId: 'conn/../x' }, 403))
  await assert.rejects(fetchAccountProviders(server, 'token', 'wrk', sso.request), error => error instanceof OpenCodeConfigError
    && error.kind === 'sso' && error.url === ssoUrl(server, 'conn/../x') && error.url.includes('/auth/sso/conn%2F..%2Fx/start?redirectTo='))
  assert.equal(ssoUrl(server, 'connection-fixture'),
    'https://opencode.ai/console/auth/sso/connection-fixture/start?redirectTo=%2Fconsole%2F')
  // A 403 without the SSO tag, and other failures, stay generic.
  for (const [status, kind] of [[401, 'signed-out'], [403, 'failed'], [500, 'failed']]) {
    const failing = fakeFetch(() => json({ error: { error: 'nope' } }, status))
    await assert.rejects(fetchAccountProviders(server, 'token', 'wrk', failing.request),
      error => error instanceof OpenCodeConfigError && error.kind === kind)
  }
  const malformed = fakeFetch(() => ({ providers: [] }))
  await assert.rejects(fetchAccountProviders(server, 'token', 'wrk', malformed.request), /格式无效/)
})

test('Console model settings, headers, body and named variants become request defaults', () => {
  const providers = { providers: { 'opencode-go': {
    settings: { baseURL: 'https://opencode.ai/inference/go/openai/v1' }, headers: { 'x-provider': 'p' },
    models: { chat: { modelID: 'fixture-chat', settings: { temperature: 0.4 }, headers: { 'x-model': 'm' },
      body: { top_k: 5 }, variants: [
        { id: 'high', settings: { temperature: 0.2 }, headers: { 'x-variant': 'h' }, body: { thinking: { type: 'enabled' } } },
        { id: 'none', body: { thinking: { type: 'disabled' } } },
        { id: 'bad id!' },
      ] } } } }, policies: [] }
  const models = consoleModelConfigs(providers)
  const chat = models['fixture-chat']
  assert.equal(chat.settings.temperature, 0.4)
  assert.equal(chat.headers['x-provider'], 'p')
  assert.equal(chat.headers['x-model'], 'm')
  assert.deepEqual(chat.body, { top_k: 5 })
  assert.deepEqual(chat.variants.high, { settings: { temperature: 0.2 }, headers: { 'x-variant': 'h' },
    body: { thinking: { type: 'enabled' } } })
  assert.deepEqual(chat.variants.none.body, { thinking: { type: 'disabled' } })
  assert.deepEqual(Object.keys(chat.variants).sort(), ['high', 'none'])
  // A Console 404 or garbage model entry yields no defaults instead of failing the catalog.
  assert.deepEqual(consoleModelConfigs({ providers: {}, policies: [], absent: true }), {})
  assert.deepEqual(consoleModelConfigs({ providers: { broken: { models: 'x' } }, policies: [] }), {})
})
