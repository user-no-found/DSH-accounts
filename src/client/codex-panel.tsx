/** Native account workspace: safe snapshots, management commands and model catalog. */
import { useState } from 'react'
import type { Snapshot } from '../shared/contracts.js'
import { AccountCard } from './card.js'
import type { Command } from './commands.js'
import { ModelOptions } from './model-settings.js'
import { CodexIcon } from './icon.js'
import { useSnapshot } from './snapshots.js'
function parse(value: unknown): Snapshot {
  if (!value || typeof value !== 'object' || !('accounts' in value) || !Array.isArray(value.accounts)
    || !('provider' in value) || typeof value.provider !== 'string' || !('settings' in value) || !Array.isArray(value.settings)) throw new Error('账号数据格式无效')
  return value as Snapshot
}
export function CodexPanel() {
  const { snapshot, error, busy, command: send } = useSnapshot('api/fndsh-accounts/accounts', parse, 2500)
  const [name, setName] = useState(''), [selected, setSelected] = useState<string | null>(null)
  const command: Command = async (action, values = {}) => {
    const success = await send(action, values)
    if (success && action === 'create') { setName(''); setSelected(null) }
    return success
  }
  const active = snapshot?.accounts.find(account => account.id === snapshot.activeAccountId)
  const viewed = snapshot?.accounts.find(account => account.id === selected) ?? active
  return <section className="cx-codex-panel">
    <header className="cx-header"><div><h2>Codex</h2><p>官方登录、账号额度与重置卡。</p></div><button onClick={() => void command('refresh-all')} disabled={busy}>↻ 刷新全部账号</button></header>
    <section className="cx-overview" aria-label="当前账号"><div className="cx-brand"><CodexIcon size={58} /></div><div><span>当前模型提供方</span><h2>{active?.label ?? (snapshot ? '连接你的第一个账号' : '正在读取账号…')}</h2><p>{active ? `${active.email ?? 'ChatGPT'} · ${active.models.length} 个目录模型` : snapshot ? '登录后，模型会出现在 DSH 原生模型选择器中。' : '正在读取 DSH 保存的账号信息。'}</p></div><span className="cx-provider">{snapshot?.provider ?? 'Codex'}</span></section>
    {error && <div className="cx-error" role="alert">{error}</div>}
    <div className="cx-columns"><section className="cx-accounts"><div className="cx-section-title"><h2>账号</h2><span>{snapshot ? `${snapshot.accounts.length} 个账号` : '读取中'}</span></div>
      <form className="cx-add" onSubmit={event => { event.preventDefault(); void command('create', { label: name }) }}><input aria-label="账号名称" placeholder="为账号起个名字，例如：个人账号" value={name} onChange={event => setName(event.target.value)} maxLength={80} disabled={busy} /><button className="cx-primary" disabled={busy || !name.trim()}>＋ 添加账号</button></form>
      {!snapshot ? <div className="cx-empty">正在读取账号…</div> : snapshot.accounts.length === 0 ? <div className="cx-empty"><span className="cx-empty-icon">＋</span><h3>准备好连接了吗？</h3><p>添加账号后，选择设备码或浏览器登录。<br />授权全程在 OpenAI 官方页面完成。</p></div> : <div className="cx-account-list">{snapshot.accounts.map(account => <AccountCard key={account.id} account={account} usage={snapshot.usage?.[account.id]} active={account.id === snapshot.activeAccountId} selected={viewed?.id === account.id} busy={busy} command={command} showModels={() => setSelected(account.id)} />)}</div>}
    </section><aside className="cx-catalog"><div className="cx-section-title"><h2>模型目录</h2><span>{viewed?.models.length ?? 0}</span></div>
      {viewed ? <><div className="cx-catalog-owner"><strong>{viewed.label}</strong><button disabled={busy || viewed.status !== 'signed-in'} onClick={() => void command('refresh', { id: viewed.id })}>同步模型</button></div>
        {viewed.models.length ? <div className="cx-model-list">{viewed.models.map(model => <article className="cx-model" key={model.id}><div><h3>{model.name}</h3>{model.isDefault && <span className="cx-tag">默认</span>}</div><code>{model.id}</code>{model.description && <p>{model.description}</p>}<div className="cx-tags">{model.input.map(input => <span key={input}>{input === 'image' ? '图片' : '文本'}</span>)}{model.efforts.map(effort => <span key={effort}>{effort === 'none' ? '关闭思考' : effort}</span>)}</div><ModelOptions accountId={viewed.id} model={model} preference={snapshot?.settings.find(item => item.accountId === viewed.id && item.model === model.id)} busy={busy || viewed.status !== 'signed-in'} command={command} /></article>)}</div> : <div className="cx-empty"><p>登录后同步官方模型目录</p></div>}</> : <div className="cx-empty"><span className="cx-empty-icon">◇</span><h3>等待账号连接</h3><p>模型名称和思考强度由官方客户端返回。</p></div>}
      <p className="cx-footnote">切换账号会应用于后续模型请求。模型目录可能使用官方缓存，实际访问取决于账号权限。</p>
    </aside></div>
    <footer className="cx-footer"><span>由官方 Codex {snapshot?.codexVersion ?? ''} 提供登录与模型发现</span><span>登录状态仅保存在 DSH 主机</span></footer>
    {busy && <div className="cx-working" role="status">正在处理账号操作…</div>}
  </section>
}
