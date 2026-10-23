/** Host-authenticated account commands with backend validation and Origin checks. */
import type { AccountManager } from './accounts.js'
import { accountId } from './store.js'
import { object } from './catalog.js'
const response = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
export async function accountApi(manager: AccountManager, request: Request): Promise<Response> {
  if (request.method === 'GET') return response(manager.snapshot())
  if (request.method !== 'POST') return response({ error: '不支持的请求方法' }, 405)
  const origin = request.headers.get('origin')
  if (request.headers.get('sec-fetch-site') === 'cross-site') return response({ error: '请求来源无效' }, 403)
  if (origin) {
    try {
      // FnDSH's HTTP bridge uses dsh.internal for Request.url and preserves the trusted Host header.
      const source = new URL(origin)
      const host = request.headers.get('host') ?? new URL(request.url).host
      if (!['http:', 'https:'].includes(source.protocol) || source.username || source.password
        || source.host !== new URL(`${source.protocol}//${host}`).host) return response({ error: '请求来源无效' }, 403)
    } catch { return response({ error: '请求来源无效' }, 403) }
  }
  if (!request.headers.get('content-type')?.startsWith('application/json')) return response({ error: '需要 JSON 请求' }, 415)
  const text = await request.text()
  if (text.length > 4096) return response({ error: '请求内容过大' }, 413)
  try {
    const body = object(JSON.parse(text))
    if (body.action === 'create') await manager.create(body.label)
    else {
      const id = accountId(body.id)
      switch (body.action) {
        case 'rename': await manager.rename(id, body.label); break
        case 'select': await manager.select(id); break
        case 'login': await manager.login(id, body.method); break
        case 'cancel': await manager.cancel(id); break
        case 'refresh': await manager.refresh(id, request.signal); break
        case 'settings': await manager.configureModel(id, body.model, body.settings); break
        case 'logout': await manager.logout(id); break
        case 'remove': await manager.remove(id); break
        default: return response({ error: '账号操作无效' }, 400)
      }
    }
    return response(manager.snapshot())
  } catch {
    // Protocol/filesystem errors can contain credentials or private paths.
    return response({ error: '操作未完成。请检查账号名称、登录状态及网络后重试。' }, 400)
  }
}
