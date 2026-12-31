import type { RouteObject } from 'react-router'

export const intakeRoutes: RouteObject[] = [{ path: 'catat', lazy: () => import('./IntakePage').then((m) => ({ Component: m.IntakePage })) }]
