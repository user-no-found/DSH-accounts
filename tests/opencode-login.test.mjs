import assert from 'node:assert/strict'
import test from 'node:test'
import { consoleServer, OpenCodeAuthError, refreshTokens, signedIdentity, startDevice, waitForDevice } from '../lib/host/opencode/login.js'
import { devicePayload, fakeFetch, json, tokenPayload } from './opencode-fixtures.mjs'
const server = 'https://opencode.ai/console'
const instant = { sleep: async () => undefined }
const authorization = () => ({ deviceCode: 'device-code-fixture', userCode: 'ABCD-EFGH',
  url: 'https://opencode.ai/console/device?user_code=ABCD-EFGH', expiresAt: Date.now() + 60_000, intervalMs: 1 })
test('console address must be a credential-free HTTPS URL', () => {
  assert.equal(consoleServer('https://opencode.ai/console/'), 'https://opencode.ai/console')
  for (const value of ['http://opencode.ai/console', 'https://user:pass@opencode.ai/console',
    'https://opencode.ai/console?x=1', 'https://opencode.ai/console#x', 'not-a-url']) {
    assert.throws(() => consoleServer(value))
  }
})
test('device start parses the official payload and resolves the verification URL', async () => {
  const { request } = fakeFetch(() => devicePayload)
  const started = await startDevice(server, 'fndsh-accounts', request)
  assert.equal(started.userCode, 'ABCD-EFGH')
  assert.equal(started.url, 'https://opencode.ai/console/device?user_code=ABCD-EFGH')
  assert.ok(started.expiresAt > Date.now())
  assert.equal(started.intervalMs, 1000)
  const broken = fakeFetch(() => ({ ...devicePayload, verification_uri_complete: 'javascript:alert(1)' }))
  await assert.rejects(startDevice(server, 'fndsh-accounts', broken.request), OpenCodeAuthError)
})
test('device polling waits through pending and slow_down, then returns rotated tokens', async () => {
  let calls = 0
  const { request } = fakeFetch(() => {
    calls += 1
    if (calls === 1) return json({ error: 'authorization_pending' })
    if (calls === 2) return json({ error: 'slow_down' })
    return tokenPayload
  })
  const tokens = await waitForDevice(server, 'fndsh-accounts', authorization(), request, instant)
  assert.equal(calls, 3)
  assert.equal(tokens.access, 'access-token-fixture')
  assert.equal(tokens.refresh, 'refresh-token-fixture')
  assert.equal(tokens.orgID, 'wrk_fixture')
  assert.ok(tokens.expires > Date.now())
})
test('denied, expired and cancelled device authorizations fail without inventing tokens', async () => {
  const denied = fakeFetch(() => json({ error: 'access_denied' }))
  await assert.rejects(waitForDevice(server, 'fndsh-accounts', authorization(), denied.request, instant),
    /拒绝/)
  const expired = fakeFetch(() => json({ error: 'expired_token' }))
  await assert.rejects(waitForDevice(server, 'fndsh-accounts', authorization(), expired.request, instant),
    /过期/)
  const timed = { ...authorization(), expiresAt: Date.now() - 1 }
  await assert.rejects(waitForDevice(server, 'fndsh-accounts', timed, denied.request, instant), /超时/)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(waitForDevice(server, 'fndsh-accounts', authorization(), denied.request, instant,
    controller.signal), /取消/)
})
test('token rotation reports a revoked grant and preserves transport failures separately', async () => {
  const revoked = fakeFetch(() => json({ error: 'invalid_grant' }, 400))
  await assert.rejects(refreshTokens(server, 'fndsh-accounts', 'refresh', revoked.request, instant),
    error => error instanceof OpenCodeAuthError && error.kind === 'signed-out')
  const broken = fakeFetch(() => json({ error: 'server_unavailable' }, 503))
  await assert.rejects(refreshTokens(server, 'fndsh-accounts', 'refresh', broken.request, instant),
    error => error instanceof OpenCodeAuthError && error.kind === 'failed')
  const rotated = fakeFetch(() => tokenPayload)
  const tokens = await refreshTokens(server, 'fndsh-accounts', 'refresh', rotated.request, instant)
  assert.equal(tokens.access, 'access-token-fixture')
})
test('long-lived tokens and Console SSO/revocation responses are distinguished', async () => {
  const longLived = fakeFetch(() => json({ ...tokenPayload, expires_in: 2_592_000 }))
  const tokens = await waitForDevice(server, 'opencode-cli', authorization(), longLived.request, instant)
  assert.ok(tokens.expires > Date.now() + 2_500_000_000)
  const sso = fakeFetch(() => json({ _tag: 'SsoRequired', orgId: 'org', connectionId: 'conn' }, 403))
  await assert.rejects(waitForDevice(server, 'opencode-cli', authorization(), sso.request, instant), /SSO/)
  const revoked = fakeFetch(() => json({ _tag: 'Unauthorized' }, 401))
  await assert.rejects(waitForDevice(server, 'opencode-cli', authorization(), revoked.request, instant),
    error => error instanceof OpenCodeAuthError && error.kind === 'signed-out')
  const malformed = fakeFetch(() => json({ access_token: 'a', refresh_token: 'r', expires_in: 'soon' }))
  await assert.rejects(waitForDevice(server, 'opencode-cli', authorization(), malformed.request, instant), /expires_in=string/)
  const missing = fakeFetch(() => json({ access_token: 'a', refresh_token: 'r' }))
  await assert.rejects(waitForDevice(server, 'opencode-cli', authorization(), missing.request, instant), /expires_in=undefined/)
})
test('identity selects the workspace the grant belongs to and rejects foreign ones', async () => {
  const { request } = fakeFetch(({ url }) => new URL(url).pathname.endsWith('/api/user')
    ? { id: 'user-fixture', email: 'fixture@example.invalid' }
    : [{ id: 'wrk_other', name: 'Other' }, { id: 'wrk_fixture', name: 'Fixture' }])
  const identity = await signedIdentity(server, 'access-token-fixture', 'wrk_fixture', request)
  assert.deepEqual(identity, { email: 'fixture@example.invalid', orgID: 'wrk_fixture', orgName: 'Fixture' })
  const first = await signedIdentity(server, 'access-token-fixture', null, request)
  assert.equal(first.orgID, 'wrk_fixture')
  await assert.rejects(signedIdentity(server, 'access-token-fixture', 'wrk_missing', request), /workspace/)
  const unauthorized = fakeFetch(() => json({ error: 'unauthorized' }, 401))
  await assert.rejects(signedIdentity(server, 'token', null, unauthorized.request),
    error => error instanceof OpenCodeAuthError && error.kind === 'signed-out')
})

test('a personal account without a workspace still completes the sign-in', async () => {
  const { request } = fakeFetch(({ url }) => new URL(url).pathname.endsWith('/api/user')
    ? { id: 'user-fixture', email: 'fixture@example.invalid' } : [])
  const identity = await signedIdentity(server, 'access-token-fixture', null, request)
  assert.deepEqual(identity, { email: 'fixture@example.invalid', orgID: null, orgName: null })
  // A workspace the grant names but the account does not belong to stays an error.
  await assert.rejects(signedIdentity(server, 'access-token-fixture', 'wrk_missing', request), /workspace/)
})
