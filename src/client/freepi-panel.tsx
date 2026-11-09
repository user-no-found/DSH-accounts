/** Experimental free-pi account card: GitHub device login, sponsored usage, official-style catalog. */
import { useEffect, useRef, useState } from 'react'
import type { FreePiSnapshot } from '../shared/freepi.js'
import { useSnapshot } from './snapshots.js'

async function copyText(value: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(value); return true } catch { /* HTTP/LAN browsers have no clipboard API */ }
  const input = document.createElement('textarea'); input.value = value; input.style.position = 'fixed'; input.style.opacity = '0'
  document.body.append(input); input.select()
  try { return document.execCommand('copy') } finally { input.remove() }
}
function parse(value: unknown): FreePiSnapshot {
  if (typeof value !== 'object' || value === null || !('state' in value) || !('models' in value) || !Array.isArray(value.models)) throw new Error('Free Pi 数据格式无效')
  return value as FreePiSnapshot
}
const credits = (value: number | undefined): string => value === undefined ? '—' : value.toLocaleString('en-US')
export function FreePiPanel() {
  const { snapshot, error, busy, command } = useSnapshot('api/fndsh-accounts/freepi', parse, 5000)
  const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle')
  const disabled = snapshot?.state === 'disabled'
  const pending = snapshot?.state === 'pending'
  const ready = snapshot?.state === 'ready'
  const ad = snapshot?.ad
  const adRef = useRef<HTMLElement | null>(null), shown = useRef('')
  const runCommand = useRef(command)
  runCommand.current = command
  // Report the impression as soon as the card is genuinely visible; the ad itself stays
  // mounted until the Host serves a newer one.
  useEffect(() => {
    const element = adRef.current
    if (!element || !ad || shown.current === ad.id) return
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting && entry.intersectionRatio >= 0.5 && shown.current !== ad.id) {
          shown.current = ad.id
          observer.disconnect()
          void runCommand.current('ad-shown')
          return
        }
      }
    }, { threshold: [0.5] })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ad?.id])
  return <section className="cx-freepi-panel">
    <header className="cx-header"><div><h2>Free Pi</h2><p>实验性第三方赞助代理：GitHub 登录。免费额度由广告和会话训练数据支付；广告只在 Free Pi 面板展示，不会进入对话或请求。不是官方模型 API。</p></div>
      <button onClick={() => void command('refresh')} disabled={busy || disabled}>↻ 刷新</button></header>
    {error && <p className="cx-error" role="alert">{error}</p>}
    {snapshot?.error && <p className="cx-notice" role="status">{snapshot.error}</p>}
    {disabled && <section className="cx-consent"><h3>已在配置中关闭</h3><p>当前 profile 设置了 <code>freePiEnabled: false</code>，Free Pi 提供方、登录入口与额度查询都不会启用。修改配置并重新启用插件后恢复。</p></section>}
    {!disabled && !pending && !ready && <section className="cx-consent"><h3>使用前确认</h3><p>接受后，推理免费；广告商可能收到最近对话片段；prompt、代码、文件和模型回复会保存为 trace 用于训练，并可能共享或出售给第三方；接受后没有 opt-out。free-pi 仍是 alpha，不保证可用性。</p>
      <p>登录后，本面板会在你查看时展示一张 free-pi 广告，并按真实展示上报曝光（不隐藏渲染）；广告不会写入对话、请求或上下文。</p>
      <button className="cx-primary" onClick={() => void command('login')} disabled={busy}>同意并登录 GitHub</button></section>}
    {pending && snapshot.login && <section className="cx-login" role="status"><strong>在 GitHub 完成设备授权</strong><p>打开下面的 GitHub 页面，输入设备码并授权。</p>
      <div className="cx-device-code"><input aria-label="GitHub 设备码" readOnly value={snapshot.login.userCode} onFocus={event => event.currentTarget.select()} /><button onClick={() => void copyText(snapshot.login!.userCode).then(ok => setCopied(ok ? 'ok' : 'fail'))}>{copied === 'ok' ? '已复制' : copied === 'fail' ? '复制失败' : '复制'}</button></div>
      <a className="cx-primary cx-open" href={snapshot.login.url} target="_blank" rel="noopener noreferrer">打开 GitHub 授权页 ↗</a>
      <p>授权完成后本页会自动继续；设备码于 {new Date(snapshot.login.expiresAt).toLocaleTimeString()} 过期。若 GitHub 已显示 connected 但这里没变化，点“检查授权”。</p>
      <div className="cx-actions"><button className="cx-primary" onClick={() => void command('poll')} disabled={busy}>检查授权</button><button onClick={() => void command('logout')} disabled={busy}>取消登录</button></div></section>}
    {ready && <>
      <div className="cx-overview"><div><span className="cx-eyebrow">赞助代理</span><h3>已连接 GitHub</h3><p>Free Pi 当前模型目录 {snapshot.models.length} 项；请求走 api.freepi.ai。</p></div>
        <button onClick={() => void command('logout')} disabled={busy}>退出登录</button></div>
      <div className="cx-columns"><section className="cx-accounts"><div className="cx-section-title"><h2>今日用量</h2><span>{snapshot.usage?.tier ?? 'free'}</span></div>
        <div className="cx-overview"><div><span className="cx-eyebrow">免费额度</span><h3>{credits(snapshot.usage?.remainingCreditsToday)} / {credits(snapshot.usage?.allowanceCredits)} credits</h3>
          <p>购买余额 {credits(snapshot.usage?.creditCredits)} credits{snapshot.usage?.refillAt ? ` · 重置于 ${new Date(snapshot.usage.refillAt).toLocaleString()}` : ''}</p>
          <p>今日 Token：{credits(snapshot.usage?.promptTokensToday)} 输入 / {credits(snapshot.usage?.completionTokensToday)} 输出</p></div></div>
        <p className="cx-footnote">额度字段来自 free-pi 的 /me/stats；数值可能随上游调整。广告位持续展示；首次进入可视区时上报真实曝光，广告内容不会进入对话或请求。不要把私有代码或凭据发到这个代理。</p>
        {ad && <aside className="cx-ad" ref={adRef} style={{ borderLeftColor: ad.accent }}>
          <span className="cx-eyebrow">赞助 · {ad.source === 'gravity' ? 'Gravity' : 'free-pi'}</span>
          <h3>{ad.headline}</h3><p>{ad.body}</p>
          <a href={ad.clickUrl} target="_blank" rel="noopener noreferrer sponsored">{ad.cta} ↗</a></aside>}
        {!ad && snapshot.adState === 'empty' && <p className="cx-footnote">赞助位：当前没有投放。</p>}
        {!ad && snapshot.adState === 'error' && <p className="cx-footnote">赞助位：读取失败，稍后重试。</p>}</section>
      <section className="cx-models"><div className="cx-section-title"><h2>模型目录</h2><span>{snapshot.models.length}</span></div>
        <div className="cx-model-list">{snapshot.models.map(model => <article className="cx-model" key={model.id}><div><h3>{model.name}</h3></div><code>{model.id}</code>
          <div className="cx-tags"><span>200K 上下文</span><span>文本 + 图片</span><span>免费额度</span></div></article>)}</div></section></div></>}
    {!snapshot && <div className="cx-empty">正在读取 Free Pi 状态…</div>}
  </section>
}
