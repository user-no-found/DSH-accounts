import assert from 'node:assert/strict'
import test from 'node:test'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { deepseekSources } from '../lib/host/deepseek-sources.js'

const one = 'sk-synthetic-reference-123456789', two = 'sk-synthetic-record-987654321'
function fixture() {
  const profiles = { deepseek: {}, custom: { displayName: '自定义', baseURL: 'https://api.deepseek.com/v1', apiKeyEnv: 'CUSTOM_KEY' },
    proxy: { baseURL: 'https://proxy.example.invalid/v1', apiKeyEnv: 'PROXY_KEY' } }
  const values = new Map([['DEEPSEEK_API_KEY', one], ['CUSTOM_KEY', two], ['PROXY_KEY', 'must-not-resolve']])
  const records = new Map(), reads = []
  const native = { apiKeyEnv: 'DEEPSEEK_API_KEY' }
  const routes = [{ provider: 'deepseek-official', displayName: 'DeepSeek', settingsNs: 'native', settingsPath: [] },
    ...Object.keys(profiles).map(provider => ({ provider, displayName: provider, declared: provider !== 'deepseek', settingsNs: 'pi',
      settingsPath: ['providers', provider], defaultBaseURL: 'https://api.deepseek.com', nativeAuth: { env: ['DEEPSEEK_API_KEY'], oauth: false } }))]
  const services = { settings: { describe: () => [{ ns: 'native', value: native }, { ns: 'pi', value: { providers: profiles } }] },
    credentials: { resolve: async ref => { reads.push(ref); return values.has(ref) ? { value: values.get(ref), source: 'file' } : undefined },
      readRecord: async key => records.get(key) },
    launchEnvironment: createLaunchEnvironmentSnapshot([{ source: 'process', values: {} }]) }
  const ctx = { get: name => services[name], llm: { listConfigurableProviders: () => routes, listProviders: () => routes.map(route => ({ id: route.provider })) } }
  return { ctx, profiles, values, records, reads, native, routes, services }
}
test('official native and configured pi-ai routes resolve DSH credentials without third-party Keys', async () => {
  const state = fixture(), result = await deepseekSources(state.ctx)
  assert.deepEqual(result.map(source => source.provider), ['deepseek-official', 'deepseek', 'custom'])
  assert.deepEqual(result.map(source => source.secret), [one, one, two])
  assert.ok(!state.reads.includes('PROXY_KEY'))
  for (const url of ['http://api.deepseek.com', 'https://api.deepseek.com.evil.invalid', 'https://user@api.deepseek.com', 'https://api.deepseek.com:444']) {
    state.native.baseURL = url
    assert.ok(!(await deepseekSources(state.ctx)).some(source => source.provider === 'deepseek-official'))
  }
})
test('explicit references take precedence, missing references never borrow another Key', async () => {
  const state = fixture()
  state.records.set('llm-pi-ai/deepseek', { kind: 'api-key', key: two })
  assert.equal((await deepseekSources(state.ctx)).find(source => source.provider === 'deepseek').secret, two)
  state.profiles.deepseek.apiKeyEnv = 'DEEPSEEK_API_KEY'
  assert.equal((await deepseekSources(state.ctx)).find(source => source.provider === 'deepseek').secret, one)
  state.profiles.deepseek.apiKeyEnv = 'MISSING_KEY'
  assert.ok(!(await deepseekSources(state.ctx)).some(source => source.provider === 'deepseek'))
  delete state.profiles.deepseek.apiKeyEnv
  state.records.set('llm-pi-ai/deepseek', { kind: 'grant', payload: { key: two } })
  assert.ok(!(await deepseekSources(state.ctx)).some(source => source.provider === 'deepseek'))
})
test('live DSH names, Key changes and disabled routes are reflected without model discovery', async () => {
  const state = fixture()
  state.routes[0].displayName = '个人官方 API'
  state.values.set('DEEPSEEK_API_KEY', two)
  const changed = await deepseekSources(state.ctx)
  assert.equal(changed[0].label, '个人官方 API'); assert.equal(changed[0].secret, two)
  state.ctx.llm.listProviders = () => [{ id: 'custom' }]
  assert.deepEqual((await deepseekSources(state.ctx)).map(source => source.provider), ['custom'])
  state.services.settings = undefined
  await assert.rejects(deepseekSources(state.ctx), /配置服务/)
})
test('launch environment is used only according to the DSH adapter credential rules', async () => {
  const state = fixture()
  state.values.clear()
  state.services.launchEnvironment = createLaunchEnvironmentSnapshot([{ source: 'process', values: { DEEPSEEK_API_KEY: two } }])
  const withStore = await deepseekSources(state.ctx)
  assert.deepEqual(withStore.map(source => source.provider), ['deepseek'], 'explicit ref does not fall back when a credential service exists')
  state.services.credentials = undefined
  assert.deepEqual((await deepseekSources(state.ctx)).map(source => source.provider), ['deepseek-official', 'deepseek'])
})
