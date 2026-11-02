import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchCatalog, modelsUrl, parseCatalog } from '../lib/host/opencode/catalog.js'
import { fakeFetch, json, modelsPayload } from './opencode-fixtures.mjs'
const options = { includeFree: false, host: 'opencode.ai' }
test('official catalog maps protocols, modalities, efforts, limits and prices', () => {
  const models = parseCatalog(modelsPayload, options)
  assert.deepEqual(models.map(model => model.id), ['fixture-chat', 'fixture-reasoning', 'fixture-claude', 'fixture-gemini'])
  const chat = models[0]
  assert.equal(chat.api, 'openai-completions')
  assert.equal(chat.baseUrl, 'https://opencode.ai/inference/go/openai/v1')
  assert.deepEqual(chat.input, ['text', 'image'])
  assert.deepEqual(chat.efforts, ['low', 'high'])
  assert.equal(chat.contextWindow, 1_000_000)
  assert.equal(chat.maxTokens, 131_072)
  assert.deepEqual(chat.cost, { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 })
  assert.equal(chat.free, false)
  assert.equal(models[1].api, 'openai-responses')
  assert.deepEqual(models[1].efforts, ['none', 'low', 'medium', 'high'])
  assert.equal(models[2].api, 'anthropic-messages')
  assert.equal(models[3].api, 'google-generative-ai')
})
test('free-tier models are filtered by default and non-chat entries skipped', () => {
  assert.ok(!parseCatalog(modelsPayload, options).some(model => model.id === 'fixture-free'))
  const included = parseCatalog(modelsPayload, { ...options, includeFree: true })
  assert.ok(included.find(model => model.id === 'fixture-free').free)
  assert.ok(!parseCatalog(modelsPayload, { ...options, includeFree: true }).some(model => model.id === 'fixture-image'))
})
test('catalog rejects malformed entries and non-official protocol hosts', () => {
  const base = modelsPayload.data[0]
  for (const data of [null, {}, { data: 'x' }, { data: [null] }, { data: [{ ...base, id: '' }] },
    { data: [{ ...base, limit: { context: 0, output: 1 } }] },
    { data: [{ ...base, modalities: { input: ['audio/wav'] } }] },
    { data: [{ ...base, capabilities: { reasoning: { effort: ['bad effort'] } } }] },
    { data: [{ ...base, api: { 'chat-completions': { base_url: 'https://evil.invalid/v1' } } }] },
    { data: [{ ...base, api: { 'chat-completions': { base_url: 'http://opencode.ai/inference' } } }] }]) {
    assert.throws(() => parseCatalog(data, options))
  }
})
test('catalog fetch reports the official HTTP status instead of inventing models', async () => {
  assert.equal(modelsUrl('https://opencode.ai/console'), 'https://opencode.ai/inference/go/v1/models')
  const { request, calls } = fakeFetch(() => modelsPayload)
  const models = await fetchCatalog('https://opencode.ai/console', false, request)
  assert.equal(models.length, 4)
  assert.equal(calls[0].url, 'https://opencode.ai/inference/go/v1/models')
  const unavailable = fakeFetch(() => json({ error: 'unavailable' }, 503))
  await assert.rejects(fetchCatalog('https://opencode.ai/console', false, unavailable.request), /HTTP 503/)
})
