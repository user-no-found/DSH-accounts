import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { FreePiManager } from '../lib/host/freepi.js'
import { freepiApi } from '../lib/host/freepi-api.js'

const DEVICE = { verification_uri: 'https://github.com/login/device', user_code: 'ABCD-EFGH', session_id: 'session-1', expires_in: 900, interval: 2 }
const STATS = { tier: 'established', remaining_credits_today: 1200, allowance_credits: 1500, credit_credits: 10,
  refill_at: '2026-11-09T00:00:00Z', prompt_tokens_today: 10, completion_tokens_today: 2 }

function clock(start = 1_000_000) {
  let value = start
  return { now: () => value, advance: ms => { value += ms } }
}

/** Fake free-pi server; `routes` overrides individual endpoints. */
function serve(log, routes = {}) {
  return async (url, init = {}) => {
    const path = new URL(url).pathname
    log.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined })
    if (routes[path]) return routes[path](init)
    if (path === '/client-version') return Response.json({ min: '0.6.2', latest: '0.6.14',
      models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }] })
    if (path === '/auth/github/device') return Response.json(DEVICE)
    if (path === '/auth/consent') return Response.json({ ok: true })
    if (path === '/auth/token') return Response.json({ token: 'jwt-token' })
    if (path === '/me/stats') return Response.json(STATS)
    return Response.json({ error: 'not found' }, { status: 404 })
  }
}

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'freepi-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('device login persists a private JWT and loads sponsored usage', async t => {
  const dir = await tempDir(t), log = [], c = clock()
  const manager = new FreePiManager({ dataDirectory: dir, fetchImpl: serve(log), now: c.now })
  await manager.open()
  const initial = await manager.view()
  assert.equal(initial.state, 'signed-out')
  assert.equal(initial.models.length, 1)
  assert.equal(initial.clientVersion, '0.6.14')
  assert.deepEqual(manager.selectableModels(), [], 'signed-out users must not get selector entries')
  assert.equal('token' in initial, false, 'snapshots never expose the JWT')

  const pending = await manager.startLogin()
  assert.equal(pending.state, 'pending')
  assert.equal(pending.login.userCode, 'ABCD-EFGH')
  assert.equal(log.find(row => row.path === '/auth/consent').body.consent_version, '4')

  c.advance(2000)
  const ready = await manager.pollLogin()
  assert.equal(ready.state, 'ready')
  assert.equal(ready.usage.remainingCreditsToday, 1200)
  assert.equal(manager.capture().token, 'jwt-token')
  assert.equal(manager.selectableModels().length, 1)
  const credentials = join(dir, 'freepi', 'credentials.json')
  assert.equal(JSON.parse(await readFile(credentials, 'utf8')).token, 'jwt-token')
  assert.equal((await stat(credentials)).mode & 0o777, 0o600)

  const out = await manager.logout()
  assert.equal(out.state, 'signed-out')
  assert.equal(manager.snapshot().usage, undefined)
  assert.deepEqual(manager.selectableModels(), [])
  assert.equal(log.some(row => row.path.startsWith('/ads')), false, 'ads are never requested')
})

test('open() does not wait for the catalog request', async t => {
  const dir = await tempDir(t), changes = []
  let release
  const gate = new Promise(resolve => { release = resolve })
  const manager = new FreePiManager({ dataDirectory: dir, changed: () => changes.push(1),
    fetchImpl: async () => { await gate; return Response.json({ latest: '0.6.15', models: [{ id: 'm', name: 'M' }] }) } })
  const started = Date.now()
  await manager.open()
  assert.ok(Date.now() - started < 1000, 'activation must not block on api.freepi.ai')
  assert.equal(manager.snapshot().models.length, 0)
  release()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(manager.snapshot().models.length, 1)
  assert.equal(manager.snapshot().clientVersion, '0.6.15')
  assert.equal(changes.length, 1, 'the native selector is told once the catalog arrives')
})

test('the device flow interval gates /auth/token polling', async t => {
  const dir = await tempDir(t), log = [], c = clock()
  const manager = new FreePiManager({ dataDirectory: dir, fetchImpl: serve(log), now: c.now })
  await manager.open()
  await manager.startLogin()
  const polls = () => log.filter(row => row.path === '/auth/token').length
  await manager.pollLogin()
  assert.equal(polls(), 0, 'polling before the interval elapses is a no-op')
  c.advance(2000)
  await manager.pollLogin()
  assert.equal(polls(), 1)
})

test('retry_after from slow_down delays the next poll', async t => {
  const dir = await tempDir(t), log = [], c = clock()
  const manager = new FreePiManager({ dataDirectory: dir, now: c.now,
    fetchImpl: serve(log, { '/auth/token': () => Response.json({ status: 'pending', retry_after: 30 }) }) })
  await manager.open()
  await manager.startLogin()
  const polls = () => log.filter(row => row.path === '/auth/token').length
  c.advance(2000)
  assert.equal((await manager.pollLogin()).state, 'pending')
  assert.equal(polls(), 1)
  c.advance(5000)
  await manager.pollLogin()
  assert.equal(polls(), 1, 'the server asked for 30 s, not the device interval')
  c.advance(30_000)
  await manager.pollLogin()
  assert.equal(polls(), 2)
})

test('a 403 consent_required ends the login with a specific message', async t => {
  const dir = await tempDir(t), log = [], c = clock()
  const manager = new FreePiManager({ dataDirectory: dir, now: c.now,
    fetchImpl: serve(log, { '/auth/token': () => Response.json({ code: 'consent_required', message: 'no consent' }, { status: 403 }) }) })
  await manager.open()
  await manager.startLogin()
  c.advance(2000)
  const snapshot = await manager.pollLogin()
  assert.equal(snapshot.state, 'error')
  assert.match(snapshot.error, /consent_required/)
  const polls = log.filter(row => row.path === '/auth/token').length
  c.advance(60_000)
  await manager.pollLogin()
  assert.equal(log.filter(row => row.path === '/auth/token').length, polls, 'a rejected session is not polled again')
})

test('a 401 from /me/stats clears the stored JWT', async t => {
  const dir = await tempDir(t)
  await mkdir(join(dir, 'freepi'), { recursive: true })
  await writeFile(join(dir, 'freepi', 'credentials.json'), JSON.stringify({ token: 'stale' }))
  const manager = new FreePiManager({ dataDirectory: dir,
    fetchImpl: serve([], { '/me/stats': () => Response.json({ error: 'unauthorized' }, { status: 401 }) }) })
  await manager.open()
  const snapshot = await manager.view()
  assert.equal(snapshot.state, 'signed-out')
  assert.equal(manager.selectableModels().length, 0)
  await assert.rejects(async () => manager.capture())
  await assert.rejects(stat(join(dir, 'freepi', 'credentials.json')), { code: 'ENOENT' })
})

test('an expired device code stops the login instead of polling forever', async t => {
  const dir = await tempDir(t), log = [], c = clock()
  const manager = new FreePiManager({ dataDirectory: dir, now: c.now,
    fetchImpl: serve(log, { '/auth/github/device': () => Response.json({ ...DEVICE, expires_in: 1 }) }) })
  await manager.open()
  await manager.startLogin()
  c.advance(2000)
  const snapshot = await manager.pollLogin()
  assert.equal(snapshot.state, 'error')
  assert.match(snapshot.error, /过期/)
  assert.equal(log.filter(row => row.path === '/auth/token').length, 0)
})

test('freePiEnabled: false exposes a disabled snapshot instead of a login API', async () => {
  const get = await freepiApi(undefined, new Request('http://local/api/fndsh-accounts/freepi'))
  assert.deepEqual(await get.json(), { state: 'disabled', models: [], clientVersion: '' })
  const post = await freepiApi(undefined, new Request('http://local/api/fndsh-accounts/freepi', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'login' }) }))
  assert.equal(post.status, 409)
})

const AD = { ad_id: 'ad-1', click_token: 'ct-1', source: 'gravity',
  creative: { headline: 'Build faster', body: 'Ship with free-pi', cta: 'Learn more', accent: '#22cc88' },
  click_url: 'https://example.com/ad', imp_url: 'https://imp.trygravity.ai/p?x=1' }

async function signedIn(t, routes, options = {}) {
  const dir = await tempDir(t), log = [], c = clock()
  const manager = new FreePiManager({ dataDirectory: dir, now: c.now, fetchImpl: serve(log, routes), ...options })
  await manager.open()
  await manager.view()
  await manager.startLogin()
  c.advance(2000)
  await manager.pollLogin()
  return { manager, log, clock: c }
}

test('a served ad is reported once with its Gravity pixel and stays visible', async t => {
  const { manager, log } = await signedIn(t, {
    '/ads/next': () => Response.json(AD), '/ads/impression': () => Response.json({ ok: true }) })
  const shown = await manager.view()
  assert.equal(shown.ad.id, 'ad-1')
  assert.equal(shown.ad.headline, 'Build faster')
  assert.equal(shown.ad.accent, '#22cc88')
  assert.equal(shown.ad.clickUrl, 'https://example.com/ad')
  assert.equal(shown.ad.source, 'gravity')
  assert.equal(log.some(row => row.path === '/ads/impression'), false, 'no impression before it is shown')

  await manager.reportAd()
  const impression = log.find(row => row.path === '/ads/impression')
  assert.deepEqual(impression.body, { ad_id: 'ad-1', click_token: 'ct-1', imp_fired: true })
  assert.ok(log.some(row => row.path === '/p'), 'the Gravity pixel is fired from the host')
  assert.equal(manager.snapshot().ad.id, 'ad-1')

  const posted = log.filter(row => row.path === '/ads/impression').length
  await manager.reportAd()
  assert.equal(log.filter(row => row.path === '/ads/impression').length, posted, 'one impression per served ad')
})

test('a new upstream ad replaces the visible card after the refresh window', async t => {
  let calls = 0
  const next = { ...AD, ad_id: 'ad-2', click_token: 'ct-2', creative: { ...AD.creative, headline: 'Fresh ad' } }
  const { manager, clock } = await signedIn(t, { '/ads/next': () => Response.json(++calls === 1 ? AD : next),
    '/ads/impression': () => Response.json({ ok: true }) })
  assert.equal((await manager.view()).ad.id, 'ad-1')
  await manager.reportAd()
  clock.advance(61_000)
  const refreshed = await manager.view()
  assert.equal(refreshed.ad.id, 'ad-2')
  assert.equal(refreshed.ad.headline, 'Fresh ad')
})

test('an empty upstream slot leaves the current ad mounted', async t => {
  let calls = 0
  const { manager, clock } = await signedIn(t, { '/ads/next': () => calls++ === 0 ? Response.json(AD) : new Response(null, { status: 204 }),
    '/ads/impression': () => Response.json({ ok: true }) })
  assert.equal((await manager.view()).ad.id, 'ad-1')
  await manager.reportAd()
  clock.advance(61_000)
  const empty = await manager.view()
  assert.equal(empty.ad.id, 'ad-1')
  assert.equal(empty.adState, 'served')
})

test('ads are never fetched before login', async t => {
  const dir = await tempDir(t), log = [], c = clock()
  const manager = new FreePiManager({ dataDirectory: dir, now: c.now,
    fetchImpl: serve(log, { '/ads/next': () => Response.json(AD) }) })
  await manager.open()
  await manager.view()
  assert.equal(log.filter(row => row.path === '/ads/next').length, 0)
})

test('freePiAds: false keeps the ad API untouched after login', async t => {
  const { manager, log } = await signedIn(t, {
    '/ads/next': () => Response.json(AD), '/ads/impression': () => Response.json({ ok: true }) }, { ads: false })
  const shown = await manager.view()
  assert.equal(shown.state, 'ready')
  assert.equal(shown.ad, undefined)
  assert.equal(shown.adState, undefined)
  assert.equal(log.filter(row => row.path.startsWith('/ads')).length, 0)
})

test('an empty or failing ad slot is surfaced as a state, not as an error', async t => {
  const empty = await signedIn(t, { '/ads/next': () => new Response(null, { status: 204 }) })
  assert.equal((await empty.manager.view()).adState, 'empty')
  const failed = await signedIn(t, { '/ads/next': () => new Response('boom', { status: 500 }) })
  assert.equal((await failed.manager.view()).adState, 'error')
})

test('a non-Gravity imp_url is never requested and imp_fired stays off', async t => {
  const ad = { ...AD, source: 'own', imp_url: 'https://evil.example/px?x=1' }
  const { manager, log } = await signedIn(t, {
    '/ads/next': () => Response.json(ad), '/ads/impression': () => Response.json({ ok: true }) })
  await manager.view()
  await manager.reportAd()
  assert.equal(log.some(row => row.path === '/px'), false, 'only trygravity hosts get the pixel')
  assert.deepEqual(log.find(row => row.path === '/ads/impression').body, { ad_id: 'ad-1', click_token: 'ct-1' })
})

test('an invalid accent falls back to the default colour', async t => {
  const ad = { ...AD, creative: { ...AD.creative, accent: 'url(https://evil.example)' } }
  const { manager } = await signedIn(t, { '/ads/next': () => Response.json(ad) })
  const shown = await manager.view()
  assert.equal(shown.ad.accent, '#4a90d9')
})
