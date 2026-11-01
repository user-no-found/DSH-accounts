/** Register a theme-aware global panel in the native DSH sidebar. */
import type { Context } from '@deepseek-ai/cordis'
import type { ComponentType } from 'react'
import { AccountsPage } from './page.js'
import styleText from './style.css'
import { SidebarAccountsIcon } from './icon.js'
import { clearSnapshots } from './snapshots.js'
interface Client extends Context {
  slots: {
    inject(name: 'main' | 'sidebar.panellist', setup: () => () => void): void
    register(options: { name: 'main' | 'sidebar.panellist'; key?: string; id?: string; order?: number; label?: () => string }, component: ComponentType): () => void
  }
}
export const inject = ['slots']
export function apply(ctx: Client): void {
  ctx.effect(() => () => clearSnapshots())
  ctx.effect(() => {
    const style = document.createElement('style'); style.textContent = styleText; document.head.append(style)
    return () => style.remove()
  })
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'fndsh-accounts' }, AccountsPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'fndsh-accounts', order: -9,
    label: () => '账号与余额' }, SidebarAccountsIcon))
}
