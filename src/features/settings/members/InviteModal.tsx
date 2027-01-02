import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useBlocker } from 'react-router'
import { Copy, KeyRound, Link2, MessageCircle, TriangleAlert } from 'lucide-react'
import { Button, Input, Modal, Select, useToast } from '../../../components/ui'
import { MEMBER_ROLE_LABEL, type Property } from '../../../types/db'
import type { CreatedInvitation, InvitationAccess } from '../../../lib/repo'
import { errorMessage } from '../../auth/networkError'
import { RoleOptions } from './RoleOptions'
import { ALL_KOS_LABEL, CAN_CORRECT_HELP, CAN_CORRECT_LABEL, INPUT_ONLY_HELP, INPUT_ONLY_LABEL, NO_LABEL, ONE_KOS_HELP, ONE_KOS_LABEL, invitationAccessText } from './permissions'
import { COPY_FAILED_HINT, COPY_SELECTED_HINT, copyText } from './clipboard'
import { buildInviteMessage, buildJoinUrl, formatExpiry, whatsappShareUrl } from './inviteLink'

export type InviteRole = 'admin' | 'staff'
const INVITE_ROLES: readonly InviteRole[] = ['admin', 'staff']

interface Created extends CreatedInvitation {
  label: string | null
  role: InviteRole
  access: InvitationAccess
  /** the name of the code's one kos, null for all kos */
  kosName: string | null
}

/**
 * Two steps: who/role form, then the code. For a staff code the form also asks what the member is given on joining
 * ("Hanya input", "Boleh koreksi harga & tanggal", one kos when there are two or more), so a helper never sees the full staff app first. The plain code exists only in this dialog (the database keeps
 * a hash), so closing it before the code was sent or copied asks first, also on the Android Back button.
 * While the code is being created the dialog cannot be closed: the invitation would exist without its code.
 */
export function InviteModal({
  orgName,
  isLocalMode,
  properties,
  onCreate,
  onClose,
}: {
  orgName: string
  isLocalMode: boolean
  /** the kos of the organisation: with two or more, a staff code can be for one of them (SPEC 7.41) */
  properties: Property[]
  onCreate: (role: InviteRole, label: string | null, access: InvitationAccess) => Promise<CreatedInvitation>
  onClose: () => void
}) {
  const [label, setLabel] = useState('')
  // no default: Admin and Staf differ a lot, so the owner picks one on purpose
  const [role, setRole] = useState<InviteRole | null>(null)
  // staff only, both off until ticked; kept while the role is switched to Admin and back, sent only for Staf
  const [inputOnly, setInputOnly] = useState(false)
  const [canCorrect, setCanCorrect] = useState(false)
  /** '' = all kos */
  const [propertyId, setPropertyId] = useState('')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<Created | null>(null)
  const [sent, setSent] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const unsent = created !== null && !sent

  // Back leaves the page and would drop the code: block it and ask, like the close button does.
  // While the code is being created Back is simply ignored.
  const blocker = useBlocker(creating || unsent)
  useEffect(() => {
    if (blocker.state === 'blocked' && !unsent) blocker.reset()
  }, [blocker, unsent])
  const asking = unsent && (confirmClose || blocker.state === 'blocked')

  // Reload or leaving the site (e.g. Back on the first page) cannot be blocked in-app; let the browser ask.
  useEffect(() => {
    if (!unsent) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsent])

  const create = async (e: FormEvent) => {
    e.preventDefault()
    if (creating || !role) return
    setError(null)
    setCreating(true)
    const trimmed = label.trim() || null
    // only a kos that is offered on this screen: with one kos there is no choice
    const kos = role === 'staff' && properties.length > 1 ? properties.find((p) => p.id === propertyId) : undefined
    const access: InvitationAccess = { inputOnly: role === 'staff' && inputOnly, canCorrect: role === 'staff' && canCorrect, propertyId: kos?.id ?? null }
    try {
      const result = await onCreate(role, trimmed, access)
      setCreated({ ...result, label: trimmed, role, access, kosName: kos?.name ?? null })
    } catch (err) {
      setError(errorMessage(err, 'Gagal membuat kode.'))
    } finally {
      setCreating(false)
    }
  }

  const requestClose = () => {
    if (creating) return
    if (unsent) setConfirmClose(true)
    else onClose()
  }
  const keepOpen = () => {
    if (blocker.state === 'blocked') blocker.reset()
    setConfirmClose(false)
  }
  const closeWithoutSending = () => {
    if (blocker.state === 'blocked') blocker.proceed()
    onClose()
  }

  let footer
  if (!created) {
    footer = (
      <>
        <Button variant="ghost" onClick={onClose} disabled={creating}>
          Batal
        </Button>
        <Button type="submit" form="invite-form" loading={creating} disabled={!role} icon={<KeyRound className="h-4 w-4" />}>
          Buat kode
        </Button>
      </>
    )
  } else if (asking) {
    footer = (
      <>
        <Button variant="ghost" onClick={keepOpen}>
          Kembali
        </Button>
        <Button variant="danger" onClick={closeWithoutSending}>
          Tutup
        </Button>
      </>
    )
  } else {
    footer = <Button onClick={requestClose}>Selesai</Button>
  }

  return (
    <Modal open onClose={requestClose} title={created ? 'Kode undangan' : 'Undang anggota'} size="sm" footer={footer}>
      {created ? (
        asking ? (
          <div className="space-y-2 text-sm text-slate-700">
            <p className="font-medium text-slate-900">Tutup tanpa mengirim kode?</p>
            <p>
              Kode ini tidak bisa dilihat lagi setelah ditutup. Jika belum terkirim, batalkan undangannya di daftar{' '}
              <strong>Undangan menunggu</strong>, lalu buat kode baru.
            </p>
          </div>
        ) : (
          <InviteResult created={created} orgName={orgName} onSent={() => setSent(true)} />
        )
      ) : (
        <form id="invite-form" onSubmit={create} className="space-y-4">
          <Input
            label="Untuk siapa?"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            maxLength={60}
            placeholder="Misalnya: Istri, Pak Udin"
            hint="Supaya Anda ingat kode ini untuk siapa."
            autoFocus
          />
          <RoleOptions label="Peran" roles={INVITE_ROLES} value={role} onChange={setRole} />
          {role === 'staff' && (
            <fieldset className="space-y-3 rounded-lg border border-slate-200 p-3">
              <legend className="px-1 text-sm font-medium text-slate-700">Untuk staf ini</legend>
              <AccessOption label={INPUT_ONLY_LABEL} help={INPUT_ONLY_HELP} checked={inputOnly} onChange={setInputOnly} />
              <AccessOption label={CAN_CORRECT_LABEL} help={CAN_CORRECT_HELP} checked={canCorrect} onChange={setCanCorrect} />
              {properties.length > 1 && (
                <Select
                  label={ONE_KOS_LABEL}
                  value={propertyId}
                  onChange={(e) => setPropertyId(e.target.value)}
                  options={[{ value: '', label: ALL_KOS_LABEL }, ...properties.map((p) => ({ value: p.id, label: p.name }))]}
                  hint={ONE_KOS_HELP}
                />
              )}
              <p className="text-xs text-slate-500">Berlaku begitu ia bergabung. Bisa diubah kapan saja di daftar anggota.</p>
            </fieldset>
          )}
          {!role && <p className="text-xs text-slate-500">Pilih peran dulu, lalu tekan Buat kode.</p>}
          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}
          {isLocalMode && <p className="text-xs text-amber-700">Mode Demo: kode bisa dibuat, tetapi undangan baru berfungsi di Mode Online.</p>}
        </form>
      )}
    </Modal>
  )
}

/** One choice of a staff code: a tick box with its explanation; the whole row is the target. */
function AccessOption({ label, help, checked, onChange }: { label: string; help: string; checked: boolean; onChange: (value: boolean) => void }) {
  const helpId = useId()
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <input
        type="checkbox"
        role="switch"
        className="mt-0.5 h-5 w-5 shrink-0 accent-brand-700"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={label}
        aria-describedby={helpId}
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-slate-900">{label}</span>
        <span id={helpId} className="block text-xs text-slate-600">
          {help}
        </span>
      </span>
    </label>
  )
}

function InviteResult({ created, orgName, onSent }: { created: Created; orgName: string; onSent: () => void }) {
  const toast = useToast()
  const codeRef = useRef<HTMLInputElement>(null)
  const linkRef = useRef<HTMLInputElement>(null)
  const link = buildJoinUrl(created.code)
  const message = buildInviteMessage({ orgName, role: created.role, code: created.code, link, expiresAt: created.expiresAt })

  const copy = async (text: string, field: HTMLInputElement | null, done: string) => {
    const result = await copyText(text, field)
    if (result === 'copied') {
      toast.success(done)
      onSent()
    } else {
      toast.toast(result === 'selected' ? COPY_SELECTED_HINT : COPY_FAILED_HINT)
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">
        Untuk: {created.label ? <strong className="text-slate-900">{created.label}</strong> : NO_LABEL} ·{' '}
        {MEMBER_ROLE_LABEL[created.role]}
        {invitationAccessText(created.access, created.kosName)}
      </p>
      <div>
        <input
          ref={codeRef}
          readOnly
          value={created.code}
          aria-label="Kode undangan"
          className="h-16 w-full rounded-xl border border-slate-200 bg-slate-50 text-center font-mono text-3xl font-bold tracking-widest text-slate-900 focus:border-brand-500 focus:outline-none"
        />
        <p className="mt-1 text-center text-xs text-slate-500">Berlaku sampai {formatExpiry(created.expiresAt)}</p>
      </div>

      <div className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
        <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <p>
          Kode ini <strong>hanya ditampilkan sekali</strong>. Kirim sekarang. Jika hilang, batalkan undangan ini lalu buat kode baru.
        </p>
      </div>

      <a
        href={whatsappShareUrl(message)}
        target="_blank"
        rel="noopener noreferrer"
        onClick={onSent}
        className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-5 text-base font-medium text-white hover:bg-emerald-700 focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 focus-visible:outline-none"
      >
        <MessageCircle className="h-5 w-5" aria-hidden /> Kirim lewat WhatsApp
      </a>
      <div className="grid grid-cols-2 gap-2">
        <Button variant="outline" icon={<Link2 className="h-4 w-4" />} onClick={() => copy(link, linkRef.current, 'Tautan disalin.')}>
          Salin tautan
        </Button>
        <Button variant="outline" icon={<Copy className="h-4 w-4" />} onClick={() => copy(created.code, codeRef.current, 'Kode disalin.')}>
          Salin kode
        </Button>
      </div>
      <input
        ref={linkRef}
        readOnly
        value={link}
        aria-label="Tautan undangan"
        className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 px-2 text-xs text-slate-600 focus:border-brand-500 focus:outline-none"
      />
    </div>
  )
}
