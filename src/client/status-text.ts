/** Account state labels shared by the Codex and OpenCode cards. */
export type AccountStatus = 'signed-in' | 'signed-out' | 'pending' | 'error'
const labels: Record<AccountStatus, string> = { 'signed-in': '已登录', 'signed-out': '未登录', pending: '等待授权', error: '需要检查' }
export function statusText(status: AccountStatus): string { return labels[status] }
