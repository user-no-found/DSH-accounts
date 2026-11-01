/** Verify balance and reset UX with isolated Host storage and explicitly synthetic services. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { AccountStatus } from '../lib/host/account-status.js'

export async function verifyBalances({ app, page, manifest, account, artifacts, theme }) {
  const originalFetch = globalThis.fetch
  const key = 'sk-synthetic-browser-balance-123456789', rotatedKey = 'sk-synthetic-browser-rotation-987654321', id = account.id
  let balance = '10.00', balanceCalls = 0
  globalThis.fetch = async (input, init) => {
    if (String(input) === 'https://api.deepseek.com/user/balance') {
      balanceCalls++
      assert.ok([key, rotatedKey].some(value => init.headers.authorization === 'Bearer ' + value), 'verification never authorizes an actual API Key')
      const total = init.headers.authorization === 'Bearer ' + rotatedKey ? '500.00' : balance
      return Response.json({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: total, topped_up_balance: total, granted_balance: '0' }] })
    }
    return originalFetch(input, init)
  }
  try {
    assert.equal((await app.ctx.pluginManager.setBundleEnabled(manifest.name, false)).application, 'applied')
    await app.ctx.credentials.set('DSH_BALANCE_FIXTURE_KEY', key)
    const profile = { displayName: '余额验证 API · 合成数据', api: 'openai-completions',
      baseURL: 'https://api.deepseek.com/v1', apiKeyEnv: 'DSH_BALANCE_FIXTURE_KEY', models: [{ id: 'synthetic-balance-model' }] }
    await app.ctx.settings.update('llm-pi-ai', { providers: { 'balance-fixture': profile } })
    await app.ctx.settings.update('llm-deepseek', { apiKeyEnv: 'DSH_BALANCE_FIXTURE_KEY', models: [{ id: 'synthetic-native-balance-model' }] })
    assert.equal((await app.ctx.pluginManager.setBundleEnabled(manifest.name, true)).application, 'applied')
    await page.getByRole('button', { name: '账号与余额', exact: true }).click()
    const navigation = page.getByRole('navigation', { name: '账号方式' })
    await navigation.getByRole('button', { name: 'DeepSeek', exact: true }).click()
    assert.equal(await page.getByLabel('DeepSeek API Key', { exact: true }).count(), 0)
    assert.equal(await page.getByRole('button', { name: '添加 API Key', exact: true }).count(), 0)
    const card = page.locator('.cx-deepseek-key')
    await card.getByText('¥10.00', { exact: true }).waitFor()
    balance = '109.70'
    await card.getByRole('button', { name: '刷新余额', exact: true }).click()
    await card.getByText('¥0.30', { exact: true }).waitFor()
    await card.getByText('＋¥100.00', { exact: true }).waitFor()
    const snapshot = await page.evaluate(async () => (await fetch('api/fndsh-accounts/deepseek')).json())
    assert.ok(!JSON.stringify(snapshot).includes(key))
    assert.equal(snapshot.keys.length, 1, 'native and custom routes with the same Key share one card')
    assert.equal(snapshot.keys[0].sources.length, 2)
    assert.equal(snapshot.keys[0].today.wallets[0].spent, '0.3')
    assert.equal(snapshot.keys[0].today.wallets[0].topUp, '100')
    await page.setViewportSize({ width: 1550, height: 1200 })
    await theme(true)
    await page.screenshot({ path: join(artifacts, 'accounts-deepseek-dark.png'), fullPage: true })
    await theme(false)
    await page.screenshot({ path: join(artifacts, 'accounts-deepseek-light.png'), fullPage: true })
    await page.setViewportSize({ width: 430, height: 1200 })
    assert.ok(await page.locator('.fndsh-accounts').evaluate(element => element.scrollWidth <= element.clientWidth + 1))
    await page.screenshot({ path: join(artifacts, 'accounts-deepseek-mobile.png'), fullPage: true })
    const previous = snapshot.keys[0].id, originalCalls = balanceCalls
    await app.ctx.settings.update('llm-pi-ai', { providers: { 'balance-fixture': { displayName: 'DSH API 改名验证' } } })
    await app.ctx.loader.await()
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: '账号与余额', exact: true }).click()
    await page.getByRole('navigation', { name: '账号方式' }).getByRole('button', { name: 'DeepSeek', exact: true }).click()
    await page.locator('.cx-deepseek-key').getByText('DSH 模型配置：', { exact: false }).filter({ hasText: 'DSH API 改名验证' }).waitFor()
    assert.equal(balanceCalls, originalCalls, 'reading and renaming configuration must retain the hourly cache')
    await app.ctx.settings.update('llm-pi-ai', { providers: { 'balance-fixture': { baseURL: 'https://proxy.example.invalid/v1' } } })
    await app.ctx.credentials.unset('DSH_BALANCE_FIXTURE_KEY')
    const readBalance = () => page.evaluate(async () => (await fetch('api/fndsh-accounts/deepseek')).json())
    assert.equal((await readBalance()).keys.length, 0, 'removed credentials and third-party routes are not queried')
    await app.ctx.credentials.set('DSH_BALANCE_FIXTURE_KEY', key)
    await app.ctx.settings.update('llm-pi-ai', { providers: { 'balance-fixture': profile } })
    assert.equal((await readBalance()).keys[0].id, previous)
    assert.equal((await app.ctx.pluginManager.setBundleEnabled(manifest.name, false)).application, 'applied')
    assert.equal((await app.ctx.pluginManager.setBundleEnabled(manifest.name, true)).application, 'applied')
    const retained = await readBalance()
    assert.equal(retained.keys[0].id, previous); assert.equal(retained.keys[0].today.wallets[0].spent, '0.3')
    await app.ctx.credentials.set('DSH_BALANCE_FIXTURE_KEY', rotatedKey)
    const rotated = await readBalance()
    assert.notEqual(rotated.keys[0].id, previous)
    assert.equal(rotated.keys[0].today.wallets.length, 0, 'changing the DSH Key creates a separate baseline')
    const refreshed = await page.evaluate(async () => (await fetch('api/fndsh-accounts/deepseek', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'refresh-all' }) })).json())
    assert.equal(refreshed.keys[0].wallets[0].total, '500.00')
    assert.ok(refreshed.keys[0].history.every(sample => sample.wallets[0].total === '500.00'))
    await app.ctx.credentials.set('DSH_BALANCE_FIXTURE_KEY', key)
    assert.equal((await readBalance()).keys[0].id, previous)
    await page.getByRole('button', { name: '账号与余额', exact: true }).click()

    const status = new AccountStatus()
    await status.refresh(id, { request: async method => method === 'account/usage/read'
      ? { summary: { lifetimeTokens: 12000 }, dailyUsageBuckets: null }
      : { rateLimits: { limitId: 'codex', planType: 'free', primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: 2000000000 },
        secondary: { usedPercent: 80, windowDurationMins: 10080, resetsAt: 2000500000 } },
        rateLimitResetCredits: { availableCount: 1, credits: [{ id: 'synthetic-reset-card', grantedAt: 1700000000, expiresAt: null,
          status: 'available', resetType: 'codexRateLimits', title: '测试重置卡' }] } } })
    const fixture = { accounts: [{ ...account, label: '额度验证 · 合成账号', status: 'signed-in', plan: 'free', models: [] }],
      activeAccountId: id, provider: 'codex', codexVersion: 'synthetic', settings: [], usage: { [id]: status.get(id) } }
    const resets = [], intents = []
    let failFirst = true
    await page.route('**/api/fndsh-accounts/accounts', async route => {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON()
        if (body.action === 'reset-quota') {
          resets.push(body); intents.push(body.idempotencyKey)
          if (failFirst) { failFirst = false; await route.fulfill({ status: 400, json: { error: '合成超时，请使用同一操作重试' } }); return }
          fixture.usage[id].reset = { outcome: 'alreadyRedeemed', at: Date.now() }
        }
      }
      await route.fulfill({ json: fixture })
    })
    await navigation.getByRole('button', { name: 'Codex', exact: true }).click()
    const quota = page.getByRole('article', { name: fixture.accounts[0].label, exact: true })
    await quota.getByText('剩余 20%', { exact: true }).waitFor()
    await quota.getByRole('button', { name: '使用重置卡', exact: true }).click()
    const dialog = page.getByRole('alertdialog', { name: '使用重置卡确认' })
    await dialog.waitFor(); assert.equal(resets.length, 0)
    await dialog.getByRole('button', { name: '确认使用', exact: true }).click()
    await page.getByRole('alert').filter({ hasText: '合成超时' }).waitFor()
    await dialog.getByRole('button', { name: '确认使用', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(resets.length, 2); assert.equal(intents[0], intents[1])
    assert.ok(resets.every(body => body.id === id && body.confirmed && body.creditId === 'synthetic-reset-card'))
    assert.ok(/^[0-9a-f-]{36}$/.test(intents[0]))
    await page.setViewportSize({ width: 1550, height: 1200 })
    await page.screenshot({ path: join(artifacts, 'accounts-codex-quotas.png'), fullPage: true })
    await page.unroute('**/api/fndsh-accounts/accounts')
    console.log('Official-shaped quota/reset UX and DSH-configured DeepSeek API discovery, deduplication, live rename/removal, persistence, inferred spending and themes/mobile passed with synthetic data')
  } finally {
    globalThis.fetch = originalFetch
    await page.unroute('**/api/fndsh-accounts/accounts')
  }
}
