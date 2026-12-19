/** How often the whole copy is refreshed while the app stays open and visible. */
export const REFRESH_EVERY_MS = 10 * 60_000
/** The first pass waits a moment so the screen's own requests go first. */
export const FIRST_REFRESH_DELAY_MS = 2000
const CHECK_EVERY_MS = 60_000

export interface RefreshEnv {
  isOnline: () => boolean
  isVisible: () => boolean
  now: () => number
}

const browserEnv: RefreshEnv = {
  isOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
  isVisible: () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
  now: () => Date.now(),
}

/**
 * Runs `refresh` once after the app starts, again when the browser comes back online, and at most every ten minutes
 * while the page is visible. One run at a time; never throws and never blocks rendering. Returns the stop function.
 */
export function startMirrorRefresh(refresh: () => Promise<unknown>, env: RefreshEnv = browserEnv, firstDelayMs = FIRST_REFRESH_DELAY_MS): () => void {
  let running = false
  let lastRun = -Infinity
  let stopped = false

  const run = async (force: boolean) => {
    if (stopped || running || !env.isOnline()) return
    if (!force && (!env.isVisible() || env.now() - lastRun < REFRESH_EVERY_MS)) return
    running = true
    lastRun = env.now()
    try {
      await refresh()
    } catch {
      /* the copy is a convenience: nothing is shown to the user */
    } finally {
      running = false
    }
  }

  const first = setTimeout(() => void run(true), firstDelayMs)
  const timer = setInterval(() => void run(false), CHECK_EVERY_MS)
  const onOnline = () => void run(true)
  globalThis.addEventListener?.('online', onOnline)
  return () => {
    stopped = true
    clearTimeout(first)
    clearInterval(timer)
    globalThis.removeEventListener?.('online', onOnline)
  }
}
