/** Host-only discovery contract; secrets never enter public balance snapshots. */
export interface DeepSeekSource { label: string; provider: string; secret: string }
