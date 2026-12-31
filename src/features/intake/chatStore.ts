/**
 * What the Catat chat keeps in memory, per account and organisation, so it is still there after a visit to another page:
 * the messages not yet in the history query, the photos (they are never stored in the history), the rooms picked by
 * hand, and the writing of messages, one after the other so their order is kept.
 */
import type { IntakeEntry } from '../../domain/intake'
import type { IntakeMessage } from '../../types/db'

/** A proof photo from the chat and the check-in it belongs to (null: none yet). */
export interface ChatProof {
  file: File
  entry: IntakeEntry | null
}

export interface ChatState {
  /** messages added on this page (the history query has them once they are saved) */
  local: readonly IntakeMessage[]
  /** a message is being read */
  reading: boolean
  /** the proof photo for the next payment */
  proof: ChatProof | null
  /** photos sent in the chat, by message id (thumbnails) */
  photos: ReadonlyMap<string, File>
  /** rooms picked by hand, by the entry's key */
  picked: Readonly<Record<string, string>>
  /** a lease opened from a check-out card (room: the one picked): once it has ended, that entry is done */
  checkout: { leaseId: string; room: string; entry: IntakeEntry } | null
  /** text in the input box */
  text: string
  /** proof results already added (message ids), so one is never added twice */
  reported: ReadonlySet<string>
}

const EMPTY: ChatState = { local: [], reading: false, proof: null, photos: new Map(), picked: {}, checkout: null, text: '', reported: new Set() }

const states = new Map<string, ChatState>()
const listeners = new Set<() => void>()
let writes: Promise<unknown> = Promise.resolve()

export const getChatState = (owner: string): ChatState => states.get(owner) ?? EMPTY

export function updateChat(owner: string, change: (state: ChatState) => Partial<ChatState>): void {
  const state = getChatState(owner)
  states.set(owner, { ...state, ...change(state) })
  for (const listener of [...listeners]) listener()
}

export function subscribeChat(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Saves one message after the ones before it. A failure is not shown: without a connection the message is queued by the
 * repo itself, and a refused one only stays on the screen.
 */
export function writeInOrder(write: () => Promise<unknown>): void {
  writes = writes.then(write).catch(() => undefined)
}

/** Test helper: forgets everything. */
export function resetChatStore(): void {
  states.clear()
  writes = Promise.resolve()
}
