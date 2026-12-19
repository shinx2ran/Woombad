import { useSyncExternalStore } from 'react'

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener('online', onChange)
  window.addEventListener('offline', onChange)
  return () => {
    window.removeEventListener('online', onChange)
    window.removeEventListener('offline', onChange)
  }
}
const readOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false)

/** true while the browser reports a network connection (false only when it says so) */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribeOnline, readOnline, () => true)
}
