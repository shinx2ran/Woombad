/**
 * SPEC 7.38: on a "Hanya input" member's phone one press of Back closes one step (components/ui/backSteps) and stays
 * on the page; with no step open it goes back a page as usual. Rendered in the app shell for such a member only
 * (React Router takes one blocker at a time; the only other one is on an owner's screen).
 */
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useBlocker, useLocation, useNavigate } from 'react-router'
import { hasBackSteps, hasLeaveGuard, runLeaveGuard, runTopBackStep, subscribeBackSteps, takeBackPass } from '../components/ui/backSteps'

export function BackStepGuard() {
  /** why the last navigation was held: a step to close (Back), or a filled-in form that asks before the page is left */
  const held = useRef<'step' | 'leave'>('step')
  const blocker = useBlocker(({ historyAction, currentLocation, nextLocation }) => {
    if (historyAction === 'POP' && !takeBackPass() && hasBackSteps()) {
      held.current = 'step'
      return true
    }
    // a tab or a link (never the way to the login screen: signing out was asked already)
    held.current = 'leave'
    return historyAction !== 'POP' && hasLeaveGuard() && nextLocation.pathname !== currentLocation.pathname && nextLocation.pathname !== '/login'
  })
  useEffect(() => {
    if (blocker.state !== 'blocked') return
    if (held.current === 'leave') {
      runLeaveGuard(
        () => blocker.proceed(),
        () => blocker.reset(),
      )
      return
    }
    blocker.reset()
    runTopBackStep()
  }, [blocker])

  // The app can start on the page the step is opened on (the installed app opens at /catat): with no entry behind it,
  // Back would close the app with the typed values. A second entry of the same page gives it something to go back to.
  const navigate = useNavigate()
  const location = useLocation()
  const latest = useRef({ navigate, location })
  useEffect(() => {
    latest.current = { navigate, location }
  })
  const open = useSyncExternalStore(subscribeBackSteps, hasBackSteps, hasBackSteps)
  useEffect(() => {
    if (!open || (window.history.state as { idx?: unknown } | null)?.idx !== 0) return
    const { pathname, search, hash, state } = latest.current.location
    void latest.current.navigate({ pathname, search, hash }, { state: { ...(state as object | null), backStep: true }, preventScrollReset: true })
    // only when a step opens: the entry just pushed is not the first one any more
  }, [open])
  return null
}
