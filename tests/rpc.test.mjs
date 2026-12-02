import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { CodexRpc, cleanEnvironment, codexPackage } from '../lib/host/rpc.js'
test('official package initializes and reports no inherited credentials in a fresh isolated home', async t => {
  const home = await mkdtemp(join(tmpdir(), 'codex-official-test-'))
  const rpc = new CodexRpc(home, 15000, 'test')
  t.after(async () => { await rpc.close(); await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) })
  assert.equal(codexPackage().version, '0.173.0')
  const result = await rpc.request('account/read', { refreshToken: false })
  assert.equal(result.account, null)
})
test('child environment strips Codex/OpenAI credentials and config but preserves ordinary deployment settings', () => {
  assert.deepEqual(cleanEnvironment('/isolated', { PATH: '/bin', OPENAI_API_KEY: 'secret', CODEX_HOME: '/real', CODEX_ACCESS_TOKEN: 'secret', CHATGPT_TOKEN: 'secret', HTTPS_PROXY: 'http://proxy' }), {
    PATH: '/bin', HTTPS_PROXY: 'http://proxy', CODEX_HOME: '/isolated',
  })
})
