/** Errors whose message is safe to return to the authenticated browser. */
export class PublicError extends Error {}
/** Expose validation text while keeping protocol, filesystem and credential failures neutral. */
export function publicMessage(error: unknown, fallback: string): string {
  return error instanceof PublicError && error.message ? error.message : fallback
}
