/** OpenCode Go accounts, official allowance and the live official model catalog. */
import { useState } from 'react'
import { formatDateTime } from '../shared/time.js'
import type { OpenCodeAccountView, OpenCodeModel, OpenCodeSnapshot, OpenCodeUsageView } from '../shared/opencode.js'
import type { Command } from './commands.js'
import { OpenCodeUsage } from './opencode-usage.js'
import { useSnapshot } from './snapshots.js'
import { statusText } from './status-text.js'
function parse(value: unknown): OpenCodeSnapshot {
  if (typeof value !== 'object' || value === null || !('accounts' in value) || !Array.isArray(value.accounts)
    || !('provider' in value) || typeof value.provider !== 'string' || !('models' in value) || !Array.isArray(value.models)
    || !('usage' in value) || typeof value.usage !== 'object' || value.usage === null) throw new Error('OpenCode 数据格式无效')
  return value as OpenCodeSnapshot
}
function AccountCard({ account, usage, active, busy, command }: {
  account: OpenCodeAccountView; usage: OpenCodeUsageView | undefined; active: boolean; busy: boolean; command: Command
}) {
  const [name, setName] = useState(account.label), [editing, setEditing] = useState(false), [removing, setRemoving] = useState(false)
  const run = (action: string, values: Record<string, unknown> = {}) => command(action, { ...values, id: account.id })
  return <article className={`cx-account ${active ? 'selected' : ''}`} aria-label={account.label}>
    <div className="cx-account-head"><div className="cx-avatar">{account.label.slice(0, 1).toUpperCase()}</div>
      <div className="cx-account-identity">{editing ? <form onSubmit={event => {
        event.preventDefault(); void run('rename', { label: name }).then(ok => { if (ok) setEditing(false) })
      }}><input aria-label="新的 OpenCode 账号名称" value={name} onChange={event => setName(event.target.value)} maxLength={80} autoFocus /><button disabled={busy}>保存</button><button type="button" onClick={() => setEditing(false)}>取消</button></form>
        : <h3>{account.label}<button className="cx-icon-button" aria-label={`重命名 ${account.label}`} onClick={() => { setName(account.label); setEditing(true) }} disabled={busy}>✎</button></h3>}
        <p>{account.email ?? '通过 OpenCode Console 设备码登录'}{account.orgName ? ` · ${account.orgName}` : ''}</p></div>
      <span className={`cx-status ${account.paused ? 'paused' : account.status}`}>{account.paused ? '已暂停' : statusText(account.status)}</span></div>
    {account.error && <p className="cx-notice" role="status">{account.error}</p>}
    {account.login && <div className="cx-login" role="status"><strong>在 OpenCode Console 完成设备授权</strong>
      <div className="cx-device-code"><code>{account.login.userCode}</code><button type="button" onClick={() => { void navigator.clipboard.writeText(account.login!.userCode).catch(() => undefined) }}>复制</button></div>
      <a className="cx-primary cx-open" href={account.login.url} target="_blank" rel="noopener noreferrer">打开 OpenCode 授权页 ↗</a>
      <p>授权会绑定当前 workspace；设备码于 {formatDateTime(account.login.expiresAt)} 过期。</p>
      <button onClick={() => void run('cancel')} disabled={busy}>取消登录</button></div>}
    <div className="cx-actions">{account.status === 'signed-in' ? <>
      {account.paused
        ? <button className="cx-primary" disabled={busy} onClick={() => void run('pause', { paused: false })}>恢复使用</button>
        : <button className={active ? '' : 'cx-primary'} disabled={busy || active} onClick={() => void run('select')}>{active ? '正在使用' : '设为当前账号'}</button>}
      <button onClick={() => void run('refresh')} disabled={busy || account.paused}>刷新额度</button>
      {!account.paused && <button onClick={() => void run('pause', { paused: true })} disabled={busy}>暂停使用</button>}
      <button onClick={() => void run('logout')} disabled={busy}>退出登录</button>
    </> : account.status !== 'pending' ? <button className="cx-primary" onClick={() => void run('login', { method: 'device' })} disabled={busy}>设备码登录</button> : null}
      <button className="cx-delete" onClick={() => setRemoving(true)} disabled={busy}>删除</button>
    </div>
    {account.status === 'signed-in' && <>{account.paused && <p className="cx-footnote">已暂停：保留最后一次额度与重置时间，不再自动查询。</p>}<OpenCodeUsage usage={usage} busy={busy || account.paused} refresh={() => void run('refresh')} /></>}
    {removing && <div className="cx-remove" role="alertdialog" aria-label="删除 OpenCode 账号确认"><p>删除「{account.label}」并移除本机保存的登录凭据？</p><div className="cx-actions"><button className="cx-danger" disabled={busy} onClick={() => void run('remove')}>确认删除</button><button onClick={() => setRemoving(false)} disabled={busy}>保留账号</button></div></div>}
  </article>
}
const price = (value: number): string => `$${value.toFixed(2)}`
const factor = (value: number): string => Number.isInteger(value) ? String(value) : value.toFixed(2)
function PriceLine({ model }: { model: OpenCodeModel }) {
  const base = model.cost
  if (!base.input && !base.output && !model.costTiers.length && !model.costMultipliers.length) return null
  return <div className="cx-price">
    <p>每百万 Token：输入 {price(base.input)} · 输出 {price(base.output)} · 缓存读 {price(base.cacheRead)}{base.cacheWrite ? ` · 缓存写 ${price(base.cacheWrite)}` : ''}</p>
    {model.costTiers.map(tier => <p key={tier.inputTokensAbove}>超过 {(tier.inputTokensAbove / 1000).toFixed(0)}K 上下文：输入 {price(tier.input)} · 输出 {price(tier.output)}</p>)}
    {model.costMultipliers.map((multiplier, index) => <p key={`${multiplier.when}-${index}`}>价格倍率 ×{factor(multiplier.factor)}（{multiplier.when}）</p>)}
  </div>
}
function ModelCard({ model }: { model: OpenCodeModel }) {
  const thinking = model.toggle ? '可开关思考' : model.budget ? '思考预算' : null
  return <article className="cx-model"><div><h3>{model.name}</h3></div><code>{model.id}</code>
    {model.description && <p>{model.description}</p>}
    <div className="cx-tags"><span>{(model.contextWindow / 1000).toFixed(0)}K 上下文</span><span>{model.input.includes('image') ? '文本 + 图片' : '文本'}</span>
      {model.inputLimit !== null && <span>输入上限 {(model.inputLimit / 1000).toFixed(0)}K</span>}
      {thinking && <span>{thinking}</span>}
      {model.efforts.map(effort => <span key={effort}>{effort === 'none' ? '关闭思考' : effort}</span>)}</div>
    <PriceLine model={model} /></article>
}
export function OpenCodePanel() {
  const { snapshot, error, busy, command } = useSnapshot('api/fndsh-accounts/opencode', parse, 2500)
  const [name, setName] = useState('')
  const active = snapshot?.accounts.find(account => account.id === snapshot.activeAccountId)
  return <section className="cx-opencode-panel">
    <header className="cx-header"><div><h2>OpenCode</h2><p>OpenCode Go 订阅账号、官方额度与官方模型目录。</p></div><button onClick={() => void command('refresh-all')} disabled={busy}>↻ 刷新全部额度</button></header>
    <section className="cx-overview" aria-label="当前 OpenCode 账号"><div className="cx-brand">OC</div><div><span>当前模型提供方</span><h2>{active?.label ?? (snapshot ? '连接你的 OpenCode 订阅' : '正在读取账号…')}</h2><p>{active ? `${active.orgName ?? 'OpenCode workspace'} · ${active.email ?? 'OpenCode Console'}` : snapshot ? '登录后，Go 模型会出现在 DSH 原生模型选择器中。' : '正在读取本机保存的 OpenCode 账号。'}</p></div><span className="cx-provider">{snapshot?.provider ?? 'OpenCode Go'}</span>
      {snapshot?.usageURL && <a className="cx-open" href={snapshot.usageURL} target="_blank" rel="noopener noreferrer">Console 用量页 ↗</a>}</section>
    {error && <div className="cx-error" role="alert">{error}</div>}
    <div className="cx-columns"><section className="cx-accounts"><div className="cx-section-title"><h2>账号</h2><span>{snapshot ? `${snapshot.accounts.length} 个账号` : '读取中'}</span></div>
      <form className="cx-add" onSubmit={event => { event.preventDefault(); void command('create', { label: name }).then(ok => { if (ok) setName('') }) }}>
        <input aria-label="OpenCode 账号名称" placeholder="为账号起个名字，例如：个人订阅" value={name} onChange={event => setName(event.target.value)} maxLength={80} disabled={busy} />
        <button className="cx-primary" disabled={busy || !name.trim()}>＋ 添加账号</button></form>
      {!snapshot ? <div className="cx-empty">正在读取 OpenCode 账号…</div> : snapshot.accounts.length === 0 ? <div className="cx-empty"><span className="cx-empty-icon">＋</span><h3>连接你的 OpenCode 订阅</h3><p>添加账号后使用设备码登录，授权在 OpenCode Console 官方页面完成。<br />登录后即可查看 Go 额度并用官方模型推理。</p></div>
        : <div className="cx-account-list">{snapshot.accounts.map(account => <AccountCard key={account.id} account={account} usage={snapshot.usage?.[account.id]} active={account.id === snapshot.activeAccountId} busy={busy} command={command} />)}</div>}
    </section><aside className="cx-catalog"><div className="cx-section-title"><h2>官方模型目录</h2><span>{snapshot?.models.length ?? 0}</span></div>
      {snapshot?.modelsError && <p className="cx-notice" role="status">{snapshot.modelsError}
        {snapshot.modelsErrorURL && <> · <a href={snapshot.modelsErrorURL} target="_blank" rel="noopener noreferrer">重新进行 SSO 登录 ↗</a></>}</p>}
      {snapshot?.models.length ? <div className="cx-model-list">{snapshot.models.map(model => <ModelCard key={model.id} model={model} />)}</div>
        : <div className="cx-empty"><span className="cx-empty-icon">◇</span><h3>{snapshot?.modelsState === 'failed' ? '无法读取可用模型' : snapshot?.modelsState === 'loading' ? '读取账号可用模型…' : snapshot?.activeAccountId ? '当前账号没有可用的 Go 模型' : '登录后获取可用模型'}</h3><p>{snapshot?.modelsState === 'loading' ? '正在读取 OpenCode Console 账号配置。' : '可用模型由登录账号的 OpenCode Console 配置决定，未登录不显示。'}</p></div>}
      <p className="cx-footnote">可用模型来自登录账号的 OpenCode Console 配置，并与官方 Go 目录交叉得到上下文与思考档位；免费模型默认不在此列出。</p>
    </aside></div>
    <footer className="cx-footer"><span>登录通过 OpenCode Console 设备码完成，凭据保存在 DSH 凭据服务</span><span>推理请求直接发往 OpenCode 官方 Go 网关</span></footer>
    {busy && <div className="cx-working" role="status">正在处理 OpenCode 操作…</div>}
  </section>
}
