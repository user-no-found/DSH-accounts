import assert from 'node:assert/strict'
import test from 'node:test'
import { zstdDecompressSync } from 'node:zlib'
import { attributionHeaders } from '@deepseek-ai/dsh-llm'
import { CodexAdapter, accountProfile } from '../lib/host/adapter.js'
import { resolveConfig } from '../lib/config.js'
import { fakeToken } from './fixtures/accounts.mjs'
const config = resolveConfig({ dataDirectory: '/unused-fixture-path' })
const model = { id: 'fixture-model', name: '隔离测试模型', description: '', input: ['text', 'image'], efforts: ['low', 'high'], defaultEffort: 'low', isDefault: true }
function capture(id) { return { id, label: id, token: fakeToken(id), signal: new AbortController().signal, models: [model] } }
function fixtureResponse(tool = false) {
  const item = tool ? { id: 'fc_fixture', type: 'function_call', call_id: 'call_fixture', name: 'fixture_tool', arguments: '{"value":1}', status: 'completed' }
    : { id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Fixture response', annotations: [] }] }
  const events = [
    { type: 'response.created', response: { id: 'resp_fixture', status: 'in_progress' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, ...(tool ? { arguments: '' } : { content: [] }), status: 'in_progress' } },
    ...tool ? [{ type: 'response.function_call_arguments.delta', item_id: 'fc_fixture', output_index: 0, delta: '{"value":1}' }]
      : [{ type: 'response.content_part.added', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } },
        { type: 'response.output_text.delta', item_id: 'msg_fixture', output_index: 0, content_index: 0, delta: 'Fixture response' }],
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'resp_fixture', status: 'completed', output: [item], usage: {
      input_tokens: 100, output_tokens: 20, total_tokens: 120, input_tokens_details: { cached_tokens: 40 }, output_tokens_details: { reasoning_tokens: 5 },
    } } },
  ]
  return new Response(events.map(value => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
}
function managerFixture() {
  let active = capture('first')
  const manager = { snapshot: () => ({ accounts: [{ ...active }], activeAccountId: active.id }),
    capture: async () => active, models: async () => active.models }
  return { manager, select: id => { active = capture(id) } }
}
test('official model IDs and reasoning choices reach the public adapter without a hardcoded catalog', async () => {
  const { manager } = managerFixture()
  const adapter = new CodexAdapter(config, manager)
  assert.deepEqual((await adapter.listModels('codex')).map(value => value.id), ['fixture-model'])
  const info = await adapter.resolveModel('codex', 'fixture-model')
  assert.deepEqual(info.reasoning.efforts.map(value => String(value.id)), ['low', 'high'])
  assert.equal(accountProfile(config, capture('a')).piProvider.getModels()[0].contextWindow, config.fallbackContextWindow)
  await assert.rejects(adapter.resolveModel('codex', 'invented-model'))
})
test('prepared inference keeps the selected account, streams text, preserves attribution and disjoint usage', async t => {
  const { manager, select } = managerFixture()
  const adapter = new CodexAdapter(config, manager)
  const firstToken = (await manager.capture()).token
  const prepared = await adapter.prepareCall('codex', model.id)
  select('second')
  let sent
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const headers = new Headers(init.headers)
    const body = headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(init.body).toString() : init.body
    sent = { url: String(url), body: JSON.parse(body), headers }
    return fixtureResponse()
  })
  const chunks = await Array.fromAsync(prepared.stream({ provider: 'codex', model: model.id,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Fixture input' }] }] }))
  assert.ok(sent, JSON.stringify(chunks))
  assert.equal(sent.headers.get('authorization'), `Bearer ${firstToken}`)
  assert.equal(sent.headers.get('chatgpt-account-id'), 'fixture-first')
  for (const [key, value] of Object.entries(attributionHeaders())) assert.equal(sent.headers.get(key), value)
  assert.equal(sent.url, 'https://chatgpt.com/backend-api/codex/responses')
  assert.equal(sent.body.model, model.id); assert.equal(sent.body.stream, true); assert.equal(sent.body.store, false)
  assert.equal(chunks.find(value => value.type === 'text-delta').text, 'Fixture response')
  const usage = chunks.find(value => value.type === 'usage').usage
  assert.equal(usage.inputTokens, 60); assert.equal(usage.cacheReadTokens, 40); assert.equal(usage.outputTokens, 20); assert.equal(usage.totalTokens, 120)
  assert.equal(chunks.at(-1).reason.kind, 'stop')
})
test('function calls reach FnDSH as native tool-call blocks and malformed/truncated streams fail', async t => {
  const { manager } = managerFixture()
  const adapter = new CodexAdapter(config, manager)
  let truncated = false, done = false, lastBody
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const headers = new Headers(init.headers)
    lastBody = JSON.parse(headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(init.body).toString() : init.body)
    return truncated ? new Response('event: response.created\ndata: {"type":"response.created","response":{"id":"fixture"}}\n\n', { headers: { 'content-type': 'text/event-stream' } }) : fixtureResponse(!done)
  })
  const options = { provider: 'codex', model: model.id, messages: [{ role: 'user', content: [{ type: 'text', text: 'test' }] }],
    tools: [{ name: 'fixture_tool', description: 'test', parameters: { type: 'object', properties: { value: { type: 'number' } } } }] }
  const chunks = await Array.fromAsync(adapter.stream(options))
  const ended = chunks.find(value => value.type === 'block-end')
  assert.ok(ended, JSON.stringify(chunks))
  const block = ended.block
  assert.equal(block.type, 'tool-call'); assert.equal(block.name, 'fixture_tool'); assert.deepEqual(JSON.parse(block.arguments), { value: 1 })
  assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  done = true
  const followed = await Array.fromAsync(adapter.stream({ ...options, messages: [...options.messages,
    { id: 'fixture-assistant', role: 'assistant', source: { kind: 'model', provider: 'codex', model: model.id, replayState: chunks.at(-1).replayState }, content: [block] },
    { id: 'fixture-tool-result', role: 'tool', toolCallId: block.id, source: { kind: 'tool', callId: block.id }, content: [{ type: 'text', text: 'Fixture tool result' }] },
  ] }))
  assert.equal(followed.at(-1).reason.kind, 'stop')
  const call = lastBody.input.find(item => item.type === 'function_call')
  const result = lastBody.input.find(item => item.type === 'function_call_output')
  assert.ok(call); assert.ok(result); assert.equal(call.call_id, result.call_id)
  truncated = true
  const failure = await Array.fromAsync(adapter.stream(options))
  assert.equal(failure.at(-1).reason.kind, 'error')
})

test('every advertised effort including none and future levels reaches the wire; unsupported choices fail', async t => {
  const entry = { ...model, efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'medium' }
  const account = { ...capture('reasoning'), models: [entry], settings: [] }
  const adapter = new CodexAdapter(config, { capture: async () => account })
  let sent
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const headers = new Headers(init.headers)
    sent = JSON.parse(headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(init.body).toString() : init.body)
    return fixtureResponse()
  })
  const info = await adapter.resolveModel('codex', entry.id)
  assert.deepEqual(info.reasoning.efforts.map(value => String(value.id)), ['off', ...entry.efforts.slice(1)])
  assert.equal(info.reasoning.defaultEffort, 'medium')
  const options = { provider: 'codex', model: entry.id, messages: [{ role: 'user', content: [{ type: 'text', text: 'fixture' }] }] }
  for (const effort of entry.efforts) {
    const chunks = await Array.fromAsync(adapter.stream({ ...options, reasoningEffort: effort === 'none' ? 'off' : effort }))
    assert.equal(chunks.at(-1).reason.kind, 'stop')
    assert.equal(sent.reasoning.effort, effort)
    assert.equal(sent.service_tier, 'default')
    if (effort === 'none') assert.equal(sent.reasoning.summary, undefined)
  }
  await Array.fromAsync(adapter.stream(options)); assert.equal(sent.reasoning.effort, 'medium')
  const prepared = await adapter.prepareCall('codex', entry.id)
  assert.throws(() => prepared.stream({ ...options, reasoningEffort: 'invented' }), /不支持/)
  assert.throws(() => prepared.stream({ ...options, model: 'different' }), /不一致/)
})
test('saved per-model defaults, explicit session overrides, summary choices and Fast are request-local', async t => {
  const entry = { ...model, efforts: ['none', 'low', 'high', 'ultra'], defaultEffort: 'low', serviceTiers: [{ id: 'priority', name: 'Fast', description: '' }] }
  let account = { ...capture('settings'), models: [entry], settings: [{ accountId: 'settings', model: entry.id, reasoningEffort: 'high', serviceTier: 'priority', reasoningSummary: 'detailed' }] }
  const adapter = new CodexAdapter(config, { capture: async () => ({ ...account, models: structuredClone(account.models), settings: structuredClone(account.settings) }) })
  const options = { provider: 'codex', model: entry.id, messages: [{ role: 'user', content: [{ type: 'text', text: 'fixture' }] }] }
  let sent
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const headers = new Headers(init.headers)
    sent = JSON.parse(headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(init.body).toString() : init.body)
    return fixtureResponse()
  })
  const old = await adapter.prepareCall('codex', entry.id)
  account = { ...account, settings: [{ ...account.settings[0], reasoningEffort: 'none', serviceTier: 'default', reasoningSummary: 'none' }] }
  await Array.fromAsync(old.stream(options))
  assert.equal(sent.reasoning.effort, 'high'); assert.equal(sent.service_tier, 'priority'); assert.equal(sent.reasoning.summary, 'detailed')
  await Array.fromAsync(adapter.stream(options))
  assert.equal(sent.reasoning.effort, 'none'); assert.equal(sent.service_tier, 'default'); assert.equal(sent.reasoning.summary, undefined)
  await Array.fromAsync(adapter.stream({ ...options, reasoningEffort: 'ultra' }))
  assert.equal(sent.reasoning.effort, 'ultra'); assert.equal(sent.reasoning.summary, undefined, 'disabled summaries stay disabled with thinking enabled')
  for (const summary of ['auto', 'concise', 'detailed']) {
    account = { ...account, settings: [{ ...account.settings[0], reasoningSummary: summary }] }
    await Array.fromAsync(adapter.stream({ ...options, reasoningEffort: 'high' }))
    assert.equal(sent.reasoning.summary, summary)
  }
  account = { ...account, settings: [{ ...account.settings[0], serviceTier: 'unadvertised' }] }
  await assert.rejects(adapter.prepareCall('codex', entry.id), /不再适用/)
})
