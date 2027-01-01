import type { RouteObject } from 'react-router'

// Lazy: recharts and the XLSX writer load only when the report is opened.
export const reportsRoutes: RouteObject[] = [
  { path: 'laporan', lazy: () => import('./ReportsPage').then((m) => ({ Component: m.ReportsPage })) },
  // the owner counts the cash, matches transfers and sees what staff corrected, per day
  { path: 'laporan/cek-uang', lazy: () => import('./CashCheckPage').then((m) => ({ Component: m.CashCheckPage })) },
  // SPEC 7.39: the owner reads what staff did, one line per action
  { path: 'laporan/riwayat-staf', lazy: () => import('./StaffActivityPage').then((m) => ({ Component: m.StaffActivityPage })) },
  // SPEC 7.34: the owner checks the rows imported from the previous app
  { path: 'laporan/historis', lazy: () => import('./history/HistoryIncomePage').then((m) => ({ Component: m.HistoryIncomePage })) },
]
