/**
 * "Hanya input" (organization_members.input_only): which pages such a staff member may open. What they may read or
 * change is enforced by the database (supabase/schema.sql, the restrictive policies); this only keeps the screens to
 * what the job needs.
 */
import { OUTBOX_PATH } from '../features/outbox/path'

/** Where an input-only member starts, and where every other page sends them. */
export const INPUT_ONLY_HOME = '/catat'

/** Allowed exactly (a trailing slash aside). */
const ALLOWED_PAGES: readonly string[] = [INPUT_ONLY_HOME, OUTBOX_PATH, '/pengaturan']
/** Allowed with every page below them. */
const ALLOWED_SECTIONS: readonly string[] = ['/sewa']

/** `pathname` as the router reports it (without the basename). */
export function isInputOnlyPath(pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  return ALLOWED_PAGES.includes(path) || ALLOWED_SECTIONS.some((s) => path === s || path.startsWith(`${s}/`))
}
