import { PageHeader } from '../../components/ui'
import { useAuth } from '../../hooks/useAuth'
import { useOrg } from '../../hooks/useOrg'
import { OrganizationCard } from './OrganizationCard'
import { MembersCard } from './MembersCard'
import { DataCard } from './DataCard'
import { AuditCard } from './AuditCard'
import { InstallCard } from './InstallCard'
import { AboutCard } from './AboutCard'
import { KosShortcutCard } from './KosShortcutCard'
import { ScanCreditCard } from './ScanCreditCard'
import { KtpScanCard } from './KtpScanCard'
import { OutboxCard } from './OutboxCard'
import { RiwayatCatatCard } from './RiwayatCatatCard'

export function SettingsPage() {
  const { org, role, inputOnly, repo, isLocalMode } = useOrg()
  const { auth, session } = useAuth()
  const isAdmin = role === 'owner' || role === 'admin'

  const account = <AboutCard onSignOut={() => auth.signOut()} email={session?.user.email ?? null} repoMode={repo.mode} />

  // "Hanya input": the records still waiting, the account and Keluar; nothing about the kos
  if (inputOnly) {
    return (
      <>
        <PageHeader title="Pengaturan" />
        <div className="grid gap-4 lg:grid-cols-2">
          {!isLocalMode && <OutboxCard />}
          {account}
        </div>
      </>
    )
  }

  return (
    <>
      <PageHeader title="Pengaturan" subtitle={isLocalMode ? 'Mode Demo: data hanya di perangkat ini' : 'Mode Online: data tersinkron lewat Supabase'} />
      <div className="grid gap-4 lg:grid-cols-2">
        <KosShortcutCard isAdmin={isAdmin} />
        {!isLocalMode && <OutboxCard />}
        <OrganizationCard orgId={org.id} orgName={org.name} role={role} isAdmin={isAdmin} isLocalMode={isLocalMode} />
        <MembersCard isAdmin={isAdmin} currentUserId={session?.user.id ?? ''} />
        {isAdmin && <KtpScanCard isLocalMode={isLocalMode} />}
        {isAdmin && <ScanCreditCard isLocalMode={isLocalMode} />}
        <DataCard isLocalMode={isLocalMode} isAdmin={isAdmin} />
        <InstallCard />
        {account}
        {isAdmin && <RiwayatCatatCard />}
        {isAdmin && <AuditCard isLocalMode={isLocalMode} />}
      </div>
    </>
  )
}
