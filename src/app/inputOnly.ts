/**
 * "Hanya input" (organization_members.input_only): which pages such a staff member may open. What they may read or
 * change is enforced by the database (supabase/schema.sql, the restrictive policies); this only keeps the screens to
 * what the job needs.
 */
import { OUTBOX_PATH } from '../features/outbox/path'

/** Where an input-only member starts, and where every other page sends them. */
export const INPUT_ONLY_HOME = '/catat'

/** Daftar tunggu (SPEC 7.7), in the simple form; the planner (/rencana) stays closed. */
export const WAITLIST_PATH = '/daftar-tunggu'

/** Allowed exactly (a trailing slash aside). */
const ALLOWED_PAGES: readonly string[] = [INPUT_ONLY_HOME, OUTBOX_PATH, '/pengaturan', WAITLIST_PATH]
/** Allowed with every page below them. */
const ALLOWED_SECTIONS: readonly string[] = ['/sewa']

/**
 * SPEC 7.38: except the "Sewa baru" wizard. It is long, saves money without the sentence and "Tersimpan", and does
 * what the big "Check-in" button on Catat does.
 */
const REFUSED_PAGES: readonly string[] = ['/sewa/baru']

/** `pathname` as the router reports it (without the basename). */
export function isInputOnlyPath(pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  if (REFUSED_PAGES.includes(path)) return false
  return ALLOWED_PAGES.includes(path) || ALLOWED_SECTIONS.some((s) => path === s || path.startsWith(`${s}/`))
}
