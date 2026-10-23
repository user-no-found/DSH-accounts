/** Register a theme-aware global panel in the native FnDSH sidebar. */
import type { Context } from '@deepseek-ai/cordis'
import type { ComponentType } from 'react'
import { AccountsPage } from './page.js'
import styleText from './style.css'
interface Client extends Context {
  slots: {
    inject(name: 'main' | 'sidebar.panellist', setup: () => () => void): void
    register(options: { name: 'main' | 'sidebar.panellist'; key?: string; id?: string; order?: number; label?: () => string }, component: ComponentType): () => void
  }
}
export const inject = ['slots']
export function apply(ctx: Client): void {
  ctx.effect(() => {
    const style = document.createElement('style'); style.textContent = styleText; document.head.append(style)
    return () => style.remove()
  })
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'fndsh-codex' }, AccountsPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'fndsh-codex', order: -9,
    label: () => 'Codex 账号' }, () => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18" /></svg>))
}
