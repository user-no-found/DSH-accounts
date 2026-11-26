/** Native accounts and balances with official Codex login and model routing. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-attachment'
import { resolveConfig } from './config.js'
import { AccountManager } from './host/accounts.js'
import { CodexAdapter } from './host/adapter.js'
import { accountApi } from './host/api.js'
import { dshSourceApi } from './host/dsh-source.js'
import { DeepSeekManager } from './host/deepseek.js'
import { deepseekApi } from './host/deepseek-api.js'
import { deepseekSources } from './host/deepseek-sources.js'
import { OpenCodeAdapter } from './host/opencode/adapter.js'
import { OpenCodeManager } from './host/opencode/accounts.js'
import { opencodeApi } from './host/opencode/api.js'
import { DshOpenCodeSecrets } from './host/opencode/secrets.js'
export const name = 'fndsh-accounts'
export const inject = ['connection', 'llm']
export async function apply(ctx: Context, input: unknown): Promise<void> {
  const config = resolveConfig(input)
  const manager = new AccountManager(config, () => ctx.emit('llm/adapters-updated'))
  const deepseek = new DeepSeekManager(config, () => deepseekSources(ctx))
  const opencode = new OpenCodeManager(config, { secrets: new DshOpenCodeSecrets(ctx),
    changed: () => ctx.emit('llm/adapters-updated') })
  await manager.open()
  ctx.effect(() => () => manager.close())
  await deepseek.open()
  ctx.effect(() => () => deepseek.close())
  await opencode.open()
  ctx.effect(() => () => opencode.close())
  ctx.llm.registerAdapter([config.provider], new CodexAdapter(config, manager, ctx))
  ctx.llm.registerAdapter([config.opencodeProvider], new OpenCodeAdapter(config, opencode, ctx))
  ctx.effect(() => ctx.connection.fetch.register({ path: '/api/fndsh-accounts/dsh-source', methods: ['GET', 'POST'], requestBody: 'buffered',
    fetch: request => dshSourceApi(request) }))
  ctx.effect(() => ctx.connection.fetch.register({ path: '/api/fndsh-accounts/accounts', methods: ['GET', 'POST'], requestBody: 'buffered',
    fetch: request => accountApi(manager, request) }))
  ctx.effect(() => ctx.connection.fetch.register({ path: '/api/fndsh-accounts/deepseek', methods: ['GET', 'POST'], requestBody: 'buffered',
    fetch: request => deepseekApi(deepseek, request) }))
  ctx.effect(() => ctx.connection.fetch.register({ path: '/api/fndsh-accounts/opencode', methods: ['GET', 'POST'], requestBody: 'buffered',
    fetch: request => opencodeApi(opencode, request) }))
}
