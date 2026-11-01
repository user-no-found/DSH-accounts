/** Exercise delayed responses, view reuse and lifecycle invalidation in an isolated Host. */
import assert from 'node:assert/strict'
export async function verifyCaching({ app, page, manifest, account }) {
  let calls = 0, pending = 0, maximum = 0, hold = false
  const releases = []
  const fixture = { accounts: [{ ...account, label: '缓存验证账号', status: 'signed-out', models: [] }], activeAccountId: null,
    provider: 'codex', codexVersion: 'synthetic', settings: [], usage: {} }
  const routeHandler = async route => {
    if (route.request().method() !== 'GET') { await route.continue(); return }
    calls++; pending++; maximum = Math.max(maximum, pending)
    if (hold) await new Promise(resolve => releases.push(resolve))
    else await new Promise(resolve => setTimeout(resolve, 3400))
    pending--
    await route.fulfill({ json: fixture }).catch(() => undefined)
  }
  await page.route('**/api/fndsh-accounts/accounts', routeHandler)
  try {
    assert.equal((await app.ctx.pluginManager.setBundleEnabled(manifest.name, false)).application, 'applied')
    assert.equal((await app.ctx.pluginManager.setBundleEnabled(manifest.name, true)).application, 'applied')
    await page.getByRole('button', { name: '账号与余额', exact: true }).click()
    await page.locator('.cx-overview').getByRole('heading', { name: '正在读取账号…', exact: true }).waitFor()
    assert.equal(await page.getByText('0 个账号', { exact: true }).count(), 0)
    await page.getByRole('article', { name: '缓存验证账号', exact: true }).waitFor({ timeout: 12000 })
    assert.equal(calls, 1, 'a response slower than 2.5 seconds must be accepted without overlapping polls')
    hold = true
    const navigation = page.getByRole('navigation', { name: '账号方式' })
    await navigation.getByRole('button', { name: 'DeepSeek', exact: true }).click()
    await navigation.getByRole('button', { name: 'Codex', exact: true }).click()
    await page.getByRole('article', { name: '缓存验证账号', exact: true }).waitFor({ timeout: 1000 })
    await page.waitForTimeout(3100)
    assert.equal(maximum, 1); assert.equal(calls, 2, 'a pending refresh must not erase a cached account or start another GET')
    releases.splice(0).forEach(resolve => resolve())
    await page.waitForTimeout(100)
    assert.equal((await app.ctx.pluginManager.setBundleEnabled(manifest.name, false)).application, 'applied')
    assert.equal((await app.ctx.pluginManager.setBundleEnabled(manifest.name, true)).application, 'applied')
    await page.getByRole('button', { name: '账号与余额', exact: true }).click()
    await page.locator('.cx-overview').getByRole('heading', { name: '正在读取账号…', exact: true }).waitFor()
    assert.equal(await page.getByRole('article', { name: '缓存验证账号', exact: true }).count(), 0, 'unloading the plugin invalidates its in-memory views')
    releases.splice(0).forEach(resolve => resolve())
    console.log('Delayed 3.4-second GET accepted; maximum concurrent GETs=1; cached tab return and plugin lifecycle invalidation passed')
  } finally {
    releases.splice(0).forEach(resolve => resolve())
    await page.unroute('**/api/fndsh-accounts/accounts', routeHandler)
  }
}
