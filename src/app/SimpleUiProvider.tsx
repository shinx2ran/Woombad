/**
 * SPEC 7.38: what a "Hanya input" member's screens share. Every save ends on one "Tersimpan" screen that names what was
 * saved, with one button back to the start (/catat).
 */
import { useMemo, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { CheckCircle2 } from 'lucide-react'
import { SimpleUiContext } from '../components/ui/simpleUi'
import { useBackStep } from '../components/ui/backSteps'
import { useSettled } from '../components/ui/useSettled'
import { shieldTaps } from '../components/ui/tapShield'
import { INPUT_ONLY_HOME } from './inputOnly'

export function SimpleUiProvider({
  simple,
  unsent = 0,
  children,
}: {
  simple: boolean
  /** records saved on this phone that still wait for signal (SPEC 7.35): "Tersimpan" says so */
  unsent?: number
  children: ReactNode
}) {
  const navigate = useNavigate()
  const { key } = useLocation()
  const [saved, setSaved] = useState<ReactNode>(null)
  // the button stands where "Simpan" stood: the second tap of a double tap must not skip past what was saved
  const settled = useSettled(saved)
  const goHome = () => {
    // the button lies over the bottom tabs: the second tap of a double tap must not open one
    shieldTaps()
    setSaved(null)
    navigate(INPUT_ONLY_HOME, { replace: true })
  }
  // the phone's back button is "Kembali ke awal" here, not a way back into the form that was just saved
  useBackStep(saved !== null, () => {
    // BackStepGuard's router is still undoing that Back: an address replaced now lands on the page behind, and this
    // page's comes back with it. So the undoing is waited for (the browser's entry is this page's again).
    const entry = (window.history.state as { key?: string } | null)?.key ?? 'default'
    if (entry === key) goHome()
    else window.addEventListener('popstate', goHome, { once: true })
  })
  const value = useMemo(() => ({ simple, showSaved: (message: ReactNode) => simple && setSaved(message) }), [simple])
  return (
    <SimpleUiContext.Provider value={value}>
      {children}
      {saved !== null && (
        // above the dialogs (z-50), below the toasts (z-60): a warning about a later step is still read
        <div className="fixed inset-0 z-[55] flex flex-col overflow-y-auto bg-white p-5" role="alertdialog" aria-modal="true" aria-label="Tersimpan" data-testid="saved-screen">
          <div className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-4 text-center">
            <CheckCircle2 className="h-20 w-20 text-emerald-700" aria-hidden />
            <h2 className="text-2xl font-bold text-slate-900">Tersimpan</h2>
            <div className="text-lg text-slate-900" data-testid="saved-message">
              {saved}
            </div>
            {unsent > 0 && <p className="text-xl font-semibold text-amber-800">Belum terkirim. Akan terkirim sendiri saat ada sinyal.</p>}
          </div>
          <button
            type="button"
            inert={!settled}
            onClick={goHome}
            className="mx-auto min-h-16 w-full max-w-md shrink-0 rounded-lg bg-brand-800 px-4 text-xl font-semibold text-white"
          >
            Kembali ke awal
          </button>
        </div>
      )}
    </SimpleUiContext.Provider>
  )
}
