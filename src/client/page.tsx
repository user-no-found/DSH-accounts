/** Native account workspace: safe snapshots, management commands and model catalog. */
import { useEffect, useRef, useState } from 'react'
import type { Snapshot } from '../shared/contracts.js'
import { AccountCard, type Command } from './card.js'
import { ModelOptions } from './model-settings.js'
import { CodexIcon } from './icon.js'
function parse(value: unknown): Snapshot {
  if (!value || typeof value !== 'object' || !('accounts' in value) || !Array.isArray(value.accounts)
    || !('provider' in value) || typeof value.provider !== 'string' || !('settings' in value) || !Array.isArray(value.settings)) throw new Error('账号数据格式无效')
  return value as Snapshot
}
export function AccountsPage() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null), [error, setError] = useState('')
  const [name, setName] = useState(''), [busy, setBusy] = useState(false), [selected, setSelected] = useState<string | null>(null)
  const pending = useRef(false), revision = useRef(0), alive = useRef(true)
  const load = async () => {
    if (pending.current) return
    const request = ++revision.current
    try {
      const response = await fetch('api/fndsh-codex/accounts', { cache: 'no-store' })
      if (!response.ok) throw new Error('无法读取账号，请检查与 FnDSH 的连接')
      const result = parse(await response.json())
      if (alive.current && request === revision.current) setSnapshot(result)
    } catch (error) { if (alive.current && request === revision.current) setError(error instanceof Error ? error.message : '无法读取账号') }
  }
  useEffect(() => {
    alive.current = true; void load()
    const timer = window.setInterval(() => void load(), 2500)
    return () => { alive.current = false; clearInterval(timer); revision.current++ }
  }, [])
  const command: Command = async (action, values = {}) => {
    if (pending.current) return false
    pending.current = true; setBusy(true); setError(''); revision.current++
    try {
      const response = await fetch('api/fndsh-codex/accounts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...values }) })
      const value = await response.json()
      if (!response.ok) throw new Error(typeof value.error === 'string' ? value.error : '账号操作失败')
      if (alive.current) {
        const next = parse(value); setSnapshot(next)
        if (action === 'create') { setName(''); setSelected(next.accounts.at(-1)?.id ?? null) }
      }
      return true
    } catch (error) { if (alive.current) setError(error instanceof Error ? error.message : '账号操作失败'); return false }
    finally { pending.current = false; if (alive.current) setBusy(false) }
  }
  const active = snapshot?.accounts.find(account => account.id === snapshot.activeAccountId)
  const viewed = snapshot?.accounts.find(account => account.id === selected) ?? active
  return <main className="fndsh-codex">
    <header className="cx-header"><div><span className="cx-eyebrow">FNDSH · OPENAI CODEX</span><h1>Codex 账号与模型</h1><p>连接 ChatGPT 账号，管理登录状态和可用模型。</p></div><button onClick={() => { setError(''); void load() }} disabled={busy}>↻ 刷新</button></header>
    <section className="cx-overview" aria-label="当前账号"><div className="cx-brand"><CodexIcon size={58} /></div><div><span>当前模型提供方</span><h2>{active?.label ?? '连接你的第一个账号'}</h2><p>{active ? `${active.email ?? 'ChatGPT'} · ${active.models.length} 个目录模型` : '登录后，模型会出现在 FnDSH 原生模型选择器中。'}</p></div><span className="cx-provider">{snapshot?.provider ?? 'Codex'}</span></section>
    {error && <div className="cx-error" role="alert">{error}</div>}
    <div className="cx-columns"><section className="cx-accounts"><div className="cx-section-title"><h2>账号</h2><span>{snapshot?.accounts.length ?? 0} 个账号</span></div>
      <form className="cx-add" onSubmit={event => { event.preventDefault(); void command('create', { label: name }) }}><input aria-label="账号名称" placeholder="为账号起个名字，例如：个人账号" value={name} onChange={event => setName(event.target.value)} maxLength={80} disabled={busy} /><button className="cx-primary" disabled={busy || !name.trim()}>＋ 添加账号</button></form>
      {!snapshot ? <div className="cx-empty">正在读取账号…</div> : snapshot.accounts.length === 0 ? <div className="cx-empty"><span className="cx-empty-icon">＋</span><h3>准备好连接了吗？</h3><p>添加账号后，选择设备码或浏览器登录。<br />授权全程在 OpenAI 官方页面完成。</p></div> : <div className="cx-account-list">{snapshot.accounts.map(account => <AccountCard key={account.id} account={account} active={account.id === snapshot.activeAccountId} selected={viewed?.id === account.id} busy={busy} command={command} showModels={() => setSelected(account.id)} />)}</div>}
    </section><aside className="cx-catalog"><div className="cx-section-title"><h2>模型目录</h2><span>{viewed?.models.length ?? 0}</span></div>
      {viewed ? <><div className="cx-catalog-owner"><strong>{viewed.label}</strong><button disabled={busy || viewed.status !== 'signed-in'} onClick={() => void command('refresh', { id: viewed.id })}>同步模型</button></div>
        {viewed.models.length ? <div className="cx-model-list">{viewed.models.map(model => <article className="cx-model" key={model.id}><div><h3>{model.name}</h3>{model.isDefault && <span className="cx-tag">默认</span>}</div><code>{model.id}</code>{model.description && <p>{model.description}</p>}<div className="cx-tags">{model.input.map(input => <span key={input}>{input === 'image' ? '图片' : '文本'}</span>)}{model.efforts.map(effort => <span key={effort}>{effort === 'none' ? '关闭思考' : effort}</span>)}</div><ModelOptions accountId={viewed.id} model={model} preference={snapshot?.settings.find(item => item.accountId === viewed.id && item.model === model.id)} busy={busy || viewed.status !== 'signed-in'} command={command} /></article>)}</div> : <div className="cx-empty"><p>登录后同步官方模型目录</p></div>}</> : <div className="cx-empty"><span className="cx-empty-icon">◇</span><h3>等待账号连接</h3><p>模型名称和思考强度由官方客户端返回。</p></div>}
      <p className="cx-footnote">切换账号会应用于后续模型请求。模型目录可能使用官方缓存，实际访问取决于账号权限。</p>
    </aside></div>
    <footer className="cx-footer"><span>由官方 Codex {snapshot?.codexVersion ?? ''} 提供登录与模型发现</span><span>登录状态仅保存在 FnDSH 主机</span></footer>
    {busy && <div className="cx-working" role="status">正在处理账号操作…</div>}
  </main>
}
