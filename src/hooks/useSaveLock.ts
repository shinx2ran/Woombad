import { useMemo, useRef } from 'react'

export interface SaveLock {
  /** false while a save is already running: the caller must not start another */
  take: () => boolean
  /** the save has ended, also after a failure */
  free: () => void
}

/**
 * One save at a time (SPEC 7.38): a double tap can reach the handler twice before the button is drawn disabled. Taken
 * synchronously right before the first write, so a tap that only asks for something never holds it.
 */
export function useSaveLock(): SaveLock {
  const held = useRef(false)
  return useMemo(
    () => ({
      take: () => {
        if (held.current) return false
        held.current = true
        return true
      },
      free: () => {
        held.current = false
      },
    }),
    [],
  )
}
