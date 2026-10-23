/** Native account management and model routing over the official Codex client. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-attachment'
import { resolveConfig } from './config.js'
import { AccountManager } from './host/accounts.js'
import { CodexAdapter } from './host/adapter.js'
import { accountApi } from './host/api.js'
export const name = 'fndsh-codex'
export const inject = ['connection', 'llm']
export async function apply(ctx: Context, input: unknown): Promise<void> {
  const config = resolveConfig(input)
  const manager = new AccountManager(config, () => ctx.emit('llm/adapters-updated'))
  await manager.open()
  ctx.effect(() => () => manager.close())
  ctx.llm.registerAdapter([config.provider], new CodexAdapter(config, manager, ctx))
  ctx.effect(() => ctx.connection.fetch.register({ path: '/api/fndsh-codex/accounts', methods: ['GET', 'POST'], requestBody: 'buffered',
    fetch: request => accountApi(manager, request) }))
}
