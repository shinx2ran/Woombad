/**
 * SPEC 7.38, the phone's back button for a "Hanya input" member: what is open on top of the page (a sheet, a question,
 * a screen inside a page) is a step, and one Back closes one step instead of leaving the page with it. Screens register
 * their step here; app/BackStepGuard turns a press of Back into the top step.
 */
import { createContext, useContext, useEffect, useRef } from 'react'

interface Step {
  back: () => void
}

const steps: Step[] = []
const listeners = new Set<() => void>()
let passNext = false

const changed = () => listeners.forEach((listener) => listener())

/** While `active`, a press of Back calls `back` (the latest one given). The step opened last goes first. */
export function useBackStep(active: boolean, back: () => void): void {
  const latest = useRef(back)
  useEffect(() => {
    latest.current = back
  })
  useEffect(() => {
    if (!active) return
    const step: Step = { back: () => latest.current() }
    steps.push(step)
    changed()
    return () => {
      steps.splice(steps.indexOf(step), 1)
      changed()
    }
  }, [active])
}

export const hasBackSteps = (): boolean => steps.length > 0

export const runTopBackStep = (): void => steps[steps.length - 1]?.back()

export function subscribeBackSteps(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * The app itself is about to go back a page (to the list, after a save): that one is not a press of the phone's
 * button, so it is let through although a sheet may still be on screen.
 */
export function passNextBack(): void {
  if (steps.length > 0) passNext = true
}

export function takeBackPass(): boolean {
  const pass = passNext
  passNext = false
  return pass
}

/** asked before a tab or a link leaves the page: call `proceed` to go on, `stay` to remain */
export type LeaveGuard = (proceed: () => void, stay: () => void) => void
let leaveGuard: { ask: LeaveGuard } | null = null

/** While `active` (a form with something typed that is not kept by itself), leaving the page asks first. */
export function useLeaveGuard(active: boolean, ask: LeaveGuard): void {
  const latest = useRef(ask)
  useEffect(() => {
    latest.current = ask
  })
  useEffect(() => {
    if (!active) return
    const guard = { ask: (proceed: () => void, stay: () => void) => latest.current(proceed, stay) }
    leaveGuard = guard
    return () => {
      if (leaveGuard === guard) leaveGuard = null
    }
  }, [active])
}

export const hasLeaveGuard = (): boolean => leaveGuard !== null

export const runLeaveGuard = (proceed: () => void, stay: () => void): void => (leaveGuard ? leaveGuard.ask(proceed, stay) : proceed())

/** A screen of a sheet that "Kembali" leaves for the form under it (the sentence before a save): nothing is discarded. */
export const SheetStepContext = createContext<(() => () => void) | null>(null)

export function useSheetStep(): void {
  const enter = useContext(SheetStepContext)
  useEffect(() => enter?.(), [enter])
}

/** useSheetStep for a screen written inline in its sheet: rendered inside that screen. */
export function SheetStep(): null {
  useSheetStep()
  return null
}
