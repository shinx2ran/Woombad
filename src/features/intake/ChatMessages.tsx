/** The bubbles of the Catat chat: the member on the right, the assistant on the left, a line between two days. */
import { Fragment, useCallback, type ReactNode } from 'react'
import { clsx } from 'clsx'
import { formatDate } from '../../lib/format'
import type { IntakeMessage } from '../../types/db'
import { dayLabel, dayOf, OFFLINE_NOTE, readPayload, RULES_NOTE } from './chatModel'

/** The photo of a message of this visit (photos are not kept in the history). */
function Thumbnail({ photo }: { photo: File }) {
  // the object URL lives exactly as long as the image that shows it
  const show = useCallback(
    (img: HTMLImageElement | null) => {
      if (!img || typeof URL.createObjectURL !== 'function') return
      const url = URL.createObjectURL(photo)
      img.src = url
      return () => URL.revokeObjectURL(url)
    },
    [photo],
  )
  return <img ref={show} alt="Foto yang dikirim" className="mb-1 h-28 w-28 rounded-lg bg-slate-100 object-cover" />
}

const time = (iso: string) => new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })

export function ChatMessages({
  messages,
  photos,
  cards,
}: {
  messages: IntakeMessage[]
  photos: ReadonlyMap<string, File>
  /** what goes under a bubble of the assistant (the cards of the draft), or null */
  cards: (message: IntakeMessage) => ReactNode
}) {
  return (
    <ol className="space-y-2" aria-label="Percakapan">
      {messages.map((message, i) => {
        const own = message.role === 'user'
        const payload = own ? {} : readPayload(message.payload)
        const day = dayOf(message)
        const photo = photos.get(message.id)
        return (
          <Fragment key={message.id}>
            {(i === 0 || dayOf(messages[i - 1]) !== day) && (
              <li className="py-1 text-center text-xs font-medium text-slate-500">
                <span title={formatDate(day)}>{dayLabel(day)}</span>
              </li>
            )}
            <li className={clsx('flex flex-col gap-1.5', own ? 'items-end' : 'items-start')} data-testid={own ? 'chat-user' : 'chat-assistant'}>
              <div
                className={clsx(
                  'max-w-[85%] rounded-2xl px-3 py-2 text-sm break-words whitespace-pre-wrap',
                  own ? 'rounded-br-sm bg-brand-700 text-white' : 'rounded-bl-sm border border-slate-200 bg-white text-slate-900',
                )}
              >
                {photo && <Thumbnail photo={photo} />}
                {message.content}
                <span className={clsx('mt-0.5 block text-right text-[10px]', own ? 'text-white/70' : 'text-slate-400')}>{time(message.created_at)}</span>
              </div>
              {payload.notes && <p className="max-w-[85%] px-1 text-xs text-slate-600">{payload.notes}</p>}
              {payload.engine === 'rules' && <p className="px-1 text-xs text-amber-800">{payload.offline ? OFFLINE_NOTE : RULES_NOTE}</p>}
              {!own && cards(message)}
            </li>
          </Fragment>
        )
      })}
    </ol>
  )
}
