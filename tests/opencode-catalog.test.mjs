import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchCatalog, modelsUrl, parseCatalog } from '../lib/host/opencode/catalog.js'
import { fakeFetch, json, modelsPayload } from './opencode-fixtures.mjs'
const options = { includeFree: false, host: 'opencode.ai' }
const model = id => parseCatalog(modelsPayload, options).find(entry => entry.id === id)
test('official catalog maps protocols, modalities, efforts, limits and prices', () => {
  const models = parseCatalog(modelsPayload, options)
  assert.deepEqual(models.map(entry => entry.id), ['fixture-chat', 'fixture-reasoning', 'fixture-claude', 'fixture-gemini'])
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
test('catalog keeps peak/off-peak multipliers, context tiers, compatibility and input bounds', () => {
  const chat = model('fixture-chat')
  assert.deepEqual(chat.costTiers, [{ inputTokensAbove: 200_000, input: 0.3, output: 0.6, cacheRead: 0.003, cacheWrite: 0 }])
  assert.deepEqual(chat.costMultipliers, [{ when: '周一、周二；UTC 01:00–04:00', factor: 2 }])
  assert.deepEqual(chat.compatibility, { reasoningField: 'reasoning_content' })
  assert.equal(chat.inputLimit, 500_000)
  const reasoning = model('fixture-reasoning')
  assert.equal(reasoning.defaultEffort, 'high')
  assert.equal(reasoning.toggle, false)
  const claude = model('fixture-claude')
  assert.equal(claude.toggle, true)
  assert.deepEqual(claude.budget, { min: null, max: 32_000 })
  assert.equal(claude.defaultEffort, 'high', 'a budget default maps to the closest pi level')
  assert.equal(claude.defaultEnabled, null)
})
test('free-tier models are filtered by default and non-chat entries skipped', () => {
  assert.ok(!parseCatalog(modelsPayload, options).some(entry => entry.id === 'fixture-free'))
  const included = parseCatalog(modelsPayload, { ...options, includeFree: true })
  assert.ok(included.find(entry => entry.id === 'fixture-free').free)
  assert.ok(!parseCatalog(modelsPayload, { ...options, includeFree: true }).some(entry => entry.id === 'fixture-image'))
})
test('catalog rejects malformed entries, reasoning controls, prices and protocol hosts', () => {
  const base = modelsPayload.data[0]
  const entry = (change, cost = {}) => ({ data: [{ ...base, ...change, cost: { ...base.cost, ...cost } }] })
  for (const data of [null, {}, { data: 'x' }, { data: [null] }, { data: [{ ...base, id: '' }] },
    entry({ limit: { context: 0, output: 1 } }),
    entry({ modalities: { input: ['audio/wav'] } }),
    entry({ capabilities: { reasoning: { effort: ['bad effort'] } } }),
    entry({ capabilities: { reasoning: { supported: true, toggle: 'yes' } } }),
    entry({ capabilities: { reasoning: { supported: true, budget: { min: 4000, max: 1000 } } } }),
    entry({ capabilities: { reasoning: { supported: true, effort: ['low'], default: { type: 'effort', value: 'max' } } } }),
    entry({ capabilities: { reasoning: { supported: true, default: { type: 'invented' } } } }),
    entry({ api: { 'chat-completions': { base_url: 'https://evil.invalid/v1' } } }),
    entry({ api: { 'chat-completions': { base_url: 'http://opencode.ai/inference' } } }),
    entry({}, { text: { input: { price: -1 } } })]) {
    assert.throws(() => parseCatalog(data, options))
  }
  // A negative or unconditioned multiplier is dropped rather than failing the whole catalog.
  const dropped = parseCatalog(entry({}, { text: { input: { price: 0.1 }, output: { price: 1 } },
    multipliers: [{ when: {}, factor: -2 }] }), options)
  assert.equal(dropped.length, 1)
  assert.deepEqual(dropped[0].costMultipliers, [])
})
test('one unreadable entry does not hide the rest of the live catalog', () => {
  const base = modelsPayload.data[0]
  const mixed = parseCatalog({ data: [base, { ...base, id: 'broken-limit', limit: { context: 1000, output: 0 } }] }, options)
  assert.deepEqual(mixed.map(entry => entry.id), ['fixture-chat'])
  // A model may advertise exactly 4 Mi tokens; the cap follows the 20 M context bound.
  const wide = parseCatalog({ data: [{ ...base, limit: { context: 4_194_304, output: 4_194_304 } }] }, options)
  assert.equal(wide[0].maxTokens, 4_194_304)
  assert.throws(() => parseCatalog({ data: [null] }, options))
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
