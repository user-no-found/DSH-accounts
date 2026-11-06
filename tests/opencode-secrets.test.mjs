import assert from 'node:assert/strict'
import test from 'node:test'
import { credentialKey, credentialKeyId, credentialKeyScope } from '@deepseek-ai/dsh-credentials'
import { DshOpenCodeSecrets } from '../lib/host/opencode/secrets.js'

const id = '11111111-1111-4111-9111-111111111111'
const grant = { server: 'https://opencode.ai/console', access: 'access-token-fixture', refresh: 'refresh-token-fixture',
  expires: Date.now() + 3600_000, orgID: 'wrk_fixture', orgName: 'Fixture Workspace', email: 'fixture@example.invalid' }

class FakeCredentials {
  records = new Map()
  name(key) { return `${credentialKeyScope(key)}/${credentialKeyId(key)}` }
  async readRecord(key) { return this.records.get(this.name(key)) }
  async modifyRecord(key, mutate) {
    const next = await mutate(this.records.get(this.name(key)))
    if (next === undefined) this.records.delete(this.name(key))
    else this.records.set(this.name(key), next)
    return next
  }
  async deleteRecord(key) { this.records.delete(this.name(key)) }
}

const fixture = () => {
  const credentials = new FakeCredentials()
  const ctx = { get: name => name === 'credentials' ? credentials : undefined }
  return { credentials, secrets: new DshOpenCodeSecrets(ctx) }
}

test('grants round-trip through a stable credential key without dashes or plaintext metadata', async () => {
  const { credentials, secrets } = fixture()
  await secrets.write(id, grant)
  assert.deepEqual(await secrets.read(id), grant)
  const [key] = [...credentials.records.keys()]
  assert.equal(key, 'dsh-accounts/opencode-11111111111141119111111111111111')
  assert.equal(credentialKeyId(credentialKey('dsh-accounts', 'opencode-' + id.replace(/-/g, ''))), 'opencode-11111111111141119111111111111111')
  assert.deepEqual(credentials.records.get(key), { kind: 'grant', payload: grant })
  await secrets.delete(id)
  assert.equal(await secrets.read(id), undefined)
  assert.equal(credentials.records.size, 0)
})

test('an org-less grant round-trips and an unparseable workspace invalidates it', async () => {
  const { credentials, secrets } = fixture()
  const orgless = { ...grant, orgID: null, orgName: null }
  await secrets.write(id, orgless)
  assert.deepEqual(await secrets.read(id), orgless)
  const [key] = [...credentials.records.keys()]
  for (const payload of [{ ...grant, orgID: 7 }, { ...grant, orgName: {} }]) {
    credentials.records.set(key, { kind: 'grant', payload })
    assert.equal(await secrets.read(id), undefined)
  }
})

test('malformed stored payloads are treated as signed out and a missing credential service fails loudly', async () => {
  const { credentials, secrets } = fixture()
  const key = `dsh-accounts/opencode-${id.replace(/-/g, '')}`
  for (const payload of [null, {}, { ...grant, access: '' }, { ...grant, expires: 'soon' }, { ...grant, orgID: 7 }]) {
    credentials.records.set(key, { kind: 'grant', payload })
    assert.equal(await secrets.read(id), undefined)
  }
  credentials.records.set(key, { kind: 'key', key: 'sk-should-not-be-read' })
  assert.equal(await secrets.read(id), undefined)
  const missing = new DshOpenCodeSecrets({ get: () => undefined })
  await assert.rejects(missing.read(id), /凭据服务不可用/)
  await assert.rejects(missing.write(id, grant), /凭据服务不可用/)
})
