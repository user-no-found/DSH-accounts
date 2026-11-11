/** Host-authenticated account commands with backend validation and Origin checks. */
import type { AccountManager } from './accounts.js'
import { accountId } from './private-files.js'
import { object } from './protocol-values.js'
import { publicMessage } from './public-error.js'
import { mutationOriginAllowed, response } from './http.js'
export async function accountApi(manager: AccountManager, request: Request): Promise<Response> {
  if (request.method === 'GET') { manager.poll(); return response(manager.snapshot()) }
  if (request.method !== 'POST') return response({ error: '不支持的请求方法' }, 405)
  if (!mutationOriginAllowed(request)) return response({ error: '请求来源无效' }, 403)
  if (!request.headers.get('content-type')?.startsWith('application/json')) return response({ error: '需要 JSON 请求' }, 415)
  const text = await request.text()
  if (text.length > 4096) return response({ error: '请求内容过大' }, 413)
  try {
    const body = object(JSON.parse(text))
    if (body.action === 'create') await manager.create(body.label)
    else if (body.action === 'refresh-all') await manager.refreshAll(request.signal)
    else {
      const id = accountId(body.id)
      switch (body.action) {
        case 'rename': await manager.rename(id, body.label); break
        case 'select': await manager.select(id); break
        case 'pause': await manager.pause(id, body.paused); break
        case 'login': await manager.login(id, body.method); break
        case 'cancel': await manager.cancel(id); break
        case 'refresh': await manager.refresh(id, request.signal); break
        case 'reset-quota': await manager.resetQuota(id, body.idempotencyKey, body.creditId, body.confirmed, request.signal); break
        case 'settings': await manager.configureModel(id, body.model, body.settings); break
        case 'logout': await manager.logout(id); break
        case 'remove': await manager.remove(id); break
        default: return response({ error: '账号操作无效' }, 400)
      }
    }
    return response(manager.snapshot())
  } catch (error) {
    // Protocol/filesystem errors can contain credentials or private paths; only validation text is public.
    return response({ error: publicMessage(error, '操作未完成。请检查账号名称、登录状态及网络后重试。') }, 400)
  }
}
