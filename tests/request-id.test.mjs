import assert from 'node:assert/strict'
import test from 'node:test'
import { requestId } from '../lib/shared/request-id.js'

test('request ids prefer randomUUID and fall back to a valid v4 UUID', () => {
  assert.equal(requestId({ randomUUID: () => 'fixture-id' }), 'fixture-id')
  const id = requestId({ getRandomValues: bytes => bytes })
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(id, '00000000-0000-4000-8000-000000000000')
  assert.throws(() => requestId({}), /安全随机数/)
})
