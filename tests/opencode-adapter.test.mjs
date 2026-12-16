import assert from 'node:assert/strict'
import test from 'node:test'
import { attributionHeaders } from '@deepseek-ai/dsh-llm'
import { resolveConfig } from '../lib/config.js'
import { OpenCodeAdapter, consoleOverlayFor, mergeRequestDefaults, opencodeProfile, opencodeStreamOptions, supportedLevels, withConsoleDefaults } from '../lib/host/opencode/adapter.js'
import { parseCatalog } from '../lib/host/opencode/catalog.js'
import { modelsPayload } from './opencode-fixtures.mjs'
const config = resolveConfig({ dataDirectory: '/unused-opencode-fixture' })
const catalog = parseCatalog(modelsPayload, { includeFree: false, host: 'opencode.ai' })
const entry = id => catalog.find(model => model.id === id)
const capture = () => ({ id: '11111111-1111-4111-9111-111111111111', label: '测试订阅', orgName: 'Fixture Workspace',
  token: 'secret-token-fixture', orgID: 'wrk_fixture', signal: new AbortController().signal })
function manager(overrides = {}) {
  const account = capture()
  return { accountForProvider: () => account, routingAccounts: () => [account],
    providerId: () => 'opencode-go-account', models: async () => catalog, capture: async () => account,
    consoleModelOverlay: () => undefined, ...overrides }
}
function chatStream() {
  const events = [
    { id: 'completion-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture-chat',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'Fixture response' }, finish_reason: null }] },
    { id: 'completion-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture-chat',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
  ]
  return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } })
}
test('OpenCode profiles map the official catalog into one pi-ai provider', () => {
  assert.equal(config.opencodeModelCacheSeconds, 60, 'the catalog cache defaults to one minute')
  const profile = opencodeProfile(config, capture(), catalog)
  assert.equal(profile.provider, 'opencode-go-account')
  assert.equal(profile.displayName, 'OpenCode Go · 测试订阅')
  const models = profile.piProvider.getModels()
  assert.deepEqual(models.map(model => model.id).sort(),
    ['fixture-chat', 'fixture-claude', 'fixture-gemini', 'fixture-reasoning'])
  const chat = models.find(model => model.id === 'fixture-chat')
  assert.equal(chat.api, 'openai-completions')
  assert.equal(chat.baseUrl, 'https://opencode.ai/inference/go/openai/v1')
  assert.equal(chat.contextWindow, 1_000_000)
  assert.equal(chat.maxTokens, 131_072)
  assert.deepEqual(chat.input, ['text', 'image'])
  assert.equal(chat.thinkingLevelMap.off, null)
  assert.equal(chat.thinkingLevelMap.low, 'low')
  assert.equal(chat.thinkingLevelMap.max, null)
  // The catalog's compatibility switches reach pi's OpenAI-completions adapter.
  assert.deepEqual(chat.compat, { requiresReasoningContentOnAssistantMessages: true, supportsReasoningEffort: true })
  assert.deepEqual(chat.cost.tiers, [{ inputTokensAbove: 200_000, input: 0.3, output: 0.6, cacheRead: 0.003, cacheWrite: 0 }])
  assert.equal(chat.headers['x-opencode-client'], 'fndsh-accounts')
  const reasoning = models.find(model => model.id === 'fixture-reasoning')
  assert.equal(reasoning.api, 'openai-responses')
  assert.equal(reasoning.thinkingLevelMap.off, 'none')
  assert.equal(reasoning.thinkingLevelMap.minimal, null)
  const claude = models.find(model => model.id === 'fixture-claude')
  assert.equal(claude.reasoning, true)
  assert.equal(claude.thinkingLevelMap.off, 'none')
  assert.equal(claude.thinkingLevelMap.high, 'high')
  assert.equal(claude.thinkingLevelMap.max, 'max')
})
test('catalog toggle and budget controls map to pi levels, defaults and token budgets', () => {
  assert.deepEqual(supportedLevels(entry('fixture-chat')), ['low', 'high'])
  assert.deepEqual(supportedLevels(entry('fixture-claude')), ['off', 'low', 'high', 'max'])
  const options = opencodeStreamOptions(entry('fixture-claude'), { sessionId: 'ses_fixture' }, 'fallback')
  assert.equal(options.sessionId, 'ses_fixture')
  assert.equal(options.thinkingBudgets.high, 32_000)
  assert.equal(options.thinkingBudgets.minimal, 1_024)
  assert.equal(options.headers['x-opencode-client'], 'fndsh-accounts')
  assert.equal(options.headers['x-opencode-session-id'], 'ses_fixture')
  assert.equal(options.identity.attribution.name, 'fndsh-accounts')
  assert.equal(options.identity.attribution.url, 'https://github.com/user-no-found/DSH-accounts')
  assert.equal(options.identity.userAgent.custom.includes('fndsh-accounts'), true)
  // Entries without a catalog budget keep pi's default thinking budgets.
  assert.equal(opencodeStreamOptions(entry('fixture-chat'), undefined, 'fallback').thinkingBudgets, undefined)
  const info = new OpenCodeAdapter(config, manager())
  return info.resolveModel('opencode-go-account', 'fixture-claude').then(model => {
    assert.equal(String(model.reasoning.defaultEffort), 'high')
    assert.deepEqual(model.reasoning.efforts.map(value => String(value.id)), ['off', 'low', 'high', 'max'])
  })
})
test('the adapter advertises official models only while an account is active', async () => {
  const adapter = new OpenCodeAdapter(config, manager())
  assert.equal((await adapter.listModels('opencode-go-account')).length, 4)
  assert.equal(adapter.providerInfo('opencode-go-account').name, 'OpenCode Go · 测试订阅')
  const inactive = new OpenCodeAdapter(config, manager({ accountForProvider: () => null }))
  assert.deepEqual(await inactive.listModels('opencode-go-account'), [])
  assert.equal(inactive.providerInfo('opencode-go-account').name, 'OpenCode Go')
  const info = await adapter.resolveModel('opencode-go-account', 'fixture-chat')
  assert.deepEqual(info.reasoning.efforts.map(value => String(value.id)), ['low', 'high'])
  await assert.rejects(adapter.resolveModel('opencode-go-account', 'missing-model'), /不属于当前账号/)
})
test('streaming sends the official wire shape, account bearer and per-session attribution', async t => {
  const adapter = new OpenCodeAdapter(config, manager())
  const sent = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) })
    return chatStream()
  })
  const prepared = await adapter.prepareCall('opencode-go-account', 'fixture-chat')
  const chunks = await Array.fromAsync(prepared.stream({ provider: 'opencode-go-account', model: 'fixture-chat',
    sessionId: 'ses_fixture', messages: [{ role: 'user', content: [{ type: 'text', text: 'Fixture input' }] }] }))
  const first = sent[0]
  assert.equal(first.url, 'https://opencode.ai/inference/go/openai/v1/chat/completions')
  assert.equal(first.headers.get('authorization'), 'Bearer secret-token-fixture')
  assert.equal(first.headers.get('x-opencode-session'), 'ses_fixture')
  assert.equal(first.headers.get('x-opencode-session-id'), 'ses_fixture')
  assert.equal(first.headers.get('x-opencode-client'), 'fndsh-accounts')
  for (const [key, value] of Object.entries(attributionHeaders())) assert.equal(first.headers.get(key), value)
  assert.equal(first.body.model, 'fixture-chat')
  assert.equal(first.body.stream, true)
  assert.equal(chunks.find(chunk => chunk.type === 'text-delta').text, 'Fixture response')
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  // Callers without a session id still get a stable conversation id that is not derived from the account.
  await Array.fromAsync(prepared.stream({ provider: 'opencode-go-account', model: 'fixture-chat',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'no session one' }] }] }))
  const fallback = sent.at(-1).headers.get('x-opencode-session')
  assert.match(fallback, /^fndsh-opencode-[0-9a-f-]{36}$/)
  assert.notEqual(fallback, `opencode-${capture().id}`)
  assert.equal(sent.at(-1).headers.get('x-opencode-session-id'), fallback)
  assert.equal(sent.at(-1).headers.get('x-opencode-client'), 'fndsh-accounts')
  await Array.fromAsync(prepared.stream({ provider: 'opencode-go-account', model: 'fixture-chat',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'no session two' }] }] }))
  assert.equal(sent.at(-1).headers.get('x-opencode-session'), fallback, 'the fallback conversation id stays stable')
})
test('missing accounts fail with the sign-in error instead of borrowing another account', async () => {
  const broken = manager({ capture: async () => { throw new Error('signed out') } })
  const adapter = new OpenCodeAdapter(config, broken)
  await assert.rejects(adapter.resolveModel('opencode-go-account', 'fixture-chat'),
    error => error.code === 'ACCOUNT_SIGN_IN_REQUIRED')
})

test('Console variants apply by thinking level as defaults, and explicit request settings win', async () => {
  const consoleModel = {
    settings: { temperature: 0.4, top_k: 5 }, headers: { 'x-console': 'model' },
    body: { metadata: { from: 'console' } },
    variants: {
      high: { settings: { temperature: 0.9, reasoningEffort: 'high' }, headers: { 'x-variant': 'high' },
        body: { thinking: { type: 'enabled' } } },
      none: { body: { thinking: { type: 'disabled' } } },
    },
  }
  const high = consoleOverlayFor(consoleModel, 'high')
  assert.equal(high.headers['x-variant'], 'high')
  assert.equal(high.settings.temperature, 0.9)
  assert.equal(consoleOverlayFor(consoleModel, 'off').body.thinking.type, 'disabled')
  assert.equal(consoleOverlayFor(consoleModel, 'low').headers['x-variant'], undefined)
  assert.equal(consoleOverlayFor(undefined, 'high'), undefined)
  // Explicit request values always win over the Console defaults.
  const merged = withConsoleDefaults({ temperature: 0.1, headers: { 'x-user': 'u' }, reasoning: 'low' }, high)
  assert.equal(merged.temperature, 0.1)
  assert.equal(merged.headers['x-user'], 'u')
  assert.equal(merged.headers['x-variant'], 'high')
  assert.equal(merged.reasoning, 'low', 'an explicit request reasoning level is not overridden')
  const payload = await merged.onPayload({ thinking: { type: 'disabled', budget_tokens: 10 },
    metadata: { from: 'request' } })
  assert.deepEqual(payload.thinking, { type: 'disabled', budget_tokens: 10 })
  assert.deepEqual(payload.metadata, { from: 'request' })
  assert.equal(payload.top_k, 5, 'other Console settings become body defaults')
  // A thinking level with no matching variant only applies the model-level overlay.
  const off = withConsoleDefaults(undefined, consoleOverlayFor(consoleModel, 'off'))
  const offPayload = await off.onPayload({})
  assert.deepEqual(offPayload.thinking, { type: 'disabled' })
  assert.deepEqual(offPayload.metadata, { from: 'console' })
  assert.deepEqual(mergeRequestDefaults({ a: { b: 1 } }, { a: { c: 2 }, d: 3 }), { a: { b: 1, c: 2 }, d: 3 })
})
