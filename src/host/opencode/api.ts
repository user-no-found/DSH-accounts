/** Host-authenticated OpenCode account commands with backend validation and Origin checks. */
import type { OpenCodeManager } from './accounts.js'
import { accountId } from '../private-files.js'
import { mutationOriginAllowed, response } from '../http.js'
import { object } from '../protocol-values.js'
import { PublicError, publicMessage } from '../public-error.js'
export async function opencodeApi(manager: OpenCodeManager, request: Request): Promise<Response> {
  if (request.method === 'GET') { manager.poll(); return response(manager.snapshot()) }
  if (request.method !== 'POST') return response({ error: '不支持的请求方法' }, 405)
  if (!mutationOriginAllowed(request)) return response({ error: '请求来源无效' }, 403)
  if (!request.headers.get('content-type')?.startsWith('application/json')) return response({ error: '需要 JSON 请求' }, 415)
  const text = await request.text()
  if (text.length > 4096) return response({ error: '请求内容过大' }, 413)
  try {
    const body = object(JSON.parse(text))
    if (body.action === 'create') await manager.create(body.label)
    else if (body.action === 'refresh-all') await manager.refreshAll()
    else {
      const id = accountId(body.id)
      switch (body.action) {
        case 'rename': await manager.rename(id, body.label); break
        case 'select': await manager.select(id); break
        case 'pause': await manager.pause(id, body.paused); break
        case 'login': if (body.method !== undefined && body.method !== 'device') throw new PublicError('登录方式无效'); await manager.login(id); break
        case 'cancel': await manager.cancel(id); break
        case 'refresh': await manager.refreshUsage(id); break
        case 'logout': await manager.logout(id); break
        case 'remove': await manager.remove(id); break
        default: return response({ error: 'OpenCode 账号操作无效' }, 400)
      }
    }
    return response(manager.snapshot())
  } catch (error) {
    return response({ error: publicMessage(error, '操作未完成。请检查账号名称、登录状态及网络后重试。') }, 400)
  }
}
