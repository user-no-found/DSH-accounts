/** Safe account-management intents submitted through the authenticated Host API. */
export type Command = (action: string, values?: Record<string, unknown>) => Promise<boolean>
