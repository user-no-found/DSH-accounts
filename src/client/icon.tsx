/** Account-panel artwork and the provider-specific Codex mark are bundled locally. */
import icon from '../../icon.svg'
import accountsIcon from '../../icon.png'
export function CodexIcon({ size = 20 }: { size?: number }) {
  return <img src={icon} width={size} height={size} alt="" aria-hidden="true" className="cx-codex-icon" />
}
/** Follow the native sidebar's expanded and collapsed icon sizes. */
export function SidebarAccountsIcon({ size = 20 }: { size?: number }) {
  return <img src={accountsIcon} width={size} height={size} alt="" aria-hidden="true" className="cx-accounts-icon" />
}
