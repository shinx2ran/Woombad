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

/**
 * SPEC 7.38: one stay, in its short view (SimpleLeaseView). Only an id: the list of stays and the "Sewa baru" wizard are
 * closed, in any spelling the router would match with them (it ignores case, and decodes %62aru to baru).
 */
const ONE_STAY = /^\/sewa\/(?!baru$)[a-z0-9_-]+$/i

/** `pathname` as the router reports it (without the basename). */
export function isInputOnlyPath(pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  return ALLOWED_PAGES.includes(path) || ONE_STAY.test(path)
}
