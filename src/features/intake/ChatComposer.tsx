/** The bottom of the Catat chat: quick buttons, the photo being sent, the text box with paste, photo and send. */
import { useRef, useState, type ReactNode } from 'react'
import { Camera, ClipboardPaste, SendHorizontal, X } from 'lucide-react'
import { Button, useToast } from '../../components/ui'

const ICON_BUTTON = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200 disabled:opacity-40'

export function ChatComposer({
  text,
  onText,
  onSend,
  onPhoto,
  proof,
  proofFor,
  onRemoveProof,
  disabled,
  reading,
  quick,
  large = false,
}: {
  text: string
  onText: (text: string) => void
  onSend: () => void
  /** a chosen photo and what it is */
  onPhoto: (file: File, kind: 'proof' | 'ktp') => void
  /** the proof photo waiting for a payment */
  proof: File | null
  /** the check-in it belongs to, e.g. 'check-in kamar A3'; null while none is picked */
  proofFor: string | null
  onRemoveProof: () => void
  /** the rooms are not loaded yet */
  disabled: boolean
  reading: boolean
  quick: ReactNode
  /** SPEC 7.38: in the page (not stuck to the bottom), with a word on every button; `quick` is not shown */
  large?: boolean
}) {
  const toast = useToast()
  const [chosen, setChosen] = useState<File | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const canPaste = typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function'

  const paste = async () => {
    try {
      const clip = await navigator.clipboard.readText()
      if (!clip.trim()) return toast.error('Papan klip kosong. Salin dulu pesannya di WhatsApp.')
      onText(clip)
    } catch {
      toast.error('Papan klip tidak dapat dibaca. Tahan di kotak lalu pilih Tempel.')
    }
  }
  const pick = (kind: 'proof' | 'ktp') => {
    if (chosen) onPhoto(chosen, kind)
    setChosen(null)
  }

  return (
    <div
      className={
        large
          ? 'space-y-3 border-t-2 border-slate-200 pt-4'
          : 'sticky bottom-[calc(3.4rem+env(safe-area-inset-bottom))] z-20 -mx-4 mt-3 -mb-10 space-y-2 border-t border-slate-200 bg-slate-50 px-4 py-2 md:bottom-0 md:-mx-6 md:-mb-8 md:px-6'
      }
    >
      {!large && <div className="flex flex-wrap gap-2">{quick}</div>}

      {chosen && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white p-2" role="group" aria-label="Foto ini apa?">
          <p className="min-w-0 flex-1 basis-full truncate text-sm text-slate-700">Foto ini apa? {chosen.name}</p>
          <Button size="sm" onClick={() => pick('proof')}>
            Bukti bayar
          </Button>
          <Button size="sm" variant="secondary" onClick={() => pick('ktp')}>
            KTP
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setChosen(null)}>
            Batal
          </Button>
        </div>
      )}

      {proof && (
        <p className="flex items-center gap-2 text-xs text-emerald-800">
          <span className="min-w-0 truncate">
            {proofFor ? `Foto bukti untuk ${proofFor}` : 'Foto bukti belum dipasang ke isian'}: {proof.name}
          </span>
          <button type="button" aria-label="Hapus foto bukti" onClick={onRemoveProof} className="shrink-0 rounded p-1 hover:bg-slate-200">
            <X className="h-3.5 w-3.5" />
          </button>
        </p>
      )}

      {large && (
        <div className="space-y-3">
          <label htmlFor="chat-pesan" className="block text-base font-semibold text-slate-900">
            Pesan
          </label>
          <textarea
            id="chat-pesan"
            rows={Math.min(6, Math.max(2, text.split('\n').length))}
            value={text}
            onChange={(e) => onText(e.target.value)}
            placeholder="Tempel pesan WhatsApp di sini"
            className="w-full resize-none rounded-lg border-2 border-slate-500 bg-white px-3 py-2.5 text-xl text-slate-900 placeholder:text-slate-500"
          />
          <div className="flex gap-3">
            {canPaste && (
              <Button variant="outline" className="flex-1" icon={<ClipboardPaste className="h-6 w-6" />} onClick={paste}>
                Tempel pesan
              </Button>
            )}
            <Button variant="outline" className="flex-1" icon={<Camera className="h-6 w-6" />} onClick={() => fileRef.current?.click()}>
              Kirim foto
            </Button>
          </div>
          <Button fullWidth className="min-h-16 !text-xl" icon={<SendHorizontal className="h-6 w-6" />} onClick={onSend} disabled={disabled} loading={reading}>
            Kirim pesan
          </Button>
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        data-testid="chat-photo-input"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) setChosen(file)
        }}
      />

      {!large && (
      <div className="flex items-end gap-1">
        {canPaste && (
          <button type="button" className={ICON_BUTTON} aria-label="Tempel" title="Tempel" onClick={paste}>
            <ClipboardPaste className="h-5 w-5" />
          </button>
        )}
        <button type="button" className={ICON_BUTTON} aria-label="Kirim foto" title="Kirim foto" onClick={() => fileRef.current?.click()}>
          <Camera className="h-5 w-5" />
        </button>
        <textarea
          aria-label="Pesan"
          rows={Math.min(5, Math.max(1, text.split('\n').length))}
          value={text}
          onChange={(e) => onText(e.target.value)}
          onKeyDown={(e) => {
            // Enter alone is a new line (messages from WhatsApp have several)
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              if (!disabled && !reading) onSend()
            }
          }}
          placeholder="Tulis pesan"
          className="min-h-11 min-w-0 flex-1 resize-none rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-base text-slate-900 placeholder:text-slate-400 focus:border-brand-600 focus:ring-2 focus:ring-brand-200 focus:outline-none sm:text-sm"
        />
        <Button className="h-11 w-11 shrink-0 !px-0" aria-label="Kirim" title="Kirim" onClick={onSend} disabled={disabled} loading={reading}>
          {!reading && <SendHorizontal className="h-5 w-5" />}
        </Button>
      </div>
      )}
    </div>
  )
}
