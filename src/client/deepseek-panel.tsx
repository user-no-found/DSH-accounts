/** Display balances for official DeepSeek APIs already configured in DSH. */
import { formatDateTime, formatTime } from '../shared/time.js'
import type { DeepSeekKeyView, DeepSeekSnapshot } from '../shared/deepseek.js'
import type { Command } from './commands.js'
import { useSnapshot } from './snapshots.js'

function money(value: string, currency: string): string {
  return new Intl.NumberFormat('zh-CN', { style: 'currency', currency, maximumFractionDigits: 6 }).format(Number(value))
}
function KeyCard({ entry, busy, command }: { entry: DeepSeekKeyView; busy: boolean; command: Command }) {
  return <article className="cx-account cx-deepseek-key" aria-label={entry.label}>
    <div className="cx-account-head"><div className="cx-account-identity">
      <h3>{entry.label}</h3>
      <p>{entry.maskedKey}</p></div><span className={`cx-status ${entry.paused ? 'paused' : ''}`}>{entry.paused ? '已暂停' : entry.status === 'ready' ? '已更新' : entry.status === 'failed' ? '查询失败' : '等待查询'}</span></div>
    <p className="cx-footnote">DSH 模型配置：{entry.sources.join('、')}{entry.paused ? ' · 已暂停余额查询，保留最后一次结果' : ''}</p>
    {entry.error && <p className="cx-notice" role="status">{entry.error}</p>}
    <div className="cx-wallets">{entry.wallets.map(wallet => <div className="cx-wallet" key={wallet.currency}>
      <span>账号可用余额 · {wallet.currency}</span><strong>{money(wallet.total, wallet.currency)}</strong>
      <p>充值余额 {money(wallet.toppedUp, wallet.currency)} · 赠金 {money(wallet.granted, wallet.currency)}</p>
    </div>)}</div>
    {!entry.wallets.length && <p>尚未获取余额</p>}
    <section className="cx-daily" aria-label="今日推算收支"><div className="cx-section-title"><h3>今日收支</h3><span>推算 · {entry.today.date}</span></div>
      {entry.today.wallets.length ? entry.today.wallets.map(wallet => <div className="cx-daily-wallet" key={wallet.currency}>
        <div><span>今日花费</span><strong>{money(wallet.spent, wallet.currency)}</strong></div>
        <div><span>今日充值</span><strong className="cx-income">＋{money(wallet.topUp, wallet.currency)}</strong></div>
        {Number(wallet.grantIncrease) > 0 && <div><span>赠金增加</span><strong>{money(wallet.grantIncrease, wallet.currency)}</strong></div>}
      </div>) : <p>开始记录余额，下一次成功查询后计算收支。</p>}
      <p className="cx-footnote">按查询间隔归集到结束日期 · {entry.today.timezone}{entry.today.observedSince ? ` · 从 ${formatDateTime(entry.today.observedSince)} 开始观察` : ''}</p>
    </section>
    <p className="cx-footnote">{entry.updatedAt ? `成功更新于 ${formatDateTime(entry.updatedAt)}` : '尚无成功查询'}{entry.available === false ? ' · 官方返回：余额不足以供 API 调用' : ''}</p>
    <div className="cx-actions"><button disabled={busy || entry.paused} onClick={() => void command('refresh', { id: entry.id })}>刷新余额</button>
      <button disabled={busy} onClick={() => void command('pause', { id: entry.id, paused: !entry.paused })}>{entry.paused ? '恢复查询' : '暂停查询'}</button></div>
    <details className="cx-activity"><summary>今日余额变化明细</summary>{entry.today.changes.length ? [...entry.today.changes].reverse().map((change, index) => <div className="cx-balance-change" key={`${change.at}-${change.currency}-${index}`}>
      <span>{formatTime(change.at)} {change.crossesDay ? '· 跨日区间' : ''}</span>
      <p>{money(change.previous, change.currency)} → {money(change.current, change.currency)}</p>
      <p>推算花费 {money(change.spent, change.currency)}{Number(change.topUp) > 0 ? ` · 充值 ${money(change.topUp, change.currency)}` : ''}{Number(change.grantIncrease) > 0 ? ` · 赠金增加 ${money(change.grantIncrease, change.currency)}` : ''}</p>
    </div>) : <p>暂时没有可计算的余额变化</p>}</details>
  </article>
}
function readSnapshot(value: unknown): DeepSeekSnapshot {
  if (typeof value !== 'object' || value === null || !('keys' in value) || !Array.isArray(value.keys)) throw new Error('余额数据格式无效')
  return value as DeepSeekSnapshot
}
export function DeepSeekPanel() {
  const { snapshot, error, busy, command } = useSnapshot('api/fndsh-accounts/deepseek', readSnapshot, 10000)
  return <section className="cx-deepseek-panel">
    <header className="cx-header"><div><h2>DeepSeek</h2><p>读取 DSH 已配置的官方 DeepSeek API，查询所属账号的总余额。</p></div><button disabled={busy} onClick={() => void command('refresh-all')}>↻ 刷新全部余额</button></header>
    <p className="cx-footnote">每 {snapshot ? snapshot.refreshSeconds / 3600 : 1} 小时自动刷新，也可手动刷新。充值按 {snapshot?.topUpUnit ?? 10} 的倍数识别，收支为余额变化推算。同一 DeepSeek 账号下的多个 Key 共用余额。</p>
    {error && <p className="cx-error" role="alert">{error}</p>}
    {snapshot?.sourceError && <p className="cx-error" role="alert">{snapshot.sourceError}</p>}
    {snapshot ? snapshot.keys.length ? <div className="cx-account-list">{snapshot.keys.map(entry => <KeyCard key={entry.id} entry={entry} busy={busy} command={command} />)}</div> : !snapshot.sourceError && <div className="cx-empty"><h3>尚未配置 DeepSeek API</h3><p>请先在 DSH 模型配置中添加官方 DeepSeek API，余额会自动显示在这里。</p></div> : <p>正在读取余额…</p>}
    {busy && <div className="cx-working" role="status">正在查询 DeepSeek…</div>}
  </section>
}
