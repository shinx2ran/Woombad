/**
 * Pesan bibi, the app side of the "parse-intake" Edge Function: send the pasted message and check what comes back.
 * Mode Demo has no server, and a server that cannot be reached, is not set up or does not answer within 20 s must not
 * stop the work: all read the message on the device with the simple rules of src/domain/intake.ts.
 */
import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js'
import {
  composeReply,
  guardPayments,
  MAX_INTAKE_ENTRIES,
  MAX_INTAKE_HISTORY,
  MAX_INTAKE_HISTORY_CHARS,
  normalizeIntakeResult,
  parseIntakeByRules,
  type IntakeEntry,
  type IntakeHistoryItem,
  type IntakeResult,
} from '../../domain/intake'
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

/** the note of a reading made on the device because the server did not answer */
export const UNREACHABLE_NOTE = 'Server tidak terjangkau: pesan dibaca tanpa AI. Periksa semua isian.'

/** how long the server may take before the message is read on the device */
export const PARSE_TIMEOUT_MS = 20_000
export const SLOW_NOTE = 'Server terlalu lama menjawab: pesan dibaca tanpa AI. Periksa semua isian.'

/** the function's limits for the room list; longer names are still matched on the device */
const MAX_ROOMS = 200
const MAX_ROOM_CHARS = 20
const UPSTREAM_MESSAGE = 'Server tidak dapat membaca pesan saat ini. Coba lagi.'

/** The reason to read on the device instead (shown with the result), or the error to show. */
async function onFailure(err: unknown): Promise<{ note: string } | ParseIntakeError> {
  if (err instanceof FunctionsFetchError || isFetchFailure(err)) return { note: UNREACHABLE_NOTE }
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

/** The function call, given up after `PARSE_TIMEOUT_MS`; `late` tells that this is what happened. */
async function invokeInTime(body: Record<string, unknown>, signal: AbortSignal | undefined): Promise<{ data: unknown; error: unknown } | 'late'> {
  const controller = new AbortController()
  const stop = () => controller.abort(signal?.reason)
  signal?.addEventListener('abort', stop, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => {
      resolve('late')
      controller.abort()
    }, PARSE_TIMEOUT_MS)
  })
  try {
    return await Promise.race([getSupabase().functions.invoke('parse-intake', { body, signal: controller.signal }), late])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
  }
}

/**
 * Read a message into entries for the form. `history` holds the earlier messages of the chat (not `text` itself; the
 * newest are sent) and `draft` the entries not saved yet: the result is the state after this message, with the chat
 * answer in `reply`. Throws ParseIntakeError with a message to show as is; an aborted `signal` throws its reason.
 */
export async function parseIntake(args: {
  orgId: string
  text: string
  today: string
  roomNames: string[]
  history?: IntakeHistoryItem[]
  draft?: IntakeEntry[]
  signal?: AbortSignal
}): Promise<IntakeResult> {
  const { orgId, text, today, roomNames, signal } = args
  signal?.throwIfAborted()
  const history = (args.history ?? [])
    .map((h) => ({ role: h.role, content: h.content.slice(0, MAX_INTAKE_HISTORY_CHARS) }))
    .filter((h) => h.content.trim() !== '')
    .slice(-MAX_INTAKE_HISTORY)
  const draft = (args.draft ?? []).slice(0, MAX_INTAKE_ENTRIES)
  const byRules = () => parseIntakeByRules(text, { today, roomNames, draft })
  if (!isSupabaseConfigured) return byRules()

  let data: unknown
  try {
    const rooms = [...new Set(roomNames)].filter((r) => r.length <= MAX_ROOM_CHARS).slice(0, MAX_ROOMS)
    const body = { orgId, text, today, rooms, ...(history.length > 0 ? { history } : {}), ...(draft.length > 0 ? { draft } : {}) }
    const res = await invokeInTime(body, signal)
    signal?.throwIfAborted()
    if (res === 'late') return { ...byRules(), notes: SLOW_NOTE }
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
  // the message's own words about part payment hold, also against a reading that left them out
  const checked = guardPayments(normalizeIntakeResult(result, { roomNames }), text, draft, today)
  return { ...checked, reply: checked.reply || composeReply(checked), engine: 'ai' }
}
