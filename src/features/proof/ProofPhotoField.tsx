import { useCallback, useId, useState } from 'react'
import { Camera, X } from 'lucide-react'
import { prepareProofPhoto } from './proofUpload'

export interface ProofPhotoFieldProps {
  value: File | null
  onChange: (file: File | null) => void
  /** a "Hanya input" member: the payment cannot be saved without a photo */
  required?: boolean
  /** e.g. PROOF_REQUIRED_MESSAGE after a save without a photo */
  error?: string
}

/** Pick or take the proof photo of a payment (SPEC 7.36), with a preview. A photo that cannot be used is refused here. */
export function ProofPhotoField({ value, onChange, required, error }: ProofPhotoFieldProps) {
  const id = useId()
  const [problem, setProblem] = useState<string | null>(null)

  // the preview's object URL lives exactly as long as the image that shows it
  const showPreview = useCallback(
    (img: HTMLImageElement | null) => {
      if (!img || !value || typeof URL.createObjectURL !== 'function') return
      const url = URL.createObjectURL(value)
      img.src = url
      return () => URL.revokeObjectURL(url)
    },
    [value],
  )

  const pick = async (file: File) => {
    setProblem(null)
    onChange(file)
    try {
      await prepareProofPhoto(file)
    } catch (err) {
      onChange(null)
      setProblem(err instanceof Error ? err.message : 'Foto tidak dapat dipakai. Ambil ulang fotonya.')
    }
  }

  const shownError = problem ?? (value ? null : error)

  return (
    <div className="space-y-1.5" data-testid="proof-photo-field">
      <p className="text-sm font-medium text-slate-700">
        Foto bukti bayar{required ? <span className="text-red-600"> *</span> : <span className="font-normal text-slate-500"> (opsional)</span>}
      </p>
      {value ? (
        <div className="flex items-center gap-3 rounded-lg border border-slate-200 p-2">
          <img ref={showPreview} alt="Pratinjau foto bukti" className="h-16 w-16 rounded-md bg-slate-100 object-cover" />
          <p className="min-w-0 flex-1 truncate text-sm text-slate-700">{value.name}</p>
          <button type="button" aria-label="Hapus foto bukti" onClick={() => onChange(null)} className="shrink-0 rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-red-600">
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <label
          htmlFor={id}
          className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-2 text-sm font-medium text-brand-700 focus-within:ring-2 focus-within:ring-brand-500 hover:bg-slate-50"
        >
          <Camera className="h-4 w-4" aria-hidden /> Ambil / pilih foto
          <input
            id={id}
            type="file"
            accept="image/*"
            className="sr-only"
            aria-label="Foto bukti bayar"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void pick(file)
            }}
          />
        </label>
      )}
      {shownError ? (
        <p role="alert" className="text-xs text-red-600">
          {shownError}
        </p>
      ) : (
        <p className="text-xs text-slate-500">Bukti transfer, atau foto uang tunai dengan kertas bertulisan CASH, nomor kamar, dan jumlahnya.</p>
      )}
    </div>
  )
}
