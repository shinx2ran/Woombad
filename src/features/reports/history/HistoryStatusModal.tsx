import { useState } from 'react'
import { Button, Modal, Textarea, useToast } from '../../../components/ui'
import { useUpdate } from '../../../hooks/useTable'
import { formatDate, formatRupiah } from '../../../lib/format'
import { HISTORY_INCOME_STATUSES, HISTORY_INCOME_STATUS_LABEL, type HistoryIncome, type HistoryIncomeStatus } from '../../../types/db'

/**
 * "Ubah status" (SPEC 7.34.3): the owner or an admin decides whether a row counts. Only `status` and `remark` are sent;
 * online the database refuses any other column. A reason is required unless the status is Dihitung.
 */
export function HistoryStatusModal({ row, onClose }: { row: HistoryIncome | null; onClose: () => void }) {
  // the form is remounted per row (key), so its state starts from that row
  return (
    <Modal open={row !== null} onClose={onClose} title="Ubah status">
      {row && <StatusForm key={row.id} row={row} onClose={onClose} />}
    </Modal>
  )
}

function StatusForm({ row, onClose }: { row: HistoryIncome; onClose: () => void }) {
  const toast = useToast()
  const update = useUpdate('history_income')
  const [status, setStatus] = useState<HistoryIncomeStatus>(row.status)
  const [remark, setRemark] = useState(row.remark)
  const [error, setError] = useState<string | undefined>()

  const save = async () => {
    const reason = remark.trim()
    if (status !== 'counted' && reason === '') {
      setError('Alasan wajib diisi.')
      return
    }
    setError(undefined)
    // nothing changed: no write, so no empty entry in Riwayat perubahan
    if (status === row.status && reason === row.remark) {
      onClose()
      return
    }
    try {
      await update.mutateAsync({ id: row.id, patch: { status, remark: reason } })
      toast.success('Status diperbarui')
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal mengubah status.')
    }
  }

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <div className="text-sm text-slate-600">
        <p className="font-medium text-slate-900">
          {row.room_label || '-'} · {row.tenant_name || '-'}
        </p>
        <p>
          {formatDate(row.paid_at)} · <span className="tabular-nums">{formatRupiah(row.amount)}</span>
        </p>
      </div>
      <fieldset>
        <legend className="mb-1 text-sm font-medium text-slate-700">Status</legend>
        <div className="space-y-1.5">
          {HISTORY_INCOME_STATUSES.map((s) => (
            <label key={s} className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
              <input type="radio" name="history-status" className="h-4 w-4 accent-brand-700" checked={status === s} onChange={() => setStatus(s)} />
              {HISTORY_INCOME_STATUS_LABEL[s]}
            </label>
          ))}
        </div>
      </fieldset>
      <Textarea
        label="Alasan"
        value={remark}
        onChange={(e) => {
          setRemark(e.target.value)
          setError(undefined)
        }}
        error={error}
        hint={status === 'counted' ? 'Boleh kosong bila Dihitung.' : 'Wajib diisi selain Dihitung.'}
      />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          Batal
        </Button>
        <Button type="submit" loading={update.isPending}>
          Simpan
        </Button>
      </div>
    </form>
  )
}
