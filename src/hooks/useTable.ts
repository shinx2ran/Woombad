import { useCallback } from 'react'
import { useMutation, useQuery, useQueryClient, type UseQueryOptions } from '@tanstack/react-query'
import type { OrgInsert, OrgTableName, Row, Update } from '../types/db'
import type { ListOptions } from '../lib/repo'
import { runAsOfflineAction } from '../lib/offline/actionGroup'
import { requireOnline } from '../lib/offline/requireOnline'
import { ownKosRows } from './kosLimit'
import { useOrg } from './useOrg'

/**
 * Query keys: ['org', orgId, table, opts]. Mutations invalidate ['org', orgId, table] so every
 * list of that table refreshes. Dependent tables (e.g. invoices after a payment) must be
 * invalidated explicitly with `useInvalidate()`.
 */
export function tableKey(orgId: string, table: OrgTableName, opts?: unknown) {
  return opts === undefined ? (['org', orgId, table] as const) : (['org', orgId, table, opts] as const)
}

/**
 * For a staff member tied to one kos (SPEC 7.41) the rows of other kos are left out of what the screen gets (ownKosRows);
 * the cached query and the repo stay whole. `everyKos` turns that off: only for the input of invoice numbering, which
 * counts every invoice of the organisation, and for the check whether a kept expense form was saved after all.
 */
export function useTable<T extends OrgTableName>(
  table: T,
  opts?: ListOptions<Row<T>>,
  queryOpts?: Omit<UseQueryOptions<Row<T>[]>, 'queryKey' | 'queryFn' | 'select'> & { everyKos?: boolean },
) {
  const { repo, org, memberPropertyId } = useOrg()
  const { everyKos, ...rest } = queryOpts ?? {}
  const limit = everyKos ? null : (memberPropertyId ?? null)
  // stable, so the filtered list keeps its identity between renders
  const select = useCallback((rows: Row<T>[]) => ownKosRows(table, rows, limit), [table, limit])
  return useQuery<Row<T>[]>({
    queryKey: tableKey(org.id, table, opts ?? {}),
    queryFn: () => repo.list(table, opts),
    ...rest,
    ...(limit ? { select } : {}),
  })
}

export function useRow<T extends OrgTableName>(table: T, id: string | undefined) {
  const { repo, org, memberPropertyId } = useOrg()
  const limit = memberPropertyId ?? null
  const select = useCallback((row: Row<T> | null) => (row && ownKosRows(table, [row], limit).length > 0 ? row : null), [table, limit])
  return useQuery<Row<T> | null>({
    queryKey: ['org', org.id, table, 'row', id],
    queryFn: () => (id ? repo.get(table, id) : Promise.resolve(null)),
    enabled: Boolean(id),
    ...(limit ? { select } : {}),
  })
}

export function useInvalidate() {
  const qc = useQueryClient()
  const { org } = useOrg()
  return (...tables: OrgTableName[]) =>
    Promise.all(tables.map((t) => qc.invalidateQueries({ queryKey: tableKey(org.id, t) })))
}

/**
 * The generic insert/update hooks serve forms of both kinds. Only these tables (with the label of their offline action) take part in the offline queue (the
 * routine records, SPEC 7.35); a write to any other table (kos, kamar, add-on, data historis) is refused first thing
 * while there is no connection or records wait. Delete (`useRemove`) is always online-only.
 */
const QUEUED_OFFLINE: ReadonlyMap<OrgTableName, string> = new Map<OrgTableName, string>([['tenants', 'Penghuni']])

export function useInsert<T extends OrgTableName>(table: T, alsoInvalidate: OrgTableName[] = []) {
  const { repo } = useOrg()
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: async (row: OrgInsert<T>) => {
      const label = QUEUED_OFFLINE.get(table)
      if (!label) await requireOnline(repo)
      // a queued write is one offline action (a no-op for a write that goes straight to the server)
      return runAsOfflineAction(label ?? 'Catatan', () => repo.insert(table, row))
    },
    onSuccess: () => invalidate(table, ...alsoInvalidate),
  })
}

export function useUpdate<T extends OrgTableName>(table: T, alsoInvalidate: OrgTableName[] = []) {
  const { repo } = useOrg()
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: Update<T> }) => {
      const label = QUEUED_OFFLINE.get(table)
      if (!label) await requireOnline(repo)
      return runAsOfflineAction(label ?? 'Catatan', () => repo.update(table, id, patch))
    },
    onSuccess: () => invalidate(table, ...alsoInvalidate),
  })
}

export function useRemove<T extends OrgTableName>(table: T, alsoInvalidate: OrgTableName[] = []) {
  const { repo } = useOrg()
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: async (id: string) => {
      await requireOnline(repo)
      return repo.remove(table, id)
    },
    // also after a refusal: the row may already be gone on another device
    onSettled: () => invalidate(table, ...alsoInvalidate),
  })
}
