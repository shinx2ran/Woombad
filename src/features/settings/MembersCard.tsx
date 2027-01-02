import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { UserPlus, Users } from 'lucide-react'
import { Button, Card, CardBody, CardHeader, LoadingState, useToast } from '../../components/ui'
import { useOrg } from '../../hooks/useOrg'
import { useInvalidate, useTable } from '../../hooks/useTable'
import { MEMBER_ROLE_LABEL } from '../../types/db'
import { InviteModal } from './members/InviteModal'
import { MemberList } from './members/MemberList'
import { PendingInvitations } from './members/PendingInvitations'
import { requireOnline } from '../../lib/offline/requireOnline'

// ---------------------------------------------------------------- Members

export function MembersCard({ isAdmin, currentUserId }: { isAdmin: boolean; currentUserId: string }) {
  const { repo, role: myRole, org, isLocalMode, properties } = useOrg()
  const toast = useToast()
  const qc = useQueryClient()
  const invalidate = useInvalidate()
  const members = useTable('organization_members', { orderBy: { column: 'created_at', ascending: true } })
  // Only admins can read invitations (RLS); staff would just get an empty list.
  const invitations = useTable(
    'invitations',
    { where: { accepted_at: null }, orderBy: { column: 'created_at', ascending: true } },
    { enabled: isAdmin },
  )
  const [inviteOpen, setInviteOpen] = useState(false)

  return (
    <Card>
      <CardHeader
        title="Anggota"
        subtitle="Siapa saja yang bisa membuka data kos ini"
        action={
          isAdmin ? (
            <Button size="sm" icon={<UserPlus className="h-4 w-4" />} onClick={() => setInviteOpen(true)}>
              Undang
            </Button>
          ) : (
            <Users className="h-5 w-5 text-slate-400" />
          )
        }
      />
      <CardBody className="space-y-4">
        {isLocalMode && <p className="text-xs text-amber-700">Mode Demo: undangan baru berfungsi di Mode Online.</p>}

        {members.isPending ? (
          <LoadingState />
        ) : members.isError ? (
          <p className="text-sm text-red-600">Gagal memuat anggota: {members.error.message}</p>
        ) : (
          <MemberList
            members={members.data}
            myRole={myRole}
            currentUserId={currentUserId}
            properties={properties}
            onChangeRole={async (member, role) => {
              await requireOnline(repo)
              await repo.setMemberRole(member.user_id, role)
              toast.success(`Peran ${member.email ?? 'anggota'} sekarang ${MEMBER_ROLE_LABEL[role]}.`)
              await invalidate('organization_members')
              // our own role is cached with the organisation
              if (member.user_id === currentUserId) await qc.invalidateQueries({ queryKey: ['membership'] })
            }}
            onSetInputOnly={async (member, inputOnly) => {
              await requireOnline(repo)
              await repo.setMemberInputOnly(member.user_id, inputOnly)
              toast.success(
                inputOnly ? `${member.email ?? 'Anggota'} sekarang hanya bisa mencatat.` : `${member.email ?? 'Anggota'} kembali menjadi staf biasa.`,
              )
              await invalidate('organization_members')
            }}
            onSetCanCorrect={async (member, value) => {
              await requireOnline(repo)
              await repo.setMemberCanCorrect(member.user_id, value)
              toast.success(
                value
                  ? `${member.email ?? 'Anggota'} sekarang boleh mengoreksi harga & tanggal.`
                  : `${member.email ?? 'Anggota'} tidak lagi boleh mengoreksi harga & tanggal.`,
              )
              await invalidate('organization_members')
            }}
            onSetProperty={async (member, propertyId) => {
              await requireOnline(repo)
              await repo.setMemberProperty(member.user_id, propertyId)
              const kos = properties.find((p) => p.id === propertyId)?.name ?? 'satu kos'
              toast.success(
                propertyId ? `${member.email ?? 'Anggota'} sekarang hanya untuk ${kos}.` : `${member.email ?? 'Anggota'} kembali untuk semua kos.`,
              )
              await invalidate('organization_members')
            }}
            onRemove={async (member) => {
              await requireOnline(repo)
              await repo.removeMember(member.user_id)
              toast.success('Anggota dihapus.')
              await invalidate('organization_members')
            }}
          />
        )}

        {isAdmin && (invitations.data?.length ?? 0) > 0 && (
          <PendingInvitations
            invitations={invitations.data ?? []}
            properties={properties}
            onCancel={async (inv) => {
              try {
                await requireOnline(repo)
                await repo.remove('invitations', inv.id)
              } finally {
                // refresh even when it was already used or cancelled on another device
                await invalidate('invitations')
              }
            }}
          />
        )}

        <RolesHelp isAdmin={isAdmin} />
      </CardBody>

      {inviteOpen && (
        <InviteModal
          orgName={org.name}
          isLocalMode={isLocalMode}
          properties={properties}
          onCreate={async (role, label, access) => {
            await requireOnline(repo)
            const created = await repo.createInvitation(role, label, access)
            void invalidate('invitations')
            return created
          }}
          onClose={() => setInviteOpen(false)}
        />
      )}
    </Card>
  )
}

function RolesHelp({ isAdmin }: { isAdmin: boolean }) {
  return (
    <div className="space-y-1.5 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
      <p>
        <strong className="text-slate-800">Pemilik &amp; Admin</strong>: akses penuh, termasuk harga kamar, rekening, ubah/hapus
        pembayaran, laporan, dan riwayat perubahan. Hanya Pemilik yang dapat mengubah peran anggota.
      </p>
      <p>
        <strong className="text-slate-800">Staf</strong>: mencatat check-in, pembayaran, dan pengeluaran. Harga yang sudah disimpan
        tidak bisa diubah, dan pembayaran tidak bisa diubah, kecuali pemilik mengizinkan koreksi. Tidak dapat mengubah rekening,
        menghapus pembayaran, atau melihat laporan dan riwayat.
      </p>
      {isAdmin && (
        <p>
          <strong className="text-slate-800">Cara mengundang</strong>: tekan Undang, kirim kodenya lewat WhatsApp. Penerima membuat
          akun, lalu kodenya terisi sendiri.
        </p>
      )}
    </div>
  )
}
