import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ImageOff } from 'lucide-react'
import { Badge, Button, LoadingState, Modal } from '../../components/ui'
import { useOrg } from '../../hooks/useOrg'
import type { Payment } from '../../types/db'
import { PROOF_BADGE, proofStateOf } from './proofStatus'

/**
 * The proof photo line of one payment (SPEC 7.36): the verdict, its note, "Lihat bukti" and, for owner/admin, "Tandai
 * sudah dicek" (`onMarkChecked`). Nothing for a payment without a photo.
 */
export function PaymentProof({ payment, onMarkChecked }: { payment: Payment; onMarkChecked?: () => Promise<void> }) {
  const [viewing, setViewing] = useState(false)
  const [busy, setBusy] = useState(false)
  const state = proofStateOf(payment)
  if (!state) return null
  const badge = PROOF_BADGE[state]

  const mark = async () => {
    if (!onMarkChecked) return
    setBusy(true)
    try {
      await onMarkChecked()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-1 space-y-1" data-testid="payment-proof">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Badge tone={badge.tone}>{badge.text}</Badge>
        <button type="button" className="text-xs font-medium text-brand-700 underline" onClick={() => setViewing(true)}>
          Lihat bukti
        </button>
        {onMarkChecked && state !== 'match' && (
          <button type="button" className="text-xs font-medium text-brand-700 underline disabled:opacity-50" disabled={busy} onClick={() => void mark()}>
            Tandai sudah dicek
          </button>
        )}
      </div>
      {payment.proof_note && <p className="text-xs text-slate-600">{payment.proof_note}</p>}
      {viewing && <ProofModal path={payment.proof_path as string} onClose={() => setViewing(false)} />}
    </div>
  )
}

/** The photo itself, by a signed URL (the pattern of ReceiptModal; Mode Demo has no storage). */
function ProofModal({ path, onClose }: { path: string; onClose: () => void }) {
  const { repo, org, isLocalMode } = useOrg()
  const urlQuery = useQuery({
    queryKey: ['org', org.id, 'proof-url', path],
    queryFn: () => repo.getFileUrl('receipts', path),
    staleTime: 60_000,
  })
  const url = urlQuery.data ?? null

  return (
    <Modal
      open
      onClose={onClose}
      title="Foto bukti bayar"
      size="sm"
      footer={
        <>
          {url && (
            <a href={url} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center rounded-lg px-4 text-sm font-medium text-brand-700 hover:bg-brand-50">
              Buka ukuran penuh
            </a>
          )}
          <Button variant="outline" onClick={onClose}>
            Tutup
          </Button>
        </>
      }
    >
      {urlQuery.isPending ? (
        <LoadingState label="Memuat foto…" />
      ) : url ? (
        <img src={url} alt="Foto bukti bayar" className="mx-auto max-h-[60vh] w-auto rounded-lg border border-slate-200 object-contain" />
      ) : (
        <div className="flex flex-col items-center gap-2 py-6 text-center text-sm text-slate-500">
          <ImageOff className="h-8 w-8 text-slate-300" />
          {isLocalMode ? 'Mode Demo tidak menyimpan foto bukti.' : 'Foto belum bisa dibuka: belum terkirim, atau tidak ada koneksi.'}
        </div>
      )}
    </Modal>
  )
}
