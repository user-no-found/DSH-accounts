import assert from 'node:assert/strict'
import test from 'node:test'
import { availableGoModels, fetchAccountProviders, OpenCodeConfigError } from '../lib/host/opencode/account-config.js'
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
test('console config transport reports auth and availability failures separately', async () => {
  const ok = fakeFetch(() => ({ providers: { 'opencode-go': { models: { m: {} } } }, policies: [] }))
  const config = await fetchAccountProviders(server, 'access-token-fixture', 'wrk_fixture', ok.request)
  assert.deepEqual(config.policies, [])
  assert.equal(ok.calls[0].headers.get('authorization'), 'Bearer access-token-fixture')
  assert.equal(ok.calls[0].headers.get('x-org-id'), 'wrk_fixture')
  for (const [status, kind] of [[401, 'signed-out'], [403, 'failed'], [404, 'failed'], [500, 'failed']]) {
    const failing = fakeFetch(() => json({ error: { error: 'nope' } }, status))
    await assert.rejects(fetchAccountProviders(server, 'token', 'wrk', failing.request),
      error => error instanceof OpenCodeConfigError && error.kind === kind)
  }
  const malformed = fakeFetch(() => ({ providers: [] }))
  await assert.rejects(fetchAccountProviders(server, 'token', 'wrk', malformed.request), /格式无效/)
})
