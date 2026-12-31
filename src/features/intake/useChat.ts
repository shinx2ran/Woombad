/** The Catat chat of the signed-in member: its history (server, device copy and this page) and how a message is added. */
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useAuth } from '../../hooks/useAuth'
import { useOrg } from '../../hooks/useOrg'
import { useInvalidate, useTable } from '../../hooks/useTable'
import { newId } from '../../lib/ids'
import type { ListOptions } from '../../lib/repo/types'
import type { IntakeMessage } from '../../types/db'
import { MAX_CONTENT_CHARS, mergeMessages, visibleHistory, type ChatPayload } from './chatModel'
import { getChatState, subscribeChat, updateChat, writeInOrder, type ChatState } from './chatStore'

/**
 * Only filtered by the organisation (row-level security keeps a member to the own rows): such a list replaces the
 * device's copy, so it can be read offline and deleted messages leave the device.
 */
export const HISTORY_OPTIONS: ListOptions<IntakeMessage> = { orderBy: { column: 'created_at', ascending: true } }

export function useChat() {
  const { session } = useAuth()
  const { org, repo } = useOrg()
  const invalidate = useInvalidate()
  const userId = session?.user.id ?? ''
  const owner = `${userId}:${org.id}`
  const history = useTable('intake_messages', HISTORY_OPTIONS)
  const state = useSyncExternalStore(subscribeChat, () => getChatState(owner))
  const messages = useMemo(() => visibleHistory(mergeMessages(history.data ?? [], state.local), userId), [history.data, state.local, userId])

  const post = useCallback(
    (role: IntakeMessage['role'], content: string, payload: ChatPayload | null = null): string => {
      const message: IntakeMessage = {
        id: newId(),
        org_id: org.id,
        user_id: userId,
        role,
        content: content.slice(0, MAX_CONTENT_CHARS),
        payload,
        created_at: new Date().toISOString(),
      }
      updateChat(owner, (s) => ({ local: [...s.local, message] }))
      writeInOrder(async () => {
        // no created_at: the database's clock decides when a message is 60 days old, not the phone's
        await repo.insert('intake_messages', { id: message.id, role, content: message.content, payload, user_id: userId })
        await invalidate('intake_messages')
      })
      return message.id
    },
    [owner, org.id, userId, repo, invalidate],
  )

  const update = useCallback((change: (s: ChatState) => Partial<ChatState>) => updateChat(owner, change), [owner])

  return { messages, state, post, update, owner, loading: history.isPending, loaded: history.isSuccess }
}
