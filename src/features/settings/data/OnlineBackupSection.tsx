import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { Download, Upload } from 'lucide-react'
import { Button, useToast } from '../../../components/ui'
import { useOrg } from '../../../hooks/useOrg'
import { translateDbError } from '../../../lib/repo/supabaseRepo'
import { BackupStatus } from './BackupStatus'
import { DemoImportModal } from './DemoImportModal'
import { PhotoBackupButton } from './PhotoBackupButton'
import { downloadBackup } from './backupFile'
import { fetchOrgBackup } from './orgData'

/** Online mode, owner/admin: full JSON backup and the move from Mode Demo (?impor=demo, from the dashboard, opens it). */
export function OnlineBackupSection() {
  const { repo } = useOrg()
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const [downloading, setDownloading] = useState(false)
  const [importOpen, setImportOpen] = useState(() => params.get('impor') === 'demo')

  const closeImport = () => {
    setImportOpen(false)
    if (params.has('impor')) {
      setParams(
        (p) => {
          p.delete('impor')
          return p
        },
        { replace: true },
      )
    }
  }

  const download = async () => {
    setDownloading(true)
    try {
      downloadBackup(await fetchOrgBackup(repo), 'cadangan-online')
      toast.success('Cadangan diunduh.')
    } catch (err) {
      toast.error(err instanceof Error ? translateDbError(err.message) : 'Gagal membuat cadangan.')
    } finally {
      setDownloading(false)
    }
  }

  return (
    <>
      <div className="space-y-2 border-t border-slate-100 pt-3">
        <p className="text-sm font-medium text-slate-900">Cadangan</p>
        <p className="text-sm text-slate-600">
          Salinan terenkripsi dibuat otomatis setiap Minggu malam dan disimpan 90 hari. Unduh juga cadangan sebulan sekali dan
          simpan sendiri di tempat aman (mis. Google Drive). Foto KTP, struk, dan logo tidak ikut di file ini: unduh terpisah
          lewat tombol ZIP di bawah. Kedua file berisi data pribadi penyewa, jangan dibagikan.
        </p>
        <BackupStatus photosSeparate />
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" icon={<Download className="h-4 w-4" />} onClick={download} loading={downloading}>
            Unduh cadangan lengkap (JSON)
          </Button>
          <PhotoBackupButton />
        </div>
      </div>

      <div className="space-y-2 border-t border-slate-100 pt-3">
        <p className="text-sm font-medium text-slate-900">Pindah dari Mode Demo</p>
        <p className="text-sm text-slate-600">Punya data di Mode Demo? Pindahkan ke sini. Data yang sudah ada online tidak diubah.</p>
        <Button variant="outline" icon={<Upload className="h-4 w-4" />} onClick={() => setImportOpen(true)}>
          Impor dari Mode Demo
        </Button>
      </div>

      {importOpen && <DemoImportModal onClose={closeImport} />}
    </>
  )
}
