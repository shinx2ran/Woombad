/**
 * The Catat chat (SPEC 7.36): pure functions over its messages. The chat keeps no state of its own besides the
 * messages: the unsaved entries (the draft) are those of the newest assistant message that carries entries, so they
 * come back with the history after a reload. Nothing here saves anything.
 */
import {
  continuesEntry,
  entrySummary,
  hasPayment,
  MAX_INTAKE_HISTORY,
  normalizeIntakeResult,
  type IntakeEntry,
  type IntakeHistoryItem,
} from '../../domain/intake'
import { formatDate, formatRupiah, formatStay, todayISO } from '../../lib/format'
import { PAYMENT_METHOD_LABEL, type IntakeMessage, type Payment } from '../../types/db'
import type { QuickCheckInSaved } from '../quick/QuickCheckInModal'
import type { ChatProof } from './chatStore'

/** the database deletes older messages; a device copy that has not heard of it yet hides them too */
export const HISTORY_DAYS = 60
export const HISTORY_SHOWN = 200
/** an unsaved entry older than this is no longer offered (nor sent with the next message) */
export const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000
/** the database's limit of one message */
export const MAX_CONTENT_CHARS = 4_000

export const PROOF_PHOTO_TEXT = '[foto bukti bayar]'
export const KTP_PHOTO_TEXT = '[foto KTP]'
export const PROOF_RECEIVED_REPLY = 'Foto bukti diterima. Akan diperiksa setelah disimpan.'
/** the KTP scanner of the form cannot be handed a file, so the photo is added there */
export const KTP_PHOTO_REPLY = 'Foto KTP tidak disimpan di sini. Tambahkan foto KTP di formulir check-in lewat tombol Scan KTP / Paspor.'
export const PROOF_FIRST_HINT = 'Kirim foto bukti bayar dulu.'
export const OFFLINE_NOTE = 'Tanpa sinyal: dibaca tanpa AI, periksa lebih teliti.'
export const RULES_NOTE = 'Dibaca tanpa AI, periksa lebih teliti.'

/** What a message of the assistant carries besides its text. */
export interface ChatPayload {
  /** the unsaved entries after this message ([] = none left); absent = the message does not change them */
  entries?: IntakeEntry[]
  unclear?: string[]
  engine?: 'ai' | 'rules'
  notes?: string
  /** read on the device because there was no connection */
  offline?: boolean
  /** a saved payment whose proof photo is still to be reported */
  saved?: { proofPath: string }
  /** the message (id) whose proof result this is */
  proofFor?: string
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The payload as stored, checked: a row written by another version must not break the page. */
export function readPayload(payload: unknown): ChatPayload {
  if (!isRecord(payload)) return {}
  const out: ChatPayload = {}
  if (Array.isArray(payload.entries)) {
    // the rooms were checked against the list when the message was read: kept as written here
    const roomNames = payload.entries.flatMap((e) => (isRecord(e) && typeof e.room === 'string' ? [e.room] : []))
    out.entries = normalizeIntakeResult({ entries: payload.entries }, { roomNames }).entries
  }
  if (Array.isArray(payload.unclear)) out.unclear = payload.unclear.filter((u): u is string => typeof u === 'string')
  if (payload.engine === 'ai' || payload.engine === 'rules') out.engine = payload.engine
  if (typeof payload.notes === 'string' && payload.notes) out.notes = payload.notes
  if (payload.offline === true) out.offline = true
  if (isRecord(payload.saved) && typeof payload.saved.proofPath === 'string') out.saved = { proofPath: payload.saved.proofPath }
  if (typeof payload.proofFor === 'string') out.proofFor = payload.proofFor
  return out
}

/** The server's (and queued) messages in their order, then those only this page has, newest last. */
export function mergeMessages(stored: readonly IntakeMessage[], local: readonly IntakeMessage[]): IntakeMessage[] {
  const known = new Set(stored.map((m) => m.id))
  return [...stored, ...local.filter((m) => !known.has(m.id))]
}

/** The member's own messages of the last 60 days, the newest 200, oldest first (the order given is kept). */
export function visibleHistory(messages: readonly IntakeMessage[], userId: string, now: Date = new Date()): IntakeMessage[] {
  const oldest = now.getTime() - HISTORY_DAYS * 24 * 60 * 60 * 1000
  return messages.filter((m) => m.user_id === userId && Date.parse(m.created_at) >= oldest).slice(-HISTORY_SHOWN)
}

export interface Draft {
  /** the message that carries it: its bubble shows the cards */
  messageId: string
  payload: ChatPayload
  entries: IntakeEntry[]
}

export function currentDraft(messages: readonly IntakeMessage[], now: Date = new Date()): Draft | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role !== 'assistant') continue
    const payload = readPayload(message.payload)
    if (payload.entries === undefined) continue
    if (payload.entries.length === 0 || now.getTime() - Date.parse(message.created_at) > DRAFT_MAX_AGE_MS) return null
    return { messageId: message.id, payload, entries: payload.entries }
  }
  return null
}

/** The earlier messages sent along with a new one. */
export function historyForParser(messages: readonly IntakeMessage[]): IntakeHistoryItem[] {
  return messages.slice(-MAX_INTAKE_HISTORY).map((m) => ({ role: m.role, content: m.content }))
}

/** A "Hanya input" member saves a payment only with its proof photo (the database refuses it otherwise). */
export function proofMissing(entry: IntakeEntry, who: { inputOnly: boolean; hasProof: boolean }): boolean {
  return who.inputOnly && !who.hasProof && hasPayment(entry)
}

/** The entries without the first one equal to `entry`. */
export function withoutEntry(entries: readonly IntakeEntry[], entry: IntakeEntry): IntakeEntry[] {
  const at = entries.findIndex((e) => sameEntry(e, entry))
  return at < 0 ? [...entries] : entries.filter((_, i) => i !== at)
}

export const sameEntry = (a: IntakeEntry, b: IntakeEntry): boolean => JSON.stringify(a) === JSON.stringify(b)

/**
 * The same event after another message was read: it may say more, but it is still recognisably about the same guest.
 * A new check-in is not "the same" only because the earlier one said neither room nor name.
 */
function isLaterReading(before: IntakeEntry, after: IntakeEntry): boolean {
  if (!continuesEntry(before, after)) return false
  if (before.kind !== 'checkin' || after.kind !== 'checkin') return true
  if (before.room !== null || before.tenant_name !== null) return true
  const figures = [before.rent_total, before.quantity, before.period_type]
  return figures.some((v) => v !== null) && figures.every((v, i) => v === null || v === [after.rent_total, after.quantity, after.period_type][i])
}

/**
 * The chat's proof photo after a message was read and the draft went from `before` to `after`. A photo belongs to one
 * check-in: it stays with it while that entry is read again, and is dropped when the entry is replaced. A photo still
 * without an entry goes to the next check-in when that is the only one; with several the person picks on the card; when
 * what comes next is no check-in, it is dropped.
 */
export function settleProof(proof: ChatProof | null, before: readonly IntakeEntry[], after: readonly IntakeEntry[]): ChatProof | null {
  if (!proof) return null
  const { file, entry } = proof
  if (entry) {
    const exact = after.find((e) => sameEntry(e, entry))
    if (exact) return { file, entry: exact }
    const later = after.filter((e) => isLaterReading(entry, e))
    return later.length === 1 ? { file, entry: later[0] } : later.length > 1 ? { file, entry: null } : null
  }
  const fresh = after.filter((e) => !before.some((b) => sameEntry(b, e) || isLaterReading(b, e)))
  if (fresh.length === 0) return proof
  const checkIns = after.filter((e) => e.kind === 'checkin')
  if (!fresh.some((e) => e.kind === 'checkin')) return null
  return checkIns.length === 1 ? { file, entry: checkIns[0] } : proof
}

/** The photo a check-in form opens with: never one that belongs to another guest. */
export function photoForForm(proof: ChatProof | null, entry: IntakeEntry | null, roomName: string): File | null {
  if (!proof) return null
  if (entry) return proof.entry && sameEntry(proof.entry, entry) ? proof.file : null
  // the quick button: a photo no entry holds, or the one of the unsaved entry for this very room
  return !proof.entry || (proof.entry.kind === 'checkin' && proof.entry.room === roomName) ? proof.file : null
}

/** What "Tersimpan" says about a check-in: the values that were saved, not those of the message. */
export function savedCheckInText(saved: QuickCheckInSaved, offline: boolean): string {
  if (saved.problem) return `Sewa kamar ${saved.roomName} tersimpan, tetapi langkah berikutnya gagal: ${saved.problem} Periksa tagihan dan pembayaran di halaman sewa.`.slice(0, MAX_CONTENT_CHARS)
  const parts = [
    `check-in kamar ${saved.roomName}`,
    saved.tenantName,
    formatStay(saved.startDate, saved.endDate),
    saved.paidAmount > 0 ? `dibayar ${formatRupiah(saved.paidAmount)} (${PAYMENT_METHOD_LABEL[saved.method]})` : 'belum dibayar',
    saved.deposit && `deposit ${formatRupiah(saved.deposit.amount)}${saved.deposit.paidNow ? '' : ' (belum diterima)'}`,
  ]
  return `Tersimpan: ${parts.filter(Boolean).join(', ')}.${offline ? ' Dikirim saat ada sinyal.' : ''}`
}

export function savedExpenseText(saved: { amount: number; description: string; expense_date: string }, offline: boolean): string {
  const parts = [`pengeluaran ${formatRupiah(saved.amount)}`, saved.description.trim(), formatDate(saved.expense_date)]
  return `Tersimpan: ${parts.filter(Boolean).join(', ')}.${offline ? ' Dikirim saat ada sinyal.' : ''}`.slice(0, MAX_CONTENT_CHARS)
}

export const dismissedText = (entry: IntakeEntry): string => `Diabaikan: ${entrySummary(entry)}.`.slice(0, MAX_CONTENT_CHARS)

/** The proof results to add to the chat: for each saved payment that now has a verdict and was not reported yet. */
export function proofReplies(messages: readonly IntakeMessage[], payments: readonly Payment[]): { proofFor: string; content: string }[] {
  const reported = new Set(messages.map((m) => readPayload(m.payload).proofFor))
  return messages.flatMap((message) => {
    const saved = readPayload(message.payload).saved
    if (!saved || reported.has(message.id)) return []
    const payment = payments.find((p) => p.proof_path === saved.proofPath && p.proof_status && p.proof_status !== 'pending')
    if (!payment) return []
    const fallback = payment.proof_status === 'mismatch' ? 'Bukti tidak cocok.' : 'Bukti tidak terbaca.'
    const content = payment.proof_status === 'match' ? 'Bukti cocok.' : `${payment.proof_note || fallback} Perlu dicek pemilik.`
    return [{ proofFor: message.id, content: content.slice(0, MAX_CONTENT_CHARS) }]
  })
}

/** 'Hari ini', 'Kemarin' or the date, for the line between two days. */
export function dayLabel(day: string, now: Date = new Date()): string {
  if (day === todayISO(now)) return 'Hari ini'
  if (day === todayISO(new Date(now.getTime() - 24 * 60 * 60 * 1000))) return 'Kemarin'
  return formatDate(day)
}

/** the local calendar day of a message */
export const dayOf = (message: Pick<IntakeMessage, 'created_at'>): string => todayISO(new Date(message.created_at))

export interface HistoryMember {
  userId: string
  messages: IntakeMessage[]
}
export interface HistoryDay {
  day: string
  members: HistoryMember[]
}

/** The owner's view: the last 60 days by day and member, everything newest first. `messages` come oldest first. */
export function groupHistory(messages: readonly IntakeMessage[], now: Date = new Date()): HistoryDay[] {
  const oldest = now.getTime() - HISTORY_DAYS * 24 * 60 * 60 * 1000
  const newestFirst = [...messages]
    .reverse()
    .filter((m) => Date.parse(m.created_at) >= oldest)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
  const days = new Map<string, Map<string, IntakeMessage[]>>()
  for (const message of newestFirst) {
    const day = dayOf(message)
    const members = days.get(day) ?? new Map<string, IntakeMessage[]>()
    days.set(day, members)
    const own = members.get(message.user_id) ?? []
    members.set(message.user_id, own)
    own.push(message)
  }
  return [...days].map(([day, members]) => ({ day, members: [...members].map(([userId, list]) => ({ userId, messages: list })) }))
}
