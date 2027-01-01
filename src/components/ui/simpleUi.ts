/**
 * "Hanya input" (SPEC 7.38): whether the screen is drawn for such a member. AppShell provides it; everywhere else (and
 * in tests without a provider) it is off, so owner, admin and ordinary staff screens stay as they are.
 */
import { createContext, useContext, type ReactNode } from 'react'

export interface SimpleUi {
  /** large type, confirmations before money is saved, the Tersimpan screen */
  simple: boolean
  /** shows the "Tersimpan" screen naming what was saved; only does something when `simple` */
  showSaved: (message: ReactNode) => void
}

export const SimpleUiContext = createContext<SimpleUi>({ simple: false, showSaved: () => {} })

export const useSimpleUi = (): SimpleUi => useContext(SimpleUiContext)
