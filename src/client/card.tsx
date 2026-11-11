/** Display safe account details and collect explicit management intents. */
import { useState } from 'react'
import type { AccountView } from '../shared/contracts.js'
import type { CodexAccountStatus } from '../shared/account-status.js'
import { AccountUsage } from './account-usage.js'
import type { Command } from './commands.js'
import { statusText } from './status-text.js'
export function AccountCard({ account, usage, active, selected, busy, command, showModels }: {
  account: AccountView; usage?: CodexAccountStatus; active: boolean; selected: boolean; busy: boolean; command: Command; showModels(): void
}) {
  const [editing, setEditing] = useState(false), [name, setName] = useState(account.label), [removing, setRemoving] = useState(false)
  const run = (action: string, values: Record<string, unknown> = {}) => command(action, { ...values, id: account.id })
  const status = statusText(account.status)
  return <article className={`cx-account ${selected ? 'selected' : ''}`} aria-label={account.label}>
    <div className="cx-account-head"><div className="cx-avatar">{account.label.slice(0, 1).toUpperCase()}</div>
      <div className="cx-account-identity">{editing ? <form onSubmit={event => {
        event.preventDefault(); void run('rename', { label: name }).then(ok => { if (ok) setEditing(false) })
      }}><input aria-label="新的账号名称" value={name} onChange={event => setName(event.target.value)} maxLength={80} autoFocus /><button disabled={busy}>保存</button><button type="button" onClick={() => setEditing(false)}>取消</button></form>
        : <h3>{account.label}<button className="cx-icon-button" aria-label={`重命名 ${account.label}`} onClick={() => { setName(account.label); setEditing(true) }} disabled={busy}>✎</button></h3>}
        <p>{account.email ?? '通过 OpenAI 官方页面完成登录'}</p></div>
      <span className={`cx-status ${account.paused ? 'paused' : account.status}`}>{account.paused ? '已暂停' : status}</span>
    </div>
    <div className="cx-account-facts"><span>{account.plan ? account.plan.toUpperCase() : 'ChatGPT 账号'}</span><span>{account.paused ? '暂停中 · 保留最后额度' : active ? '● 当前使用' : '独立登录状态'}</span></div>
    {account.error && <p className="cx-notice" role="status">{account.error}</p>}
    {account.login && <div className="cx-login" role="status"><strong>{account.login.method === 'device' ? '在官方页面输入设备码' : '在浏览器中完成授权'}</strong>
      {account.login.code && <div className="cx-device-code"><code>{account.login.code}</code><button type="button" onClick={() => { void navigator.clipboard.writeText(account.login!.code!).catch(() => undefined) }}>复制</button></div>}
      <a className="cx-primary cx-open" href={account.login.url} target="_blank" rel="noopener noreferrer">打开 OpenAI 登录页 ↗</a>
      <p>{account.login.method === 'device' ? '首次使用可在 ChatGPT 安全设置中开启设备码登录。' : '浏览器登录需要能访问 DSH 主机的 localhost 回调；远程访问建议使用设备码。'}</p>
      <button onClick={() => void run('cancel')} disabled={busy}>取消登录</button></div>}
    <div className="cx-actions">{account.status === 'signed-in' ? <>
      {account.paused
        ? <button className="cx-primary" disabled={busy} onClick={() => void run('pause', { paused: false })}>恢复使用</button>
        : <button className={active ? '' : 'cx-primary'} disabled={busy || active} onClick={() => void run('select')}>{active ? '正在使用' : '设为当前账号'}</button>}
      <button onClick={showModels} disabled={busy}>模型 {account.models.length}</button>
      <button onClick={() => void run('refresh')} disabled={busy || account.paused}>刷新状态</button>
      {!account.paused && <button onClick={() => void run('pause', { paused: true })} disabled={busy}>暂停使用</button>}
      <button onClick={() => void run('logout')} disabled={busy}>退出登录</button>
    </> : !account.login && <>
      <button className="cx-primary" onClick={() => void run('login', { method: 'device' })} disabled={busy}>设备码登录</button>
      <button onClick={() => void run('login', { method: 'browser' })} disabled={busy}>浏览器登录</button>
      <button onClick={() => void run('refresh')} disabled={busy}>检查登录</button>
    </>}
      <button className="cx-delete" onClick={() => setRemoving(true)} disabled={busy}>删除</button>
    </div>
    {account.status === 'signed-in' && <AccountUsage id={account.id} state={usage} busy={busy || account.paused} command={command} />}
    {removing && <div className="cx-remove" role="alertdialog" aria-label="删除账号确认"><p>删除「{account.label}」及其保存在本机的登录状态？</p><div className="cx-actions"><button className="cx-danger" disabled={busy} onClick={() => void run('remove')}>确认删除</button><button onClick={() => setRemoving(false)} disabled={busy}>保留账号</button></div></div>}
  </article>
}
