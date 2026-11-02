import assert from 'node:assert/strict'
import test from 'node:test'
import { attributionHeaders } from '@deepseek-ai/dsh-llm'
import { resolveConfig } from '../lib/config.js'
import { OpenCodeAdapter, opencodeProfile } from '../lib/host/opencode/adapter.js'
import { parseCatalog } from '../lib/host/opencode/catalog.js'
import { modelsPayload } from './opencode-fixtures.mjs'
const config = resolveConfig({ dataDirectory: '/unused-opencode-fixture' })
const catalog = parseCatalog(modelsPayload, { includeFree: false, host: 'opencode.ai' })
const capture = () => ({ id: '11111111-1111-4111-9111-111111111111', label: '测试订阅', orgName: 'Fixture Workspace',
  token: 'secret-token-fixture', orgID: 'wrk_fixture', signal: new AbortController().signal })
function manager(overrides = {}) {
  return { activeAccount: () => capture(), models: async () => catalog, capture: async () => capture(), ...overrides }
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
  const reasoning = models.find(model => model.id === 'fixture-reasoning')
  assert.equal(reasoning.api, 'openai-responses')
  assert.equal(reasoning.thinkingLevelMap.off, 'none')
  assert.equal(reasoning.thinkingLevelMap.minimal, null)
})
test('the adapter advertises official models only while an account is active', async () => {
  const adapter = new OpenCodeAdapter(config, manager())
  assert.equal((await adapter.listModels('opencode-go-account')).length, 4)
  assert.equal(adapter.providerInfo('opencode-go-account').name, 'OpenCode Go · 测试订阅')
  const inactive = new OpenCodeAdapter(config, manager({ activeAccount: () => null }))
  assert.deepEqual(await inactive.listModels('opencode-go-account'), [])
  assert.equal(inactive.providerInfo('opencode-go-account').name, 'OpenCode Go')
  const info = await adapter.resolveModel('opencode-go-account', 'fixture-chat')
  assert.deepEqual(info.reasoning.efforts.map(value => String(value.id)), ['low', 'high'])
  await assert.rejects(adapter.resolveModel('opencode-go-account', 'missing-model'), /不属于当前账号/)
})
test('streaming sends the official wire shape, account bearer and session attribution', async t => {
  const adapter = new OpenCodeAdapter(config, manager())
  let sent
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) }
    return chatStream()
  })
  const prepared = await adapter.prepareCall('opencode-go-account', 'fixture-chat')
  const chunks = await Array.fromAsync(prepared.stream({ provider: 'opencode-go-account', model: 'fixture-chat',
    sessionId: 'ses_fixture', messages: [{ role: 'user', content: [{ type: 'text', text: 'Fixture input' }] }] }))
  assert.equal(sent.url, 'https://opencode.ai/inference/go/openai/v1/chat/completions')
  assert.equal(sent.headers.get('authorization'), 'Bearer secret-token-fixture')
  assert.equal(sent.headers.get('x-opencode-session'), 'ses_fixture')
  for (const [key, value] of Object.entries(attributionHeaders())) assert.equal(sent.headers.get(key), value)
  assert.equal(sent.body.model, 'fixture-chat')
  assert.equal(sent.body.stream, true)
  assert.equal(chunks.find(chunk => chunk.type === 'text-delta').text, 'Fixture response')
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  await Array.fromAsync(prepared.stream({ provider: 'opencode-go-account', model: 'fixture-chat',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'no session' }] }] }))
  assert.equal(sent.headers.get('x-opencode-session'), `opencode-${capture().id}`)
})
test('missing accounts fail with the sign-in error instead of borrowing another account', async () => {
  const broken = manager({ capture: async () => { throw new Error('signed out') } })
  const adapter = new OpenCodeAdapter(config, broken)
  await assert.rejects(adapter.resolveModel('opencode-go-account', 'fixture-chat'),
    error => error.code === 'ACCOUNT_SIGN_IN_REQUIRED')
})
