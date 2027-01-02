import { Component, useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { ArrowLeft, X } from 'lucide-react'
import { clsx } from 'clsx'
import { useDirtyWhile } from '../../app/dirtyState'
import { SheetStepContext, useBackStep } from './backSteps'
import { shieldTaps } from './tapShield'
import { COMPACT_HEIGHT, SIMPLE_COMPACT_HEIGHT, crampedByAlert, fitToVisibleArea, isTextEntry, revealFocusedField } from './keyboardSafe'
import { EASE_IOS, EASE_OUT_QUICK, EXIT_MS, copyForExit, prepareExitStyles, type ExitCopy } from './motion'
import { useSimpleUi } from './simpleUi'
import { useSettled } from './useSettled'

export interface ModalProps {
  open: boolean
  onClose: () => void
  title: ReactNode
  children: ReactNode
  footer?: ReactNode
  /** what could not be saved: stays beside the buttons until it no longer holds, and is scrolled into view */
  alert?: ReactNode
  /** SPEC 7.38: the person answered "Buang isian" (before `onClose`): a kept draft goes too */
  onDiscard?: () => void
  /** closed only while another sheet is on top, and comes back with its values: what was typed is still asked about */
  detoured?: boolean
  size?: 'sm' | 'md' | 'lg'
}

/**
 * Bottom-sheet on mobile, centered dialog on desktop. An open dialog holds back automatic app updates (dirtyState).
 * While the on-screen keyboard is open the dialog fits above it and keeps the field being typed in visible (keyboardSafe).
 * It slides up (sheet) or fades in (dialog) when it opens (index.css) and slides down / fades out when it closes,
 * however it closes (ExitAnimation, SPEC 7.9).
 */
export function Modal({ open, onClose, title, children, footer, alert, onDiscard, detoured, size = 'md' }: ModalProps) {
  useDirtyWhile(open)
  const { simple } = useSimpleUi()
  const overlayRef = useRef<HTMLDivElement>(null)
  // SPEC 7.38: a sheet that just changed what it asks takes no tap for a moment
  const settled = useSettled(open && typeof title === 'string' ? title : open)

  // SPEC 7.38: leaving a "Hanya input" sheet with something typed in it is asked once. A screen that only leads back
  // to the form (SheetStep: the sentence before a save) throws nothing away and is not asked about.
  const typed = useRef(false)
  const stepScreens = useRef(0)
  const enterStep = useCallback(() => {
    stepScreens.current += 1
    return () => {
      stepScreens.current -= 1
    }
  }, [])
  const [asking, setAsking] = useState(false)
  // a sheet that closed forgets the question and what was typed
  if (!open && asking) setAsking(false)
  useEffect(() => {
    if (!open && !detoured) typed.current = false
  }, [open, detoured])
  const requestClose = () => {
    if (simple && typed.current && stepScreens.current === 0) setAsking(true)
    else onClose()
  }
  const requestCloseRef = useRef(requestClose)
  useEffect(() => {
    requestCloseRef.current = requestClose
  })
  // the phone's back button does what "Kembali" does
  useBackStep(open && simple, requestClose)
  const onTyped = () => {
    typed.current = true
  }

  // SPEC 7.38: the second tap of a double tap on the button that closed the sheet must not reach the page under it
  const showing = useRef(false)
  useEffect(() => {
    if (!open || !simple) return
    showing.current = true
    return () => {
      showing.current = false
      // a moment later: an effect that only runs again (StrictMode) is no closed sheet
      queueMicrotask(() => {
        if (!showing.current) shieldTaps()
      })
    }
  }, [open, simple])

  const alertRef = useRef<HTMLDivElement>(null)
  /** asks again whether the whole sheet has to scroll: a message beside the buttons came, went or grew */
  const refit = useRef<() => void>(() => {})
  /** how tall that message was last time: only a message that came or grew takes room from the fields */
  const alertHeight = useRef(0)
  useEffect(() => {
    alertHeight.current = 0
    if (!open || !overlayRef.current) return
    prepareExitStyles()
    const fit = fitToVisibleArea(overlayRef.current, window.visualViewport, simple ? SIMPLE_COMPACT_HEIGHT : COMPACT_HEIGHT, simple ? crampedByAlert : undefined)
    refit.current = fit.refit
    return fit.stop
  }, [open, simple])

  useEffect(() => {
    refit.current()
    const height = alertRef.current?.offsetHeight ?? 0
    const grew = height > alertHeight.current
    alertHeight.current = height
    // not while she types: a warning that changes with every key would pull the field away under the keyboard. Its
    // height comes out of the fields, though, so the one being typed in is brought back into view
    if (!isTextEntry(document.activeElement)) alertRef.current?.scrollIntoView?.({ block: 'nearest' })
    else if (grew && overlayRef.current) revealFocusedField(overlayRef.current)
  }, [alert])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && requestCloseRef.current()
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
    }
  }, [open])

  const widths = { sm: 'sm:max-w-sm', md: 'sm:max-w-lg', lg: 'sm:max-w-2xl' }
  // while the sheet is still rising the dimming already covers the screen: the second tap of a double tap on the
  // button that opened it would land there and close it again (iOS ignores taps on a sheet that is still presenting)
  const onBackdropClick = (event: MouseEvent<HTMLDivElement>) => {
    // a "Hanya input" member leaves with "Kembali" only: a tap beside the sheet would lose what was typed
    if (simple) return
    const panel = event.currentTarget.nextElementSibling
    if (panel?.getAnimations?.().some((a) => a.playState === 'running')) return
    onClose()
  }
  return (
    <SheetStepContext.Provider value={enterStep}>
    <ExitAnimation show={open} nodeRef={overlayRef}>
      {open && (
        // `group` + data-compact (set by fitToVisibleArea when little is visible): the whole sheet scrolls as one
        <div ref={overlayRef} className="group fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true">
          {/* fixed, not absolute: still dims the whole page while the overlay is pinned above the keyboard;
              touch-pinch-zoom here and on the title and button rows: a drag there must not pan the page under the keyboard */}
          <div className="modal-backdrop fixed inset-0 touch-pinch-zoom bg-slate-900/40" onClick={onBackdropClick} />
          <div
            className={clsx(
              'modal-panel relative flex max-h-[92%] w-full flex-col rounded-t-2xl bg-white shadow-xl sm:rounded-2xl',
              'group-data-compact:max-h-full group-data-compact:overflow-y-auto group-data-compact:overscroll-contain',
              widths[size],
            )}
          >
            <div
              className={clsx(
                'flex shrink-0 touch-pinch-zoom border-b border-slate-100 px-4',
                // SPEC 7.38: the same place on every screen, "Kembali" top-left and then what the sheet is for, on one
                // row while it fits (the keyboard leaves little height). The bar is kept low (less padding, title
                // lines close together in index.css): with a wide font and large text a title of three lines took the
                // fields' room
                simple ? 'flex-wrap items-center gap-x-3 gap-y-2 py-2' : 'items-center justify-between py-3',
              )}
            >
              {simple && (
                <button type="button" onClick={requestClose} className="flex min-h-14 items-center gap-2 rounded-lg border-2 border-slate-500 bg-white px-4 text-lg font-semibold text-slate-900">
                  <ArrowLeft className="h-6 w-6" aria-hidden /> Kembali
                </button>
              )}
              <h2 className={clsx('modal-title text-base font-semibold text-slate-900', simple && 'min-w-0 flex-1 basis-32 break-words')}>{title}</h2>
              {!simple && (
                <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Tutup">
                  <X className="h-5 w-5" />
                </button>
              )}
            </div>
            <div
              // taps only: a field filled by the keyboard (or a test) still takes its value, which `inert` would drop
              data-settling={simple && !settled ? '' : undefined}
              onInputCapture={onTyped}
              onChangeCapture={onTyped}
              className="flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 py-4 group-data-compact:flex-none group-data-compact:overflow-visible"
              // a field tapped while the keyboard is already open (or half hidden at the bottom) is brought into view
              onFocus={() => requestAnimationFrame(() => overlayRef.current && revealFocusedField(overlayRef.current))}
            >
              {children}
            </div>
            {alert && (
              <div ref={alertRef} role="alert" className="modal-alert mx-4 mb-2 shrink-0 rounded-lg border-2 border-red-700 bg-red-50 p-3 text-base font-semibold text-red-800">
                {alert}
              </div>
            )}
            {footer && (
              <div inert={simple && !settled} className="modal-footer flex shrink-0 touch-pinch-zoom justify-end gap-2 border-t border-slate-100 px-4 py-3">
                {footer}
              </div>
            )}
          </div>
        </div>
      )}
    </ExitAnimation>
    {asking && (
      <DiscardDialog
        onKeep={() => setAsking(false)}
        onDiscard={() => {
          setAsking(false)
          typed.current = false
          onDiscard?.()
          onClose()
        }}
      />
    )}
    </SheetStepContext.Provider>
  )
}

/** a closing dialog stays below one that opens as it closes (a confirmation after a form, say) */
const DIALOG_EXIT_LAYER = 49

/** Sheets (phones) slide down, dialogs (from the sm breakpoint) fade and shrink a little, quickly; the dimming fades with them. */
function animateDialogExit(copy: HTMLElement): Animation[] {
  const sheet = !window.matchMedia?.('(min-width: 640px)')?.matches
  // the dimming leaves on the panel's own timing, as on iOS
  const timing: KeyframeAnimationOptions = sheet
    ? { duration: EXIT_MS.sheet, easing: EASE_IOS, fill: 'forwards' }
    : { duration: EXIT_MS.dialog, easing: EASE_OUT_QUICK, fill: 'forwards' }
  const animations: Animation[] = []
  const backdrop = copy.querySelector<HTMLElement>('.modal-backdrop')
  const panel = copy.querySelector<HTMLElement>('.modal-panel')
  if (backdrop) animations.push(backdrop.animate([{ opacity: 1 }, { opacity: 0 }], timing))
  if (panel) {
    // a sheet closed while the keyboard was up was pinned above it (keyboardSafe): it slides all the way past the
    // bottom of the screen, not just its own height, or it would stay in view once the keyboard drops
    const below = Math.max(0, document.documentElement.clientHeight - panel.getBoundingClientRect().bottom)
    const frames = sheet
      ? [{ transform: 'translateY(0)' }, { transform: `translateY(calc(100% + ${Math.round(below)}px))` }]
      : [
          { opacity: 1, transform: 'scale(1)' },
          { opacity: 0, transform: 'scale(0.98)' },
        ]
    animations.push(panel.animate(frames, timing))
  }
  return animations
}

/**
 * Plays the exit of the dialog it wraps: React gives no chance to animate an element it removes, so just before the
 * removal (the dialog closing, or the whole component that holds it going away) a copy is taken (motion.ts).
 */
class ExitAnimation extends Component<{ show: boolean; nodeRef: RefObject<HTMLDivElement | null>; children: ReactNode }, object, ExitCopy | null> {
  getSnapshotBeforeUpdate(prev: { show: boolean }): ExitCopy | null {
    return prev.show && !this.props.show ? copyForExit(this.props.nodeRef.current, animateDialogExit, DIALOG_EXIT_LAYER) : null
  }

  componentDidUpdate(_prev: unknown, _state: unknown, exit: ExitCopy | null) {
    exit?.play()
  }

  componentWillUnmount() {
    if (!this.props.show) return
    const exit = copyForExit(this.props.nodeRef.current, animateDialogExit, DIALOG_EXIT_LAYER)
    // the dialog is still on the page during this call; it is gone once React finishes, before the next paint
    if (exit) queueMicrotask(exit.play)
  }

  render() {
    return this.props.children
  }
}

/** SPEC 7.38: asked once before typed values are left behind; for a "Hanya input" member "Tetap mengisi" is the big one. */
export function DiscardDialog({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  return (
    <ConfirmDialog
      open
      title="Buang isian?"
      message="Yang sudah diisi di layar ini belum disimpan."
      confirmLabel="Buang isian"
      cancelLabel="Tetap mengisi"
      onClose={onKeep}
      onConfirm={onDiscard}
    />
  )
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel = 'Hapus',
  cancelLabel = 'Batal',
  danger = true,
  loading,
}: {
  open: boolean
  onClose: () => void
  onConfirm: () => void
  title: string
  message: ReactNode
  confirmLabel?: string
  /** null hides the cancel button (informational dialogs with a single action) */
  cancelLabel?: string | null
  danger?: boolean
  loading?: boolean
}) {
  const { simple } = useSimpleUi()
  // SPEC 7.38: the last button of a "Hanya input" dialog is the big one at the bottom (index.css): on a dangerous
  // question that is the way back, and the dangerous answer is smaller and above it
  const safeLast = simple && danger && cancelLabel !== null
  const cancel = cancelLabel !== null && (
    <button
      type="button"
      onClick={onClose}
      className={clsx('h-10 rounded-lg px-4 text-sm font-medium', safeLast ? 'bg-brand-800 text-white' : 'text-slate-700 hover:bg-slate-100')}
    >
      {cancelLabel}
    </button>
  )
  const confirm = (
    <button
      type="button"
      onClick={onConfirm}
      disabled={loading}
      className={clsx(
        'h-10 rounded-lg px-4 text-sm font-medium disabled:opacity-60',
        safeLast ? 'bg-white text-red-700' : clsx('text-white', danger ? 'bg-red-600 hover:bg-red-700' : 'bg-brand-700 hover:bg-brand-800'),
      )}
    >
      {loading ? 'Memproses…' : confirmLabel}
    </button>
  )
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        safeLast ? (
          <>
            {confirm}
            {cancel}
          </>
        ) : (
          <>
            {cancel}
            {confirm}
          </>
        )
      }
    >
      <div className="text-sm text-slate-700">{message}</div>
    </Modal>
  )
}
