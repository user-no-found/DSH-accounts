import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchModels, parseModels } from '../lib/host/catalog.js'
import { model } from './fixtures/accounts.mjs'
test('official catalog pagination deduplicates models and preserves live IDs/efforts/modalities', async () => {
  const calls = []
  const rpc = { request: async (method, params) => {
    calls.push(params.cursor)
    return params.cursor === null ? { data: [model], nextCursor: 'next' } : {
      data: [model, { ...model, model: 'future-model', displayName: 'Future', supportedReasoningEfforts: [{ reasoningEffort: 'max' }] }], nextCursor: null }
  } }
  const models = await fetchModels(rpc)
  assert.deepEqual(calls, [null, 'next']); assert.deepEqual(models.map(value => value.id), ['fixture-model', 'future-model'])
  assert.deepEqual(models[1].efforts, ['max']); assert.deepEqual(models[0].input, ['text', 'image'])
  assert.equal(models[0].serviceTiers[0].id, 'priority')
  assert.equal(models[0].defaultEffort, 'low')
})
test('malformed models, unsupported modality and repeated cursors fail instead of supplying invented defaults', async () => {
  for (const data of [null, { data: [null] }, { data: [{ model: 'a' }] }, { data: [{ ...model, inputModalities: ['audio'] }] }]) assert.throws(() => parseModels(data))
  await assert.rejects(fetchModels({ request: async () => ({ data: [], nextCursor: 'same' }) }), /分页/)
})
