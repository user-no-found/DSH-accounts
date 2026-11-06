import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AccountStore } from '../lib/host/store.js'
import { SettingsStore } from '../lib/host/settings.js'
import { DeepSeekStore } from '../lib/host/deepseek-store.js'
import { OpenCodeStore } from '../lib/host/opencode/store.js'
import { OpenCodeStatus } from '../lib/host/opencode/usage.js'

async function workspace(t, file) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-corrupt-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(root, { recursive: true })
  await writeFile(join(root, file), '{ this is not json', { mode: 0o600 })
  return root
}
async function backups(root) {
  return (await readdir(root)).filter(name => name.includes('.corrupt-'))
}

test('corrupt Codex metadata is quarantined and the plugin opens with empty state', async t => {
  const root = await workspace(t, 'accounts.json')
  const store = new AccountStore(root)
  await store.open()
  assert.deepEqual(store.snapshot().accounts, [])
  assert.equal(store.snapshot().activeAccountId, null)
  assert.equal((await backups(root)).length, 1)
})

test('corrupt model settings are quarantined without blocking activation', async t => {
  const root = await workspace(t, 'model-settings.json')
  const store = new SettingsStore(join(root, 'model-settings.json'))
  await store.open()
  assert.deepEqual(store.snapshot(), [])
  assert.equal((await backups(root)).length, 1)
})

test('corrupt OpenCode metadata and allowance cache are quarantined', async t => {
  const accountsRoot = await workspace(t, 'accounts.json')
  const accounts = new OpenCodeStore(accountsRoot)
  await accounts.open()
  assert.deepEqual(accounts.snapshot().accounts, [])
  assert.equal((await backups(accountsRoot)).length, 1)
  const usageRoot = await workspace(t, 'usage.json')
  const usage = new OpenCodeStatus(join(usageRoot, 'usage.json'))
  await usage.open(['11111111-1111-4111-9111-111111111111'])
  assert.equal(usage.get('11111111-1111-4111-9111-111111111111').status, 'unavailable')
  assert.equal((await backups(usageRoot)).length, 1)
  await usage.close()
})

test('structurally invalid DeepSeek data is quarantined, while bad Key entries are dropped', async t => {
  const broken = await workspace(t, 'balances.json')
  const store = new DeepSeekStore(broken)
  await store.open()
  assert.deepEqual(store.snapshot(), [])
  assert.equal((await backups(broken)).length, 1)

  const root = await mkdtemp(join(tmpdir(), 'dsh-deepseek-entries-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const id = '11111111-1111-4111-9111-111111111111'
  await writeFile(join(root, 'balances.json'), JSON.stringify({ version: 1, keys: [
    { id, label: '保留的 Key', fingerprint: 'a'.repeat(64), maskedKey: 'sk-••••1234', createdAt: 1, status: 'ready',
      error: null, checkedAt: 2, updatedAt: 2, available: true,
      wallets: [{ currency: 'CNY', total: '1.50', granted: '0.5', toppedUp: '1.00' }, { currency: 'BTC', total: 'x' }],
      history: [{ at: 3, wallets: [{ currency: 'CNY', total: '1.50', granted: '0.5', toppedUp: '1.00' }] }, { at: 'bad' }] },
    { id: 'not-a-uuid', label: '坏条目' },
    { id: '22222222-2222-4222-8222-222222222222', label: '金额损坏', fingerprint: 'b'.repeat(64), maskedKey: 'x',
      status: 'ready', wallets: [{ currency: 'CNY', total: 'not-money', granted: '0', toppedUp: '0' }], history: [] },
  ] }) + '\n', { mode: 0o600 })
  const reopened = new DeepSeekStore(root)
  await reopened.open()
  const keys = reopened.snapshot()
  // The Key entry survives with only its valid wallets/history; unreadable entries are dropped.
  assert.equal(keys.length, 2)
  const kept = keys.find(key => key.id === id)
  assert.deepEqual(kept.wallets.map(wallet => wallet.currency), ['CNY'])
  assert.equal(kept.history.length, 1)
  assert.deepEqual(keys.find(key => key.id !== id).wallets, [])
  assert.equal((await backups(root)).length, 0)
})
