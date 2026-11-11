/** Expose DSH-configured balance snapshots and refresh operations. */
import type { DeepSeekManager } from './deepseek.js'
import { accountId } from './private-files.js'
import { object } from './protocol-values.js'
import { publicMessage } from './public-error.js'
import { mutationOriginAllowed, response } from './http.js'
export async function deepseekApi(manager: DeepSeekManager, request: Request): Promise<Response> {
  if (request.method === 'GET') { await manager.poll(); return response(manager.snapshot()) }
  if (request.method !== 'POST') return response({ error: '不支持的请求方法' }, 405)
  if (!mutationOriginAllowed(request)) return response({ error: '请求来源无效' }, 403)
  if (!request.headers.get('content-type')?.startsWith('application/json')) return response({ error: '需要 JSON 请求' }, 415)
  const text = await request.text()
  if (text.length > 8192) return response({ error: '请求内容过大' }, 413)
  try {
    const body = object(JSON.parse(text))
    if (body.action !== 'refresh' && body.action !== 'refresh-all' && body.action !== 'pause') return response({ error: '请在 DSH 模型配置中管理 API' }, 400)
    await manager.sync()
    if (body.action === 'refresh-all') await manager.refreshAll()
    else if (body.action === 'pause') await manager.pause(accountId(body.id), body.paused)
    else await manager.refresh(accountId(body.id))
    return response(manager.snapshot())
  } catch (error) { return response({ error: publicMessage(error, '操作未完成，请检查 DSH 中的 API 配置和网络后重试。') }, 400) }
}
