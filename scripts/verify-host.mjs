/** Install the archive in an isolated real FnDSH Web profile; never reuse user auth. */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { verifyModelSettings } from './verify-model-settings.mjs'
import { verifyBalances } from './verify-balances.mjs'
import { verifyCaching } from './verify-caching.mjs'
import { verifyOpenCode } from './verify-opencode.mjs'

const { values } = parseArgs({ options: { fndsh: { type: 'string' }, playwright: { type: 'string' }, chromium: { type: 'string' }, pnpm: { type: 'string' }, archive: { type: 'string' } } })
if (!values.fndsh || !values.playwright || !values.chromium || !values.pnpm) throw new Error('需要 --fndsh、--playwright、--chromium、--pnpm 的本机路径')
const root = resolve(import.meta.dirname, '..')
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const anchor = join(resolve(values.fndsh), '.cache/payload/server/node_modules/@deepseek-ai/dsh/package.json')
const requireHost = createRequire(anchor)
const importHost = name => import(pathToFileURL(requireHost.resolve(name)).href)
mkdirSync(join(root, '.cache'), { recursive: true })
const temporary = mkdtempSync(join(root, '.cache', 'host-'))
process.env.DSH_HOME = join(temporary, 'home')
process.env.DSH_AGENTS_HOME = join(temporary, 'agents')
process.env.DSH_TELEMETRY_DISABLED = '1'
process.env.NARB_NATIVE_CACHE_DIR = join(temporary, 'native')
process.env.PATH = `${join(resolve(values.fndsh), '.cache/payload/runtime/bin')}:/usr/local/bin:/usr/bin:/bin`
const { runProfile } = await import(pathToFileURL(join(dirname(anchor), 'lib/profile-boot.js')).href)
const appBoot = await importHost('@deepseek-ai/dsh-app-boot')
const { runPluginCommand } = await importHost('@deepseek-ai/dsh-plugin-manager/operations')
const { createLaunchEnvironmentSnapshot } = await importHost('@deepseek-ai/dsh-launch-environment')
const profile = 'codex-browser-verification'
const directory = appBoot.resolveProfileDir(profile)
appBoot.initProfile(directory, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
const document = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
document.packageManager = manifest.packageManager
document.dependencies['@deepseek-ai/cordis'] = `link:${dirname(requireHost.resolve('@deepseek-ai/cordis/package.json'))}`
writeFileSync(join(directory, 'package.json'), JSON.stringify(document, null, 2) + '\n')
writeFileSync(join(directory, 'cordis.patch.yml'), JSON.stringify([
  { id: 'web-runtime', config: { openBrowser: false, printUrl: false, surfaceContext: true } },
  { id: 'plugin-manager', config: { pnpmCommand: resolve(values.pnpm) } },
]) + '\n')
const artifacts = join(root, 'output', 'verification')
mkdirSync(artifacts, { recursive: true })
let shutdown, browser, page
async function theme(dark) {
  await page.getByRole('button', { name: '账号菜单', exact: true }).click()
  await page.getByRole('menuitem', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: dark ? '深色' : '浅色', exact: true }).click()
  await page.waitForFunction(value => document.body.hasAttribute('data-ds-dark-theme') === value, dark)
  await page.keyboard.press('Escape')
}
try {
  const install = await runPluginCommand({ profile, dir: directory, installAnchor: anchor, cwd: root }, ['install'],
    { command: resolve(values.pnpm), args: [], env: {}, execution: 'cli', outputBytes: 16000 })
  assert.equal(install.exitCode, 0, install.output)
  const app = await runProfile({ environment: createLaunchEnvironmentSnapshot([{ source: 'process', values: process.env }]),
    profile, patchFiles: [], args: ['--port', '0', '--no-open'] })
  shutdown = app.shutdown
  const archive = resolve(values.archive ?? join(root, 'output', `fndsh-dsh-accounts-${manifest.version}.tgz`))
  const installed = await app.ctx.pluginManager.installBundle(archive, { enabled: true })
  assert.equal(installed.application, 'applied', JSON.stringify(installed))
  const origin = `http://127.0.0.1:${app.ctx.webServer.port}`
  const unauthorized = await fetch(`${origin}/api/fndsh-accounts/accounts`)
  assert.ok([401, 403].includes(unauthorized.status))
  assert.ok((await app.ctx.llm.listProviders()).some(value => value.id === 'codex'))
  assert.deepEqual(await app.ctx.llm.listModels('codex'), [])
  console.log('Real service installation, authentication gate and native model route passed')
  const { chromium } = createRequire(resolve(values.playwright))('playwright')
  browser = await chromium.launch({ executablePath: resolve(values.chromium), headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1550, height: 1100 }, locale: 'zh-CN', reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.ctx.connection.authenticatedUrl(origin), { waitUntil: 'domcontentloaded' })
  const welcome = page.getByRole('dialog').filter({ hasText: '预览版说明' })
  if (await welcome.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false)) {
    await welcome.getByRole('button', { name: '继续', exact: true }).click({ timeout: 30000 })
    await welcome.waitFor({ state: 'hidden' })
  }
  const signIn = page.getByRole('dialog').filter({ hasText: '你的项目和文件保存在本地' })
  await signIn.waitFor({ state: 'visible', timeout: 4000 }).catch(() => undefined)
  if (await signIn.isVisible()) {
    await signIn.getByRole('button', { name: '关闭', exact: true }).click()
    await signIn.waitFor({ state: 'hidden' })
  }
  await page.getByRole('button', { name: '账号与余额', exact: true }).click({ timeout: 60000 })
  await page.getByRole('heading', { name: '准备好连接了吗？' }).waitFor()
  assert.ok(await page.locator('.fndsh-accounts').evaluate(element => element.getBoundingClientRect().right <= innerWidth + 1), '桌面面板超出宿主视口')
  await page.getByRole('textbox', { name: '账号名称', exact: true }).fill('隔离测试账号')
  const [created] = await Promise.all([page.waitForResponse(response => response.url().includes('/api/fndsh-accounts/accounts') && response.request().method() === 'POST'),
    page.getByRole('button', { name: '＋ 添加账号', exact: true }).click()])
  assert.equal(created.status(), 200, await created.text())
  const account = page.getByRole('article', { name: '隔离测试账号', exact: true })
  await account.waitFor()
  await account.getByRole('button', { name: '重命名 隔离测试账号', exact: true }).click()
  await account.getByRole('textbox', { name: '新的账号名称', exact: true }).fill('本机测试账号')
  await account.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByRole('article', { name: '本机测试账号', exact: true }).waitFor()
  const snapshot = await page.evaluate(async () => (await fetch('api/fndsh-accounts/accounts')).json())
  assert.equal(snapshot.accounts.length, 1); assert.equal(snapshot.accounts[0].status, 'signed-out')
  assert.ok(!JSON.stringify(snapshot).includes('access_token'))
  const invalid = await page.evaluate(async () => (await fetch('api/fndsh-accounts/accounts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'select', id: '../escape' }) })).status)
  assert.equal(invalid, 400)
  await page.screenshot({ path: join(artifacts, 'codex-desktop.png'), fullPage: true })
  const color = () => page.locator('.fndsh-accounts').evaluate(element => getComputedStyle(element).backgroundColor)
  const light = await color()
  await theme(true); const dark = await color(); assert.notEqual(light, dark)
  await page.screenshot({ path: join(artifacts, 'codex-dark.png'), fullPage: true })
  await page.emulateMedia({ colorScheme: 'dark' }); await theme(false); assert.equal(await color(), light)
  await page.getByRole('button', { name: '收起侧边栏', exact: true }).click()
  await page.setViewportSize({ width: 430, height: 1100 })
  assert.ok(await page.locator('.fndsh-accounts').evaluate(element => element.scrollWidth <= element.clientWidth + 1))
  assert.ok(await page.locator('.fndsh-accounts').evaluate(element => element.getBoundingClientRect().right <= innerWidth + 1), '手机面板超出宿主视口')
  await page.screenshot({ path: join(artifacts, 'codex-mobile.png'), fullPage: true })
  const disabled = await app.ctx.pluginManager.setBundleEnabled(manifest.name, false)
  assert.equal(disabled.application, 'applied', JSON.stringify(disabled))
  const enabled = await app.ctx.pluginManager.setBundleEnabled(manifest.name, true)
  assert.equal(enabled.application, 'applied', JSON.stringify(enabled))
  const retained = await page.evaluate(async () => (await fetch('api/fndsh-accounts/accounts')).json())
  assert.equal(retained.accounts[0].label, '本机测试账号')
  await page.getByRole('button', { name: '账号与余额', exact: true }).click()
  await page.getByRole('article', { name: '本机测试账号', exact: true }).getByRole('button', { name: '删除', exact: true }).click()
  await page.getByRole('button', { name: '确认删除', exact: true }).click()
  await page.getByRole('heading', { name: '准备好连接了吗？' }).waitFor()
  assert.deepEqual(await app.ctx.llm.listModels('codex'), [])
  assert.deepEqual(errors, [])
  console.log('Native UI, account CRUD, no-secret API, theme against OS preference, mobile and enable/disable persistence passed')
  // Render signed-in and device-code states with explicitly synthetic UI-only data.
  const fixture = { ...retained, activeAccountId: retained.accounts[0].id, accounts: [
    { ...retained.accounts[0], label: '隔离界面测试 · 非真实登录', status: 'signed-in', email: 'fixture@example.invalid', plan: 'plus', models: [
      { id: 'fixture-model', name: '隔离测试模型', description: '仅验证界面，不代表账号权限', input: ['text', 'image'], efforts: ['low', 'high'], defaultEffort: 'low', isDefault: true },
    ] },
    { ...retained.accounts[0], id: '12345678-1234-4234-9234-123456789abc', label: '设备码界面测试', status: 'pending',
      login: { loginId: 'fixture', method: 'device', url: 'https://auth.openai.com/codex/device', code: 'TEST-ONLY', expiresAt: Date.now() + 60000 } },
  ] }
  await page.route('**/api/fndsh-accounts/accounts', route => route.fulfill({ json: fixture }))
  await page.getByRole('button', { name: '↻ 刷新全部账号', exact: true }).click()
  await page.getByRole('heading', { name: '隔离测试模型', exact: true }).waitFor()
  await page.getByText('TEST-ONLY', { exact: true }).waitFor()
  assert.ok(await page.locator('.fndsh-accounts').evaluate(element => element.scrollWidth <= element.clientWidth + 1))
  await page.setViewportSize({ width: 1550, height: 1100 })
  await page.locator('.cx-eyebrow').evaluate(element => { element.textContent = '隔离界面验证 · 非真实登录或模型权限' })
  await page.screenshot({ path: join(artifacts, 'codex-catalog-test.png'), fullPage: true })
  assert.deepEqual(errors, [])
  console.log('Synthetic signed-in/catalog/device-code UI states passed; no live authorization used')
  await page.unroute('**/api/fndsh-accounts/accounts')
  await verifyCaching({ app, page, manifest, account: retained.accounts[0] })
  await verifyBalances({ app, page, manifest, account: retained.accounts[0], artifacts, theme })
  await page.setViewportSize({ width: 430, height: 1500 })
  await verifyModelSettings({ app, page, manifest, account: retained.accounts[0], temporary, artifacts, theme })
  await verifyOpenCode({ app, page, manifest, artifacts, errors })
  assert.deepEqual(errors, [])
  console.log('No real ChatGPT sign-in, credentials, device codes or paid inference used')
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
    console.log((await page.locator('body').innerText()).slice(-3000))
  }
  throw error
} finally {
  if (browser) await browser.close()
  if (shutdown) await shutdown.shutdown(0)
  rmSync(temporary, { recursive: true, force: true })
}
