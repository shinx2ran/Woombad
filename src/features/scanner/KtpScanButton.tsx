import { useState } from 'react'
import { Camera } from 'lucide-react'
import { Button } from '../../components/ui'
import { DocumentScanner } from './DocumentScanner'
import type { EngineLock } from './engine'
import { ktpScanValues, type KtpScanValues } from './ktpScanValues'
import type { ScanPrefill } from './types'
import { useScanEngine } from './useScanEngine'

export interface KtpScanButtonProps {
  /**
   * the accepted values of one scan; `image` is the photo that was read, for forms that keep it; `read` is everything the
   * reader saw (also what was left unticked). false = the form used nothing of it (DocumentScanner `onApply`)
   */
  onResult: (values: KtpScanValues, image: Blob | null, read?: ScanPrefill) => void | false
  /** what the form holds now: a differing value starts unticked in the review, so typing is never overwritten silently */
  current?: { fullName?: string; nik?: string }
  /** passed to DocumentScanner: no reader switch, no on-device fallback (a "Hanya input" member always has this) */
  engineLock?: EngineLock
  /** the button's words; default 'Foto KTP' */
  label?: string
  disabled?: boolean
}

/**
 * A "Foto KTP" button that opens the document scanner in its place and hands back name, NIK and the other tenant
 * fields: for a short form (e.g. Daftar tunggu). Drawn large for a "Hanya input" member.
 */
export function KtpScanButton({ onResult, current, engineLock, label = 'Foto KTP', disabled }: KtpScanButtonProps) {
  const { inputOnly } = useScanEngine()
  const [open, setOpen] = useState(false)

  if (open) {
    return (
      <DocumentScanner
        autoStart
        engineLock={engineLock}
        current={{ id_type: 'ktp', full_name: current?.fullName?.trim() || undefined, nik: current?.nik?.trim() || undefined }}
        onApply={(prefill, image, read) => {
          setOpen(false)
          return onResult(ktpScanValues(prefill), image, read)
        }}
        onCancel={() => setOpen(false)}
      />
    )
  }
  if (inputOnly) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className="flex min-h-16 w-full items-center justify-center gap-3 rounded-xl bg-brand-800 px-4 text-xl font-semibold text-white focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-400 active:bg-brand-900 disabled:cursor-not-allowed disabled:opacity-70"
      >
        <Camera className="h-6 w-6" aria-hidden />
        {label}
      </button>
    )
  }
  return (
    <Button type="button" variant="secondary" fullWidth disabled={disabled} icon={<Camera className="h-4 w-4" />} onClick={() => setOpen(true)}>
      {label}
    </Button>
  )
}
