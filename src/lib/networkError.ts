/** Same wording as translateDbError in SupabaseRepo. */
export const NETWORK_ERROR_MESSAGE = 'Tidak dapat terhubung ke server. Periksa koneksi internet.'

// Chrome "Failed to fetch", Firefox "NetworkError…", Safari/iOS "Load failed" (postgrest-js prefixes "TypeError: "),
// or a message SupabaseRepo already translated.
const NETWORK_RE = /Failed to fetch|Load failed|NetworkError|Tidak dapat terhubung ke server/i

/**
 * Strict variant: the error itself looks like a failed fetch, whatever navigator.onLine says. Used before an answer
 * is taken from the device's copy: a real refusal (permission, validation) that arrives just as the browser goes
 * offline must still be shown as a refusal.
 */
export function isFetchFailure(err: unknown): boolean {
  return err instanceof Error && NETWORK_RE.test(err.message)
}

/** True when the request most likely never got an answer from the server. */
export function isNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  return isFetchFailure(err)
}

/** Text to show for a failed repo/auth call: a network failure in any browser's wording becomes one Indonesian message. */
export function errorMessage(err: unknown, fallback: string): string {
  if (isNetworkError(err)) return NETWORK_ERROR_MESSAGE
  return err instanceof Error && err.message ? err.message : fallback
}
