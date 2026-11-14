/** Shared FnDSH source directory; other plugins read the same host-source.json. */
import { useEffect, useState } from 'react'
import { useSnapshot } from './snapshots.js'
interface View { source: string | null; valid: boolean; message: string }
function parse(value: unknown): View {
  if (!value || typeof value !== 'object' || !('message' in value)) throw new Error('DSH 源码状态格式无效')
  const row = value as Record<string, unknown>
  return { source: typeof row.source === 'string' ? row.source : null, valid: row.valid === true, message: String(row.message ?? '') }
}
export function DshSourcePanel() {
  const { snapshot, error, busy, command } = useSnapshot('api/fndsh-accounts/dsh-source', parse, 5000)
  const [path, setPath] = useState('')
  useEffect(() => { if (snapshot?.source) setPath(snapshot.source) }, [snapshot?.source])
  return <section className="cx-dsh-source">
    <header className="cx-header"><div><h2>DSH 源码</h2><p>所有需要 FnDSH 源码的插件共用这一个目录。</p></div></header>
    <p className="cx-footnote">只需要填写 FnDSH 源码根目录，例如 <code>/home/sun/FnDSH</code>；保存后其他插件读取同一个路径，不再各自设置。</p>
    <div className="cx-add">
      <input aria-label="FnDSH 源码目录" placeholder="/home/sun/FnDSH" value={path} onChange={event => setPath(event.target.value)} disabled={busy} />
      <button className="cx-primary" disabled={busy || !path.trim()} onClick={() => void command('save', { source: path.trim() })}>保存路径</button>
      {snapshot?.source && <button disabled={busy} onClick={() => void command('clear')}>清除</button>}
    </div>
    {snapshot && <p className={snapshot.valid ? 'cx-footnote' : 'cx-error'}>{snapshot.message}</p>}
    {snapshot?.source && <p className="cx-footnote">当前共享路径：<code>{snapshot.source}</code></p>}
    {error && <p className="cx-error" role="alert">{error}</p>}
  </section>
}
