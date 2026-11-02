/** Explicitly synthetic OpenCode Console/Go fixtures; never contacts any service. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OpenCodeManager } from '../lib/host/opencode/accounts.js'
import { resolveConfig } from '../lib/config.js'
export const json = (body, status = 200) => new Response(JSON.stringify(body), { status,
  headers: { 'content-type': 'application/json' } })
export function fakeFetch(handler) {
  const calls = []
  const request = async (url, init = {}) => {
    const call = { url: String(url), method: init.method ?? 'GET', headers: new Headers(init.headers ?? {}),
      body: typeof init.body === 'string' ? init.body : undefined }
    calls.push(call)
    const answer = await handler(call)
    if (answer instanceof Response) return answer
    return json(answer)
  }
  return { request, calls }
}
const entry = (id, name, protocol, base, options = {}) => ({
  id, object: 'model', type: 'chat', name, description: `${name} 的说明`, owned_by: 'opencode',
  api: { [protocol]: { base_url: base } },
  modalities: { input: options.textOnly ? ['text'] : ['text', 'image/png', 'image/jpeg'] },
  capabilities: { tools: { supported: true },
    reasoning: options.efforts === undefined ? { supported: true, effort: ['low', 'high'] }
      : options.efforts === null ? { supported: false } : { supported: true, effort: options.efforts } },
  limit: { context: options.context ?? 1_000_000, output: options.output ?? 131_072 },
  cost: { text: { input: { price: options.free ? 0 : 0.15, cache: { read: 0.003 } },
    output: { price: options.free ? 0 : 0.6 } } },
})
const OPENAI = 'https://opencode.ai/inference/go/openai/v1'
const ANTHROPIC = 'https://opencode.ai/inference/go/anthropic/v1'
const GOOGLE = 'https://opencode.ai/inference/go/google/v1beta'
export const modelsPayload = { object: 'list', data: [
  entry('fixture-chat', 'Fixture Chat', 'chat-completions', OPENAI),
  entry('fixture-reasoning', 'Fixture Reasoning', 'responses', OPENAI, { efforts: ['none', 'low', 'medium', 'high'] }),
  entry('fixture-claude', 'Fixture Claude', 'messages', ANTHROPIC, { efforts: ['low', 'high', 'max'] }),
  entry('fixture-gemini', 'Fixture Gemini', 'generate-content', GOOGLE, { textOnly: false }),
  entry('fixture-free', 'Fixture Free', 'chat-completions', OPENAI, { free: true }),
  { id: 'fixture-image', object: 'model', type: 'image', name: 'Fixture Image' },
] }
export const devicePayload = { device_code: 'device-code-fixture', user_code: 'ABCD-EFGH',
  verification_uri: '/console/device', verification_uri_complete: '/console/device?user_code=ABCD-EFGH',
  expires_in: 600, interval: 1 }
export const tokenPayload = { access_token: 'access-token-fixture', refresh_token: 'refresh-token-fixture',
  expires_in: 3600, org_id: 'wrk_fixture' }
export const identityPayload = { user: { id: 'user-fixture', email: 'fixture@example.invalid' },
  orgs: [{ id: 'wrk_other', name: 'Other Workspace' }, { id: 'wrk_fixture', name: 'Fixture Workspace' }] }
export const usagePayload = { usage: {
  rolling: { status: 'ok', percent: 42, resetsAt: '2026-11-02T09:00:00.000Z' },
  weekly: { status: 'ok', percent: 18, resetsAt: '2026-11-05T00:00:00.000Z' },
  monthly: { status: 'rate-limited', percent: 100, resetsAt: '2026-12-01T00:00:00.000Z' } } }
export const configPayload = { providers: { 'opencode-go': { name: 'OpenCode Go',
  settings: { baseURL: 'https://opencode.ai/inference/go/openai/v1' },
  models: { 'fixture-chat': {}, 'fixture-claude': { modelID: 'fixture-claude' } } } }, policies: [] }
export const budgetsPayload = [{ ruleID: 'rule-fixture', limitDollars: 20, spentDollars: 5, scope: 'each',
  per: 'set', coverage: 'models', models: [{ providerID: 'opencode', modelID: 'fixture-chat', name: 'Fixture Chat' }],
  vendors: [], picked: false, shared: false, resetsAt: '2026-12-01T00:00:00.000Z' }]
/** Serve every official endpoint the manager may touch. */
export function officialRoutes(overrides = {}) {
  const handler = async ({ url }) => {
    const path = new URL(url).pathname
    if (path.endsWith('/inference/go/v1/models')) return modelsPayload
    if (path.endsWith('/auth/device/code')) return overrides.device ?? devicePayload
    if (path.endsWith('/auth/device/token')) return overrides.token ?? tokenPayload
    if (path.endsWith('/api/user')) return identityPayload.user
    if (path.endsWith('/api/orgs')) return identityPayload.orgs
    if (path.endsWith('/zen/go/v1/usage')) return overrides.usage ?? usagePayload
    if (path.endsWith('/api/policies/current-budgets')) return overrides.budgets ?? budgetsPayload
    if (path.endsWith('/api/v2/config')) return overrides.config ?? configPayload
    return json({ error: { error: 'not_found' } }, 404)
  }
  return handler
}
export class FakeSecrets {
  records = new Map()
  async read(id) { return this.records.get(id) }
  async write(id, grant) { this.records.set(id, grant) }
  async delete(id) { this.records.delete(id) }
}
export async function managerFixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'opencode-account-test-'))
  const config = resolveConfig({ dataDirectory: root, opencodeIncludeFreeModels: false, ...(options.config ?? {}) })
  const { request, calls } = fakeFetch(options.handler ?? officialRoutes())
  const secrets = options.secrets ?? new FakeSecrets()
  const manager = new OpenCodeManager(config, { secrets, request, now: options.now ?? Date.now,
    sleep: options.sleep ?? (async () => {}) })
  await manager.open()
  t.after(async () => { await manager.close(); await rm(root, { recursive: true, force: true }) })
  return { manager, root, config, secrets, calls }
}
export async function until(predicate, timeoutMs = 2000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('fixture condition timed out')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}
