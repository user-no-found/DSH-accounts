/** Verify the OpenCode tab with synthetic account/usage data; never signs in or spends quota. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { resolveConfig } from '../lib/config.js'
const id = '12345678-1234-4234-9234-123456789abc'
const pendingID = '12345678-1234-4234-9234-123456789abd'
const now = Date.now()
const fixture = () => {
  const provider = resolveConfig({ dataDirectory: '/unused-opencode-verification' }).opencodeProvider
  return { accounts: [
    { id, label: '隔离 OpenCode · 非真实登录', email: 'fixture@example.invalid', orgName: '隔离 workspace',
      status: 'signed-in', error: null, createdAt: now, login: null },
    { id: pendingID, label: '待授权账号', email: null, orgName: null, status: 'pending', error: null, createdAt: now,
      login: { userCode: 'TEST-ONLY', url: 'https://opencode.ai/console/device?user_code=TEST-ONLY',
        expiresAt: now + 60_000 } },
  ], activeAccountId: id, provider, modelsState: 'ready', modelsError: null, models: [
    { id: 'fixture-go', name: '隔离 Go 模型', description: '仅验证界面，不代表订阅模型', api: 'openai-completions',
      baseUrl: 'https://opencode.ai/inference/go/openai/v1', input: ['text', 'image'], efforts: ['none', 'low', 'high'],
      defaultEffort: null, contextWindow: 1_000_000, maxTokens: 131_072,
      cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 }, free: false },
  ], usage: { [id]: { status: 'ready', checkedAt: now, updatedAt: now, error: null, budgetError: null,
    go: { rolling: { percent: 42, limited: false, resetsAt: now + 3_600_000 },
      weekly: { percent: 18, limited: false, resetsAt: now + 86_400_000 },
      monthly: { percent: 100, limited: true, resetsAt: now + 2_592_000_000 } },
    budgets: [{ id: 'fixture-budget', label: '隔离月度预算', limit: 20, spent: 5, resetsAt: now + 2_592_000_000,
      models: ['隔离 Go 模型'] }] } } }
}
export async function verifyOpenCode({ app, page, artifacts, errors }) {
  const provider = resolveConfig({ dataDirectory: '/unused-opencode-verification' }).opencodeProvider
  assert.ok((await app.ctx.llm.listProviders()).some(value => value.id === provider), 'OpenCode 提供方未注册')
  await page.getByRole('button', { name: '账号与余额', exact: true }).click()
  await page.getByRole('button', { name: 'OpenCode', exact: true }).click()
  await page.getByRole('heading', { name: '连接你的 OpenCode 订阅' }).last().waitFor()
  assert.ok(await page.locator('.fndsh-accounts').evaluate(element =>
    element.getBoundingClientRect().right <= innerWidth + 1), 'OpenCode 空面板超出宿主视口')
  await page.route('**/api/fndsh-accounts/opencode', route => route.fulfill({ json: fixture() }))
  try {
    await page.getByRole('button', { name: '↻ 刷新全部额度', exact: true }).click()
    await page.getByText('隔离 OpenCode · 非真实登录', { exact: true }).first().waitFor()
    await page.getByText('TEST-ONLY', { exact: true }).waitFor()
    await page.getByRole('heading', { name: '隔离 Go 模型', exact: true }).waitFor()
    await page.getByText('剩余 58%', { exact: true }).waitFor()
    await page.getByText('剩余 0%', { exact: true }).waitFor()
    await page.getByText('隔离月度预算', { exact: true }).waitFor()
    assert.ok((await page.locator('.fndsh-accounts').innerText()).includes('已限流'))
    await page.setViewportSize({ width: 1550, height: 1400 })
    await page.locator('.cx-eyebrow').evaluate(element => { element.textContent = '隔离界面验证 · 未使用真实 OpenCode 登录或推理' })
    await page.screenshot({ path: join(artifacts, 'opencode-desktop.png'), fullPage: true })
    await page.getByRole('button', { name: '收起侧边栏', exact: true }).click()
    await page.setViewportSize({ width: 430, height: 1400 })
    assert.ok(await page.locator('.fndsh-accounts').evaluate(element =>
      element.scrollWidth <= element.clientWidth + 1), 'OpenCode 手机面板横向溢出')
    await page.screenshot({ path: join(artifacts, 'opencode-mobile.png'), fullPage: true })
  } finally {
    await page.unroute('**/api/fndsh-accounts/opencode')
    await page.setViewportSize({ width: 1550, height: 1100 })
  }
  assert.deepEqual(errors, [])
  console.log('OpenCode synthetic account, quota windows, budgets and mobile layout passed; no real login used')
}
