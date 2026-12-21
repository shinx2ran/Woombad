import type { RouteObject } from 'react-router'

export const outboxRoutes: RouteObject[] = [
  { path: 'belum-terkirim', lazy: () => import('./OutboxPage').then((m) => ({ Component: m.OutboxPage })) },
]
