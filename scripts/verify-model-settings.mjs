/** Verify native capabilities and real authenticated preference writes with isolated synthetic catalog data. */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CodexAdapter } from '../lib/host/adapter.js'
import { parseModels } from '../lib/host/catalog.js'
import { resolveConfig } from '../lib/config.js'
import { fakeToken, model } from '../tests/fixtures/accounts.mjs'

export async function verifyModelSettings({ app, page, manifest, account, temporary, artifacts, theme }) {
  const catalog = parseModels({ data: [model], nextCursor: null }).models
  const provider = 'codex-settings-verification'
  const capture = { id: account.id, label: '隔离验证', models: catalog, token: fakeToken('native'),
    signal: new AbortController().signal, settings: [] }
  const dispose = app.ctx.llm.registerAdapter([provider], new CodexAdapter(resolveConfig({ provider, dataDirectory: join(temporary, 'native-settings') }), {
    snapshot: () => ({ accounts: [{ ...account }], activeAccountId: account.id }),
    capture: async () => capture, models: async () => catalog,
  }))
  try {
    const info = await app.ctx.llm.resolveModelInfo(provider, model.model)
    assert.deepEqual(info.reasoning.efforts.map(item => String(item.id)), ['off', 'low', 'high', 'ultra'])
    assert.equal(info.reasoning.defaultEffort, 'low')
  } finally { dispose() }
  const disabled = await app.ctx.pluginManager.setBundleEnabled(manifest.name, false)
  assert.equal(disabled.application, 'applied')
  const file = join(process.env.DSH_HOME, 'plugins/codex/accounts.json')
  const registry = JSON.parse(readFileSync(file, 'utf8'))
  registry.accounts = [{ ...account, label: '请求设置隔离验证 · 非真实登录', email: 'fixture@example.invalid', plan: 'plus',
    status: 'signed-in', login: null, models: catalog }]
  // Leave selection empty: no account/read or inference is authorized by these UI checks.
  registry.activeAccountId = null
  writeFileSync(file, JSON.stringify(registry, null, 2) + '\n')
  assert.equal((await app.ctx.pluginManager.setBundleEnabled(manifest.name, true)).application, 'applied')
  await page.getByRole('button', { name: 'Codex 账号', exact: true }).click()
  const card = page.getByRole('article', { name: registry.accounts[0].label, exact: true })
  await card.getByRole('button', { name: '模型 1', exact: true }).click()
  const entry = page.locator('.cx-model').filter({ hasText: 'fixture-model' })
  await entry.locator('summary').click()
  const effort = entry.getByRole('combobox', { name: '隔离测试模型 默认思考强度' })
  const tier = entry.getByRole('combobox', { name: '隔离测试模型 速度档位' })
  const summary = entry.getByRole('combobox', { name: '隔离测试模型 思考摘要' })
  await effort.selectOption('ultra'); await tier.selectOption('priority'); await summary.selectOption('detailed')
  const save = async () => {
    const [response] = await Promise.all([page.waitForResponse(response => response.url().endsWith('/api/fndsh-codex/accounts') && response.request().method() === 'POST'),
      entry.getByRole('button', { name: '保存请求设置', exact: true }).click()])
    assert.equal(response.status(), 200, await response.text())
    return (await response.json()).settings[0]
  }
  let saved = await save()
  assert.equal(saved.reasoningEffort, 'ultra'); assert.equal(saved.serviceTier, 'priority'); assert.equal(saved.reasoningSummary, 'detailed')
  await effort.selectOption('none'); await summary.selectOption('none'); saved = await save()
  assert.equal(saved.reasoningEffort, 'none'); assert.equal(saved.reasoningSummary, 'none')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Codex 账号', exact: true }).click()
  await page.getByRole('article', { name: registry.accounts[0].label, exact: true }).getByRole('button', { name: '模型 1', exact: true }).click()
  await page.locator('.cx-model summary').click()
  assert.equal(await effort.inputValue(), 'none'); assert.equal(await tier.inputValue(), 'priority'); assert.equal(await summary.inputValue(), 'none')
  await page.locator('.cx-eyebrow').evaluate(element => { element.textContent = '隔离验证 · 模型目录为测试数据，设置通过真实 Host API 保存' })
  await theme(true)
  assert.ok(await page.locator('.cx-brand img').evaluate(image => image.complete && image.naturalWidth > 0))
  assert.ok(await page.locator('.fndsh-codex').evaluate(element => element.scrollWidth <= element.clientWidth + 1))
  await page.screenshot({ path: join(artifacts, 'codex-settings-mobile.png'), fullPage: true })
  await page.setViewportSize({ width: 1550, height: 1200 })
  await page.screenshot({ path: join(artifacts, 'codex-settings.png'), fullPage: true })
  const restored = JSON.parse(readFileSync(join(process.env.DSH_HOME, 'plugins/codex/model-settings.json'), 'utf8'))
  assert.equal(restored.settings[0].reasoningEffort, 'none')
  await page.getByRole('button', { name: '插件', exact: true }).click()
  await page.getByText('已安装插件', { exact: true }).waitFor()
  const source = await page.getByText('Codex 账号', { exact: true }).last().evaluate(element => {
    let parent = element
    while (parent && parent !== document.body) {
      const image = parent.querySelector('img')
      if (image) return image.src
      parent = parent.parentElement
    }
    return null
  })
  assert.ok(source, '插件列表未呈现声明的图标')
  const icon = await page.evaluate(async source => {
    const response = await fetch(source)
    return { status: response.status, body: await response.text() }
  }, source)
  assert.equal(icon.status, 200)
  assert.ok(icon.body.includes('M252.794 108.802'), '列表必须读取新的官方标识')
  await page.screenshot({ path: join(artifacts, 'codex-installed-icon.png'), fullPage: true })
  console.log('Real Host passed: native none/ultra/default capabilities, authenticated per-model settings, Fast/summary, persisted reload, icon and mobile UI')
}
