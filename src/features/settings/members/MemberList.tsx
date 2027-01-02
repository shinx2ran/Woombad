import { useId, useState } from 'react'
import { ChevronRight, Trash2 } from 'lucide-react'
import { Badge, Button, Modal } from '../../../components/ui'
import { formatDate } from '../../../lib/format'
import { MEMBER_ROLE_LABEL, MEMBER_ROLES, type MemberRole, type OrganizationMember, type Property } from '../../../types/db'
import { errorMessage } from '../../auth/networkError'
import { RoleOptions } from './RoleOptions'
import {
  canChangeRole,
  canRemoveMember,
  canSetCanCorrect,
  canSetInputOnly,
  canSetMemberProperty,
  ALL_KOS_LABEL,
  ONE_KOS_HELP,
  ONE_KOS_LABEL,
  CAN_CORRECT_HELP,
  CAN_CORRECT_LABEL,
  INPUT_ONLY_HELP,
  INPUT_ONLY_LABEL,
} from './permissions'

const ROLE_TONE = { owner: 'brand', admin: 'info', staff: 'neutral' } as const

function memberName(m: OrganizationMember): string {
  return m.email ?? 'Anggota tanpa email'
}

export function MemberList({
  members,
  myRole,
  currentUserId,
  properties,
  onChangeRole,
  onSetInputOnly,
  onSetCanCorrect,
  onSetProperty,
  onRemove,
}: {
  members: OrganizationMember[]
  myRole: MemberRole
  currentUserId: string
  /** the kos of the organisation, for the one kos of a staff member (SPEC 7.41) */
  properties: Property[]
  onChangeRole: (member: OrganizationMember, role: MemberRole) => Promise<void>
  onSetInputOnly: (member: OrganizationMember, inputOnly: boolean) => Promise<void>
  onSetCanCorrect: (member: OrganizationMember, value: boolean) => Promise<void>
  onSetProperty: (member: OrganizationMember, propertyId: string | null) => Promise<void>
  onRemove: (member: OrganizationMember) => Promise<void>
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = members.find((m) => m.id === selectedId) ?? null

  return (
    <>
      <ul className="divide-y divide-slate-100">
        {members.map((m) => {
          const isSelf = m.user_id === currentUserId
          const manageable = canChangeRole(myRole, m, currentUserId, members) || canRemoveMember(myRole, m, currentUserId)
          const body = (
            <>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-900">
                  {memberName(m)}
                  {isSelf && <span className="ml-1 text-xs font-normal text-slate-500">(Anda)</span>}
                </p>
                <p className="text-xs text-slate-500">Bergabung {formatDate(m.created_at)}</p>
              </div>
              <Badge tone={ROLE_TONE[m.role]}>{MEMBER_ROLE_LABEL[m.role]}</Badge>
            </>
          )
          return (
            <li key={m.id}>
              {manageable ? (
                <button
                  type="button"
                  onClick={() => setSelectedId(m.id)}
                  className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-slate-50"
                  aria-label={`Atur ${memberName(m)}`}
                >
                  {body}
                  <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
                </button>
              ) : (
                <div className="flex items-center gap-3 py-2.5">{body}</div>
              )}
              {canSetInputOnly(myRole, m, currentUserId) && (
                <MemberSwitch
                  label={INPUT_ONLY_LABEL}
                  help={INPUT_ONLY_HELP}
                  name={memberName(m)}
                  checked={m.input_only === true}
                  onChange={(value) => onSetInputOnly(m, value)}
                />
              )}
              {canSetCanCorrect(myRole, m, currentUserId) && (
                <MemberSwitch
                  label={CAN_CORRECT_LABEL}
                  help={CAN_CORRECT_HELP}
                  name={memberName(m)}
                  checked={m.can_correct === true}
                  onChange={(value) => onSetCanCorrect(m, value)}
                />
              )}
              {canSetMemberProperty(myRole, m, currentUserId) && (properties.length > 1 || m.property_id) && (
                <MemberKos name={memberName(m)} value={m.property_id ?? null} properties={properties} onChange={(value) => onSetProperty(m, value)} />
              )}
            </li>
          )
        })}
      </ul>

      {selected && (
        <ManageMemberModal
          key={selected.id}
          member={selected}
          isSelf={selected.user_id === currentUserId}
          allowRole={canChangeRole(myRole, selected, currentUserId, members)}
          allowRemove={canRemoveMember(myRole, selected, currentUserId)}
          onChangeRole={(role) => onChangeRole(selected, role)}
          onRemove={() => onRemove(selected)}
          onClose={() => setSelectedId(null)}
        />
      )}
    </>
  )
}

/** Saved at once (online only). It sits below the row, outside the button that opens "Atur anggota". */
function MemberSwitch({ label, help, name, checked, onChange }: { label: string; help: string; name: string; checked: boolean; onChange: (value: boolean) => Promise<void> }) {
  const helpId = useId()
  const [pending, setPending] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)

  const change = async (value: boolean) => {
    setError(null)
    setPending(value)
    try {
      await onChange(value)
    } catch (err) {
      setError(errorMessage(err, 'Gagal menyimpan.'))
    } finally {
      setPending(null)
    }
  }

  return (
    <div className="pb-2.5">
      <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-800">
        <input
          type="checkbox"
          role="switch"
          className="h-4 w-4 accent-brand-700"
          checked={pending ?? checked}
          disabled={pending !== null}
          onChange={(e) => void change(e.target.checked)}
          aria-label={`${label}: ${name}`}
          aria-describedby={helpId}
        />
        {label}
      </label>
      <p id={helpId} className="mt-0.5 pl-6 text-xs text-slate-500">
        {help}
      </p>
      {error && (
        <p role="alert" className="mt-1 pl-6 text-xs text-red-600">
          {error}
        </p>
      )}
    </div>
  )
}

/** The one kos of a staff member (SPEC 7.41): saved at once like the switches above it. */
function MemberKos({ name, value, properties, onChange }: { name: string; value: string | null; properties: Property[]; onChange: (value: string | null) => Promise<void> }) {
  const id = useId()
  /** undefined = nothing on its way */
  const [pending, setPending] = useState<string | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const shown = pending === undefined ? value : pending

  const change = async (next: string | null) => {
    setError(null)
    setPending(next)
    try {
      await onChange(next)
    } catch (err) {
      setError(errorMessage(err, 'Gagal menyimpan.'))
    } finally {
      setPending(undefined)
    }
  }

  return (
    <div className="pb-2.5">
      <div className="flex items-center gap-2">
        <label htmlFor={id} className="text-sm font-medium text-slate-800">
          {ONE_KOS_LABEL}
        </label>
        <select
          id={id}
          className="h-9 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200 disabled:opacity-60"
          value={shown ?? ''}
          disabled={pending !== undefined}
          onChange={(e) => void change(e.target.value || null)}
          aria-label={`${ONE_KOS_LABEL}: ${name}`}
          aria-describedby={`${id}-help`}
        >
          <option value="">{ALL_KOS_LABEL}</option>
          {properties.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          {/* a limit whose kos is not in the list must not read as "Semua kos" */}
          {shown && !properties.some((p) => p.id === shown) && <option value={shown}>Kos lain</option>}
        </select>
      </div>
      <p id={`${id}-help`} className="mt-0.5 text-xs text-slate-500">
        {shown ? ONE_KOS_HELP : 'Melihat dan mencatat untuk semua kos.'}
      </p>
      {error && (
        <p role="alert" className="mt-1 text-xs text-red-600">
          {error}
        </p>
      )}
    </div>
  )
}

function ManageMemberModal({
  member,
  isSelf,
  allowRole,
  allowRemove,
  onChangeRole,
  onRemove,
  onClose,
}: {
  member: OrganizationMember
  isSelf: boolean
  allowRole: boolean
  allowRemove: boolean
  onChangeRole: (role: MemberRole) => Promise<void>
  onRemove: () => Promise<void>
  onClose: () => void
}) {
  const [role, setRole] = useState<MemberRole>(member.role)
  const [step, setStep] = useState<'main' | 'remove'>('main')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (action: () => Promise<void>) => {
    setError(null)
    setBusy(true)
    try {
      await action()
      onClose()
    } catch (err) {
      setError(errorMessage(err, 'Gagal menyimpan.'))
      setBusy(false)
    }
  }

  const footer =
    step === 'remove' ? (
      <>
        <Button variant="ghost" onClick={() => setStep('main')} disabled={busy}>
          Kembali
        </Button>
        <Button variant="danger" loading={busy} onClick={() => run(onRemove)}>
          Hapus
        </Button>
      </>
    ) : (
      <>
        <Button variant="ghost" onClick={onClose}>
          Tutup
        </Button>
        {allowRole && (
          <Button loading={busy} disabled={role === member.role} onClick={() => run(() => onChangeRole(role))}>
            Simpan peran
          </Button>
        )}
      </>
    )

  return (
    <Modal open onClose={onClose} title={step === 'remove' ? 'Hapus anggota?' : 'Atur anggota'} size="sm" footer={footer}>
      <div className="space-y-4">
        <div>
          <p className="truncate text-sm font-medium text-slate-900">
            {memberName(member)}
            {isSelf && <span className="ml-1 text-xs font-normal text-slate-500">(Anda)</span>}
          </p>
          <p className="text-xs text-slate-500">
            {MEMBER_ROLE_LABEL[member.role]} · bergabung {formatDate(member.created_at)}
          </p>
        </div>

        {step === 'remove' ? (
          <p className="text-sm text-slate-700">
            <strong>{memberName(member)}</strong> tidak akan bisa membuka data kos ini lagi. Data yang pernah ia catat tetap tersimpan.
          </p>
        ) : (
          <>
            {allowRole && (
              <>
                <RoleOptions label="Peran" roles={MEMBER_ROLES} value={role} onChange={setRole} />
                {isSelf && role !== 'owner' && (
                  <p className="text-xs text-amber-700">Anda tidak akan bisa mengubah peran anggota lagi setelah ini.</p>
                )}
              </>
            )}
            {allowRemove && (
              <div className="border-t border-slate-100 pt-3">
                <button
                  type="button"
                  onClick={() => setStep('remove')}
                  disabled={busy}
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-red-200 px-4 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-60"
                >
                  <Trash2 className="h-4 w-4" aria-hidden /> Hapus dari daftar anggota
                </button>
              </div>
            )}
          </>
        )}

        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}
