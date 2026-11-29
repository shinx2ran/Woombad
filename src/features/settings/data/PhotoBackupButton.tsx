import { useState } from 'react'
import { Images } from 'lucide-react'
import { Button, useToast } from '../../../components/ui'
import { useOrg } from '../../../hooks/useOrg'
import { datedFileName, downloadBlob } from '../../../components/deviceData'
import { buildPhotoBackup, photoBackupMessage } from './photoBackup'

const FETCH_TIMEOUT_MS = 60_000

/** Online, owner/admin: KTP/passport photos, receipts and logos in one ZIP (SPEC 6.5). Mode Demo stores no photos. */
export function PhotoBackupButton() {
  const { repo } = useOrg()
  const toast = useToast()
  const [label, setLabel] = useState<string | null>(null)

  const run = async () => {
    setLabel('Menyiapkan daftar foto…')
    try {
      const result = await buildPhotoBackup(
        repo,
        (url) => fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }), // a stalled download becomes a failed file
        (done, total) => setLabel(`Mengambil foto ${done}/${total}…`),
      )
      if (!result.zip) {
        toast.success(photoBackupMessage(result))
        return
      }
      downloadBlob(new Blob([result.zip as BlobPart], { type: 'application/zip' }), datedFileName('foto-cadangan-online', new Date(), 'zip'))
      const message = photoBackupMessage(result)
      if (result.failed > 0) toast.error(message)
      else toast.success(message)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal mengunduh foto.')
    } finally {
      setLabel(null)
    }
  }

  return (
    <Button variant="outline" icon={<Images className="h-4 w-4" />} onClick={() => void run()} loading={label !== null}>
      {label ?? 'Unduh foto KTP & struk (ZIP)'}
    </Button>
  )
}
