import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { MemberRole, Organization, Property } from '../types/db'
import { getRepo, bindOrg, LocalRepo, NotMemberError, OfflineRepo, type OrgRepo } from '../lib/repo'
import { isFetchFailure } from '../lib/networkError'
import { adoptUser, cacheMembership, deviceGeneration, forgetMembership, readCachedMembership, rememberInputOnly } from '../lib/offline/userData'
import { startMirrorRefresh } from '../lib/offline/refresh'
import { startSyncSession } from '../lib/offline/syncSession'
import { JoinOrganization } from '../features/auth/JoinOrganization'
import { clearPendingCode, readPendingEntry } from '../features/auth/pendingCode'
import { useToast } from '../components/ui'
import { buildDemoDb, DEMO_ORG_ID } from '../lib/repo/demoSeed'
import { useAuth } from './useAuth'
import { ErrorScreen } from '../components/ErrorBoundary'

const SELECTED_PROPERTY_KEY = 'woombad.selectedProperty'
/** The role can change on another phone (owner demotes an admin); a PWA may stay open for days. */
const MEMBERSHIP_STALE_MS = 60_000

/** "all" means every property in the organisation. */
export type PropertySelection = 'all' | string

interface OrgContextValue {
  org: Organization
  role: MemberRole
  /** staff flagged "Hanya input": only Catat, Sewa and the account page (the database enforces the data rules) */
  inputOnly: boolean
  /**
   * may correct saved prices, dates and money: owners/admins, and staff flagged "Boleh koreksi harga & tanggal" (the
   * database enforces the same, can_correct_terms)
   */
  canCorrect: boolean
  /**
   * "Staf untuk satu kos" (SPEC 7.41): the only kos this staff member sees and records, else null (the database enforces
   * the same). When set, `properties` holds that kos alone, the selection is forced to it and useTable/useRow drop the
   * rows of other kos.
   */
  memberPropertyId: string | null
  repo: OrgRepo
  properties: Property[]
  /** currently selected property filter for list pages / dashboard */
  selectedPropertyId: PropertySelection
  setSelectedPropertyId: (id: PropertySelection) => void
  /** convenience: ids to filter by (all property ids when "all") — for list pages */
  propertyFilterIds: string[]
  /**
   * For src/domain finance/export/occupancy functions: `undefined` when "all" (include shared rows with
   * property_id null), otherwise the single selected id. Never pass `propertyFilterIds` to those functions.
   */
  financePropertyIds: string[] | undefined
  refreshProperties: () => Promise<void>
  /** demo mode only: wipe and reseed demo data */
  resetDemoData: () => Promise<void>
  isLocalMode: boolean
}

const OrgContext = createContext<OrgContextValue | null>(null)

/**
 * Online, the last membership of this user is kept on the device (SPEC 7.35): when the server cannot be reached the
 * app opens with it. Only a network failure uses it; NotMemberError and every other error behave as before, and a
 * cached membership of another user id is never read.
 */
async function loadMembership(userId: string, email: string | null) {
  const repo = getRepo()
  if (repo.mode === 'local') {
    const local = repo as LocalRepo
    if (local.isEmpty()) local.replaceAll(buildDemoDb())
    return fetchMembership(repo, userId, email)
  }
  await adoptUser(userId)
  // offline for sure: no point waiting for requests that cannot be sent
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const cached = await readCachedMembership(userId)
    if (cached) return cached
  }
  // taken before the request: a sign-out meanwhile must not leave this result on the device
  const generation = deviceGeneration()
  try {
    const result = await fetchMembership(repo, userId, email)
    void cacheMembership(userId, result, generation)
    rememberInputOnly(result.inputOnly)
    return result
  } catch (err) {
    // no longer a member (or never): the old copy must not open the app offline
    if (err instanceof NotMemberError) await forgetMembership(userId)
    // strict: a refusal that arrives as the browser goes offline is still a refusal
    if (!isFetchFailure(err)) throw err
    const cached = await readCachedMembership(userId)
    if (cached) return cached
    throw err
  }
}

async function fetchMembership(repo: ReturnType<typeof getRepo>, userId: string, email: string | null) {
  // Membership is resolved server-side (ensure_membership RPC): the client never creates organisations
  // and never picks an organisation itself, which closes the "invite the owner into my org" attack.
  const orgId = await repo.ensureMembership({ id: userId, email })
  const [org, members] = await Promise.all([
    repo.get('organizations', orgId),
    repo.list('organization_members', { where: { org_id: orgId, user_id: userId } }),
  ])
  if (!org) throw new Error('Organisasi tidak ditemukan.')
  const role: MemberRole = members[0]?.role ?? 'staff'
  return {
    org,
    role,
    inputOnly: role === 'staff' && members[0]?.input_only === true,
    canCorrect: role !== 'staff' || members[0]?.can_correct === true,
    propertyId: role === 'staff' ? (members[0]?.property_id ?? null) : null,
  }
}

// Texts of a write the database refused for the user's role: RLS, a role check in a trigger/RPC, or an
// update/delete that matched no row the user may change.
const REFUSED_RE = /izin|Hanya pemilik|Tidak memiliki akses|permission denied|row-level security|PGRST116|multiple \(or no\) rows/i

/** Re-reads the role after a refused write, so a demoted member stops seeing actions they lost. */
function refetchRoleOnRefusal(repo: OrgRepo, onRefused: () => void): OrgRepo {
  const watch =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await fn(...args)
      } catch (err) {
        if (err instanceof Error && REFUSED_RE.test(err.message)) onRefused()
        throw err
      }
    }
  return {
    ...repo,
    insert: watch(repo.insert),
    insertMany: watch(repo.insertMany),
    update: watch(repo.update),
    remove: watch(repo.remove),
    uploadFile: watch(repo.uploadFile),
    removeFile: watch(repo.removeFile),
    createInvitation: watch(repo.createInvitation),
    setMemberRole: watch(repo.setMemberRole),
    setMemberInputOnly: watch(repo.setMemberInputOnly),
    setMemberCanCorrect: watch(repo.setMemberCanCorrect),
    setMemberProperty: watch(repo.setMemberProperty),
    removeMember: watch(repo.removeMember),
    redateLease: watch(repo.redateLease),
    reviseCheckout: watch(repo.reviseCheckout),
    cancelMistakenCheckin: watch(repo.cancelMistakenCheckin),
  }
}

export function OrgProvider({ children, fallback }: { children: ReactNode; fallback: ReactNode }) {
  const { session } = useAuth()
  const queryClient = useQueryClient()
  const toast = useToast()
  const userId = session?.user.id ?? ''
  const email = session?.user.email ?? null

  const membership = useQuery({
    queryKey: ['membership', userId],
    queryFn: () => loadMembership(userId, email),
    // a non-member is a normal state (join screen), not a transient failure
    retry: (count, err) => !(err instanceof NotMemberError) && count < 1,
    enabled: Boolean(userId),
    staleTime: MEMBERSHIP_STALE_MS,
    refetchOnWindowFocus: true,
  })

  const orgId = membership.data?.org.id
  const repo = useMemo(
    () =>
      orgId
        ? refetchRoleOnRefusal(bindOrg(getRepo(), orgId), () => void queryClient.invalidateQueries({ queryKey: ['membership'] }))
        : null,
    [orgId, queryClient],
  )

  // The copy of the data on this device (Mode Online): once per app start, when the connection returns, and every
  // ten minutes while the app is visible. Never blocks the screen and never shows an error.
  useEffect(() => {
    if (!orgId) return
    const base = getRepo()
    if (!(base instanceof OfflineRepo)) return
    return startMirrorRefresh(() => base.refreshAll(orgId))
  }, [orgId])

  // The sender of the offline queue (SPEC 7.35, phase 2), Mode Online only: it delivers the records made without a
  // connection, and once the queue is empty every query is read again. Stopped when the user or the organisation changes.
  useEffect(() => {
    if (!orgId || !userId) return
    const base = getRepo()
    if (!(base instanceof OfflineRepo)) return
    return startSyncSession(base, orgId, {
      invalidateAll: () => void queryClient.invalidateQueries(),
      notify: (message, kind, durationMs) => toast.toast(message, kind, durationMs ? { durationMs } : undefined),
    })
  }, [orgId, userId, queryClient, toast])

  // An invitation link opened by a member: the join screen never shows, so drop the code here.
  const isMember = membership.isSuccess
  useEffect(() => {
    if (!isMember || !readPendingEntry()) return
    clearPendingCode()
    toast.toast('Anda sudah menjadi anggota; kode undangan tidak dipakai.')
  }, [isMember, toast])

  const propertiesQuery = useQuery({
    queryKey: ['org', orgId, 'properties'],
    queryFn: () => repo!.list('properties', { orderBy: { column: 'name', ascending: true } }),
    enabled: Boolean(repo),
  })

  const [selectedPropertyId, setSelected] = useState<PropertySelection>(() => {
    try {
      return localStorage.getItem(SELECTED_PROPERTY_KEY) ?? 'all'
    } catch {
      return 'all'
    }
  })
  const setSelectedPropertyId = useCallback((id: PropertySelection) => {
    setSelected(id)
    try {
      localStorage.setItem(SELECTED_PROPERTY_KEY, id)
    } catch {
      /* ignore */
    }
  }, [])

  // SPEC 7.41: the one kos of a limited staff member; only staff can have one
  const memberPropertyId = membership.data?.role === 'staff' ? (membership.data.propertyId ?? null) : null
  const allProperties = propertiesQuery.data
  const properties = useMemo(() => {
    const list = allProperties ?? []
    return memberPropertyId ? list.filter((p) => p.id === memberPropertyId) : list
  }, [allProperties, memberPropertyId])
  // Reset selection if the stored property no longer exists. Not for a limited member: her kos overrides the stored
  // selection without rewriting it (the phone may be shared).
  useEffect(() => {
    if (memberPropertyId) return
    if (selectedPropertyId !== 'all' && propertiesQuery.isSuccess && !properties.some((p) => p.id === selectedPropertyId)) {
      setSelectedPropertyId('all')
    }
  }, [memberPropertyId, selectedPropertyId, properties, propertiesQuery.isSuccess, setSelectedPropertyId])

  // the limit changed on another phone while the app was open: what was read under the old one is read again
  const seenLimit = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    if (!membership.data || !orgId) return
    if (seenLimit.current !== undefined && seenLimit.current !== memberPropertyId) void queryClient.invalidateQueries({ queryKey: ['org', orgId] })
    seenLimit.current = memberPropertyId
  }, [membership.data, orgId, memberPropertyId, queryClient])

  const value = useMemo<OrgContextValue | null>(() => {
    if (!membership.data || !repo) return null
    // her kos even when the list does not hold it (never "all")
    const selected = memberPropertyId ?? selectedPropertyId
    const propertyFilterIds = selected === 'all' ? properties.map((p) => p.id) : [selected]
    const financePropertyIds = selected === 'all' ? undefined : [selected]
    return {
      org: membership.data.org,
      role: membership.data.role,
      inputOnly: membership.data.role === 'staff' && membership.data.inputOnly === true,
      canCorrect: membership.data.role === 'owner' || membership.data.role === 'admin' || membership.data.canCorrect === true,
      memberPropertyId,
      repo,
      properties,
      selectedPropertyId: selected,
      setSelectedPropertyId,
      propertyFilterIds,
      financePropertyIds,
      refreshProperties: async () => {
        await queryClient.invalidateQueries({ queryKey: ['org', orgId, 'properties'] })
      },
      resetDemoData: async () => {
        if (repo.mode !== 'local') return
        ;(repo.raw as LocalRepo).replaceAll(buildDemoDb())
        await queryClient.invalidateQueries()
      },
      isLocalMode: repo.mode === 'local',
    }
  }, [membership.data, memberPropertyId, repo, properties, selectedPropertyId, setSelectedPropertyId, queryClient, orgId])

  if (membership.isError && membership.error instanceof NotMemberError) {
    return <JoinOrganization onJoined={() => void queryClient.invalidateQueries({ queryKey: ['membership', userId] })} />
  }
  // a failed background refresh keeps the app on the role it already has
  if (membership.isError && !membership.data) return <ErrorScreen error={membership.error} />
  if (!value || propertiesQuery.isPending) return <>{fallback}</>
  return <OrgContext.Provider value={value}>{children}</OrgContext.Provider>
}

export function useOrg(): OrgContextValue {
  const ctx = useContext(OrgContext)
  if (!ctx) throw new Error('useOrg must be used inside <OrgProvider>')
  return ctx
}

/** Shortcut for the org-bound repository. */
export function useRepo(): OrgRepo {
  return useOrg().repo
}

// Re-export for convenience in feature modules.
export { DEMO_ORG_ID }
