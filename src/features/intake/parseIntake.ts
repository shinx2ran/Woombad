/**
 * Pesan bibi, the app side of the "parse-intake" Edge Function: send the pasted message and check what comes back.
 * Mode Demo has no server, and a server that cannot be reached or is not set up must not stop the work: both read the
 * message on the device with the simple rules of src/domain/intake.ts.
 */
import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js'
import { normalizeIntakeResult, parseIntakeByRules, type IntakeResult } from '../../domain/intake'
import { isFetchFailure } from '../../lib/networkError'
import { getSupabase, isSupabaseConfigured } from '../../lib/supabase'

/** A message for the person; `code` is the function's error code (or a local one). */
export class ParseIntakeError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ParseIntakeError'
    this.code = code
  }
}

/** the function's limits for the room list; longer names are still matched on the device */
const MAX_ROOMS = 200
const MAX_ROOM_CHARS = 20
const UPSTREAM_MESSAGE = 'Server tidak dapat membaca pesan saat ini. Coba lagi.'

/** The reason to read on the device instead (shown with the result), or the error to show. */
async function onFailure(err: unknown): Promise<{ note: string } | ParseIntakeError> {
  if (err instanceof FunctionsFetchError || isFetchFailure(err)) return { note: 'Server tidak terjangkau: pesan dibaca tanpa AI. Periksa semua isian.' }
  if (!(err instanceof FunctionsHttpError)) return new ParseIntakeError('upstream', UPSTREAM_MESSAGE)
  const response = err.context as Response | undefined
  if (response?.status === 404) return { note: 'Pembacaan AI belum tersedia di server: pesan dibaca tanpa AI. Periksa semua isian.' }
  const payload = await response
    ?.clone()
    .json()
    .catch(() => null)
  if (!payload || typeof payload.error !== 'string' || typeof payload.message !== 'string') return new ParseIntakeError('upstream', UPSTREAM_MESSAGE)
  // the function's own words say why (no key, credit used up), so the owner still learns it
  if (response?.status === 503 && payload.error === 'not_configured') return { note: `Dibaca tanpa AI. ${payload.message}` }
  return new ParseIntakeError(payload.error, payload.message)
}

/**
 * Read a pasted message into entries for the form. Throws ParseIntakeError with a message to show as is; an aborted
 * `signal` throws its reason.
 */
export async function parseIntake(args: { orgId: string; text: string; today: string; roomNames: string[]; signal?: AbortSignal }): Promise<IntakeResult> {
  const { orgId, text, today, roomNames, signal } = args
  signal?.throwIfAborted()
  const byRules = () => parseIntakeByRules(text, { today, roomNames })
  if (!isSupabaseConfigured) return byRules()

  let data: unknown
  try {
    const rooms = [...new Set(roomNames)].filter((r) => r.length <= MAX_ROOM_CHARS).slice(0, MAX_ROOMS)
    const res = await getSupabase().functions.invoke('parse-intake', { body: { orgId, text, today, rooms }, signal })
    if (res.error) throw res.error
    data = res.data
  } catch (err) {
    signal?.throwIfAborted()
    const failure = await onFailure(err)
    if (failure instanceof ParseIntakeError) throw failure
    const local = byRules()
    return { ...local, notes: failure.note }
  }
  signal?.throwIfAborted()
  const result = (data as { result?: unknown } | null)?.result
  if (!result || typeof result !== 'object' || !Array.isArray((result as { entries?: unknown }).entries)) {
    throw new ParseIntakeError('upstream', 'Hasil baca tidak lengkap. Coba lagi.')
  }
  return { ...normalizeIntakeResult(result, { roomNames }), engine: 'ai' }
}
