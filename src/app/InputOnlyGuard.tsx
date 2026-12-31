import { Navigate, Outlet, useLocation } from 'react-router'
import { useOrg } from '../hooks/useOrg'
import { INPUT_ONLY_HOME, isInputOnlyPath } from './inputOnly'

/** Route guard: a "Hanya input" member who opens another page (link, address bar, back) lands on Catat instead. */
export function InputOnlyGuard() {
  const { inputOnly } = useOrg()
  const { pathname } = useLocation()
  if (inputOnly && !isInputOnlyPath(pathname)) return <Navigate to={INPUT_ONLY_HOME} replace />
  return <Outlet />
}
