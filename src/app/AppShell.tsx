import { useEffect, useLayoutEffect, useState } from 'react'
import { NavLink, Outlet, ScrollRestoration, useLocation, useNavigate } from 'react-router'
import { clsx } from 'clsx'
import { LayoutDashboard, DoorOpen, Users, ReceiptText, Wallet, BarChart3, Settings, LogOut, FlaskConical, Sparkles, CloudUpload, NotebookPen, Clock } from 'lucide-react'
import { SignOutDialog } from '../components/SignOutDialog'
import { useUnsentCount } from '../hooks/useOfflineQueue'
import { useAuth } from '../hooks/useAuth'
import { useOrg } from '../hooks/useOrg'
import { PropertySwitcher } from './PropertySwitcher'
import { BackupReminderBanner } from './BackupReminderBanner'
import { OfflineBanner } from './OfflineBanner'
import { OUTBOX_PATH } from '../features/outbox/path'
import { appUpdater } from './appUpdate'
import { forgetOtherPages } from './dirtyState'
import { reportRenderedLocation } from './pageTransitions'
import { INPUT_ONLY_HOME, WAITLIST_PATH } from './inputOnly'
import { SimpleUiProvider } from './SimpleUiProvider'
import { BackStepGuard } from './BackStepGuard'

export interface NavItem {
  to: string
  label: string
  shortLabel?: string
  icon: typeof LayoutDashboard
  /** hide from staff role */
  adminOnly?: boolean
}

/** SPEC 7.36: paste a message, check the filled form. On a phone: a bottom tab for "Hanya input", else in the top bar. */
const CATAT_ITEM: NavItem = { to: INPUT_ONLY_HOME, label: 'Catat', icon: NotebookPen }

/** Single source of truth for navigation. Feature modules own the routes; this only lists entry points. */
export const NAV_ITEMS: NavItem[] = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  CATAT_ITEM,
  { to: '/sewa', label: 'Sewa & Tagihan', shortLabel: 'Sewa', icon: ReceiptText },
  { to: '/penyewa', label: 'Penyewa', icon: Users },
  { to: '/kos', label: 'Kos & Kamar', shortLabel: 'Kamar', icon: DoorOpen },
  { to: '/pengeluaran', label: 'Pengeluaran', shortLabel: 'Biaya', icon: Wallet },
  { to: '/laporan', label: 'Laporan', icon: BarChart3, adminOnly: true },
  // SPEC 7.29: in the sidebar; on a phone the entry is the Tanya AI button on the Dashboard and on Laporan
  { to: '/tanya', label: 'Tanya AI', icon: Sparkles, adminOnly: true },
  { to: '/pengaturan', label: 'Pengaturan', shortLabel: 'Atur', icon: Settings },
]

/**
 * The whole navigation of a "Hanya input" member (the routes are guarded too: InputOnlyGuard). No Sewa: a stay is opened
 * from a button of the first screen (SPEC 7.38).
 */
const INPUT_ONLY_NAV_ITEMS: NavItem[] = [
  CATAT_ITEM,
  { to: WAITLIST_PATH, label: 'Daftar tunggu', icon: Clock },
  ...NAV_ITEMS.filter((i) => i.to === '/pengaturan'),
]

/** Mobile bottom bar shows the five most used entries (Pengaturan and Catat sit in the top bar). */
const MOBILE_NAV = ['/dashboard', '/sewa', '/penyewa', '/pengeluaran', '/laporan']

export function AppShell() {
  const { auth, session } = useAuth()
  const { org, role, inputOnly, isLocalMode } = useOrg()
  const navigate = useNavigate()
  const { pathname, key } = useLocation()
  // the page drawn, checked against the router's after each page transition (pageTransitions.ts)
  useLayoutEffect(() => {
    reportRenderedLocation(key)
    return () => reportRenderedLocation(null)
  }, [key])
  // a new version that waited for unsaved work is applied on the next page change
  useEffect(() => {
    forgetOtherPages()
    appUpdater.applyIfIdle()
  }, [pathname])
  const items = inputOnly ? INPUT_ONLY_NAV_ITEMS : NAV_ITEMS.filter((i) => !i.adminOnly || role !== 'staff')
  // "Hanya input": Catat and Daftar tunggu (Pengaturan is the gear in the top bar)
  const mobileItems = items.filter((i) => (inputOnly ? i.to === INPUT_ONLY_HOME || i.to === WAITLIST_PATH : MOBILE_NAV.includes(i.to)))

  // Both log-out buttons only ask first: a tap next to the Pengaturan gear must not end the session by accident.
  const unsent = useUnsentCount(!isLocalMode)
  const [confirmSignOut, setConfirmSignOut] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const signOut = async () => {
    setSigningOut(true)
    try {
      await auth.signOut()
      navigate('/login', { replace: true })
    } finally {
      setSigningOut(false)
      setConfirmSignOut(false)
    }
  }

  return (
    // data-input-only: the larger sizes of a "Hanya input" member hang on this (index.css, SPEC 7.38)
    <div className="flex min-h-screen bg-slate-50" data-input-only={inputOnly ? 'true' : undefined}>
    <SimpleUiProvider simple={inputOnly === true} unsent={unsent}>
      {/* a new page starts at the top, going back returns to where the list was scrolled (search-only changes keep it) */}
      <ScrollRestoration />
      {/* SPEC 7.38: for "Hanya input" the phone's back button closes one step at a time */}
      {inputOnly && <BackStepGuard />}
      {/* Sidebar (desktop); the sidebar, top bar and bottom tabs stay still while a page slides (app-chrome, index.css) */}
      {/* sticky: the menu stays in view while a long page scrolls (as on iPad), and stays put while a page slides */}
      <aside className="app-sidebar sticky top-0 hidden h-dvh w-60 shrink-0 flex-col self-start overflow-y-auto border-r border-slate-200 bg-white md:flex">
        <div className="flex items-center gap-2 px-5 py-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-700 text-white font-bold">W</div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-slate-900">Woombad</p>
            <p className="truncate text-xs text-slate-500">{org.name}</p>
          </div>
        </div>
        <nav className="flex-1 space-y-0.5 px-3">
          {items.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                clsx(
                  'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                  isActive ? 'bg-brand-50 text-brand-800' : 'text-slate-700 hover:bg-slate-100',
                )
              }
            >
              <item.icon className="h-4.5 w-4.5" />
              {item.label}
            </NavLink>
          ))}
          {/* only while records made offline wait; Pengaturan always has the entry (SPEC 7.35) */}
          {unsent > 0 && (
            <NavLink
              to={OUTBOX_PATH}
              className={({ isActive }) =>
                clsx(
                  'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                  isActive ? 'bg-brand-50 text-brand-800' : 'text-slate-700 hover:bg-slate-100',
                )
              }
            >
              <CloudUpload className="h-4.5 w-4.5" />
              Belum terkirim
              <span className="ml-auto rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">{unsent}</span>
            </NavLink>
          )}
        </nav>
        <div className="border-t border-slate-100 px-4 py-3">
          <p className="truncate text-xs text-slate-500">{session?.user.email}</p>
          <button type="button" onClick={() => setConfirmSignOut(true)} className="mt-2 inline-flex items-center gap-2 text-sm text-slate-700 hover:text-red-700">
            <LogOut className="h-4 w-4" /> Keluar
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar */}
        <header className="app-header sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur">
          <div className="flex items-center justify-between gap-3 px-4 py-2.5 md:px-6">
            <div className="app-brand flex items-center gap-2 md:hidden">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-700 text-white text-sm font-bold">W</div>
              {/* on a narrow phone the W alone: the kos picker needs the room beside the icons */}
              <span className="hidden text-sm font-semibold text-slate-900 min-[430px]:inline">Woombad</span>
            </div>
            {/* min-w-0: a long kos name is cut short instead of pushing the logout button off the screen */}
            <div className="app-header-actions flex min-w-0 flex-1 items-center justify-end gap-2">
              <PropertySwitcher />
              {/* SPEC 7.38: it appears exactly when something was not sent: in words, on a button a thumb hits */}
              {unsent > 0 && inputOnly && (
                <NavLink to={OUTBOX_PATH} className="flex min-h-14 items-center whitespace-nowrap rounded-lg border-2 border-amber-800 bg-amber-50 px-3 text-base font-semibold text-slate-900 md:hidden">
                  Belum terkirim ({unsent})
                </NavLink>
              )}
              {unsent > 0 && !inputOnly && (
                <NavLink
                  to={OUTBOX_PATH}
                  aria-label={`Belum terkirim (${unsent})`}
                  className={({ isActive }) => clsx('relative rounded-lg p-2 hover:bg-slate-100 md:hidden', isActive ? 'bg-brand-50 text-brand-700' : 'text-slate-600')}
                >
                  <CloudUpload className="h-5 w-5" />
                  <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-amber-500 px-1 text-center text-[10px] font-semibold leading-4 text-white">{unsent}</span>
                </NavLink>
              )}
              {!inputOnly && (
                <NavLink
                  to={INPUT_ONLY_HOME}
                  aria-label={CATAT_ITEM.label}
                  className={({ isActive }) => clsx('rounded-lg p-2 hover:bg-slate-100 md:hidden', isActive ? 'bg-brand-50 text-brand-700' : 'text-slate-600')}
                >
                  <NotebookPen className="h-5 w-5" />
                </NavLink>
              )}
              {/* the bottom tabs hold five entries only: Pengaturan (anggota, undangan, data) lives up here on phones */}
              <NavLink
                to="/pengaturan"
                aria-label="Pengaturan"
                className={({ isActive }) =>
                  clsx('rounded-lg p-2 hover:bg-slate-100 md:hidden', inputOnly && 'flex min-h-14 flex-col items-center justify-center text-base font-semibold', isActive ? 'bg-brand-50 text-brand-700' : 'text-slate-600')
                }
              >
                <Settings className="h-5 w-5" />
                {/* SPEC 7.38: never an icon without its word */}
                {inputOnly && 'Atur'}
              </NavLink>
              <button
                type="button"
                onClick={() => setConfirmSignOut(true)}
                className={clsx('rounded-lg p-2 text-slate-600 hover:bg-slate-100 md:hidden', inputOnly && 'flex min-h-14 flex-col items-center justify-center text-base font-semibold')}
                aria-label={inputOnly ? 'Keluar akun' : 'Keluar'}
              >
                <LogOut className="h-5 w-5" />
                {inputOnly && 'Keluar akun'}
              </button>
            </div>
          </div>
          {isLocalMode && (
            <div className="flex items-center gap-2 bg-amber-50 px-4 py-1.5 text-xs text-amber-800 md:px-6">
              <FlaskConical className="h-3.5 w-3.5" />
              <span>
                <strong>Mode Demo</strong>: data hanya tersimpan di perangkat ini. Hubungkan Supabase untuk akses online bersama.
              </span>
            </div>
          )}
        </header>

        <main className="flex-1 px-4 py-4 pb-24 md:px-6 md:py-6 md:pb-8">
          <div className="mx-auto w-full max-w-6xl">
            <OfflineBanner />
            <BackupReminderBanner />
            <Outlet />
          </div>
        </main>

        {/* Bottom tabs (mobile) */}
        <nav className="app-tabbar fixed inset-x-0 bottom-0 z-30 grid border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden" style={{ gridTemplateColumns: `repeat(${mobileItems.length}, minmax(0, 1fr))` }}>
          {mobileItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                inputOnly
                  ? clsx('flex min-h-16 flex-col items-center justify-center gap-0.5 px-1 py-2 text-center text-base font-semibold leading-tight', isActive ? 'bg-brand-50 text-brand-900' : 'text-slate-700')
                  : clsx('flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium', isActive ? 'text-brand-700' : 'text-slate-500')
              }
            >
              <item.icon className="h-5 w-5" />
              {item.shortLabel ?? item.label}
            </NavLink>
          ))}
        </nav>
      </div>

      <SignOutDialog open={confirmSignOut} unsent={unsent} onClose={() => setConfirmSignOut(false)} onConfirm={signOut} loading={signingOut} />
    </SimpleUiProvider>
    </div>
  )
}
