/** Shared FnDSH source directory; saving deploys every installed plugin's optional payload. */
import { useEffect, useState } from 'react'
import { useSnapshot } from './snapshots.js'
interface View { source: string | null; valid: boolean; message: string; deployed?: string[] }
function parse(value: unknown): View {
  if (!value || typeof value !== 'object' || !('message' in value)) throw new Error('DSH 源码状态格式无效')
  const row = value as Record<string, unknown>
  return { source: typeof row.source === 'string' ? row.source : null, valid: row.valid === true,
    message: String(row.message ?? ''), deployed: Array.isArray(row.deployed) ? row.deployed.map(String) : [] }
}
export function DshSourcePanel() {
  const { snapshot, error, busy, command } = useSnapshot('api/fndsh-accounts/dsh-source', parse, 5000)
  const [path, setPath] = useState('')
  useEffect(() => { if (snapshot) setPath(snapshot.source ?? '') }, [snapshot?.source])
  return <section className="cx-dsh-source">
    <header className="cx-header"><div><h2>DSH 源码目录</h2><p>保存后检查已安装插件的可选源码，只创建缺少的 DSH/optional 目录。</p></div></header>
    <p className="cx-footnote">已有目录不会覆盖或删除，也不会初始化或提交 Git。内容有差异时报告冲突，请手动合并。</p>
    <div className="cx-add">
      <input aria-label="FnDSH 源码目录" placeholder="输入 DSH 源码目录" value={path} onChange={event => setPath(event.target.value)} disabled={busy} />
      <button className="cx-primary" disabled={busy || !path.trim()} onClick={() => void command('save', { source: path.trim() })}>保存并同步</button>
      {snapshot?.source && <button disabled={busy} onClick={() => void command('clear')}>清除</button>}
    </div>
    {snapshot?.source && <p className={snapshot.valid ? 'cx-footnote' : 'cx-error'}>{snapshot.message}</p>}
    {snapshot?.source && <p className="cx-footnote">当前共享路径：<code>{snapshot.source}</code></p>}
    {error && <p className="cx-error" role="alert">{error}</p>}
  </section>
}
