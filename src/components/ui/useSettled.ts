import { useEffect, useState } from 'react'

/** how long a button that appears where another was just tapped ignores taps (SPEC 7.38) */
export const SETTLE_MS = 500

/**
 * False for a moment after `screen` changed. A double tap must not reach the button that has just taken the place of
 * the tapped one: "Kembali ke awal" under "Simpan", "Batal" under "Ubah". Pass the result's negation as `inert`.
 */
export function useSettled(screen: unknown): boolean {
  const [settled, setSettled] = useState<unknown>(undefined)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(() => screen), SETTLE_MS)
    return () => {
      window.clearTimeout(timer)
      setSettled(undefined)
    }
  }, [screen])
  return settled === screen
}
