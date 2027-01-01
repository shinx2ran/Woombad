/**
 * SPEC 7.38, a double tap: a sheet that closes on the first tap leaves whatever lies under the button (a bottom tab,
 * "Keluar akun") to take the second. For a moment after such a sheet closes nothing on the page takes a tap. Plain DOM,
 * because the sheet that asks for it is usually gone by then.
 */
import { SETTLE_MS } from './useSettled'

const MARK = 'data-tap-shield'

export function shieldTaps(ms: number = SETTLE_MS): void {
  if (typeof document === 'undefined') return
  document.querySelector(`[${MARK}]`)?.remove()
  const shield = document.createElement('div')
  shield.setAttribute(MARK, '')
  shield.setAttribute('aria-hidden', 'true')
  // above the sheets and the toasts
  shield.style.cssText = 'position:fixed;inset:0;z-index:80'
  document.body.appendChild(shield)
  window.setTimeout(() => shield.remove(), ms)
}
