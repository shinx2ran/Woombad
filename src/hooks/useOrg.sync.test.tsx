// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ToastProvider } from '../components/ui'
import { LocalRepo, OfflineRepo, setRepoForTests, type Repo } from '../lib/repo'
import { emptyLocalDb } from '../lib/repo/localRepo'
import { MemoryKvStore, setKvStoreForTests } from '../lib/offline/kvStore'

vi.mock('./useAuth', () => ({
  useAuth: () => ({ auth: { signOut: vi.fn() }, session: { user: { id: 'u1', email: 'istri@contoh.id' } }, loading: false }),
}))
const session = { hooks: null as null | { invalidateAll: () => void; notify: (m: string, k: 'success' | 'info', d?: number) => void }, started: vi.fn(), stopped: vi.fn() }
vi.mock('../lib/offline/syncSession', () => ({
  startSyncSession: (_base: unknown, orgId: string, hooks: NonNullable<typeof session.hooks>) => {
    session.started(orgId)
    session.hooks = hooks
    return () => session.stopped()
  },
}))

import { OrgProvider, useOrg } from './useOrg'

const org = { id: 'org-1', name: 'Kos Melati', created_by: 'owner', created_at: '2026-01-01T00:00:00Z' }
const remote = () => ({
  mode: 'supabase' as const,
  ensureMembership: vi.fn(async () => org.id),
  get: vi.fn(async (table: string) => (table === 'organizations' ? org : null)),
  list: vi.fn(async (table: string) => (table === 'organization_members' ? [{ id: 'm1', org_id: org.id, user_id: 'u1', email: null, role: 'owner' }] : [])),
})

function Probe() {
  const { org } = useOrg()
  return <p>Kos: {org.name}</p>
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const view = render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <OrgProvider fallback={<p>Memuat…</p>}>
          <Probe />
        </OrgProvider>
      </ToastProvider>
    </QueryClientProvider>,
  )
  return { client, invalidate, view }
}

beforeEach(() => {
  setKvStoreForTests(new MemoryKvStore())
  session.hooks = null
  session.started.mockClear()
  session.stopped.mockClear()
})
afterEach(() => {
  cleanup()
  setKvStoreForTests(null)
  setRepoForTests(null)
  localStorage.clear()
})

describe('OrgProvider: the sender of the offline queue', () => {
  it('starts for the organisation in Mode Online, stops on unmount', async () => {
    setRepoForTests(new OfflineRepo(remote() as unknown as Repo))
    const { view } = mount()
    await screen.findByText('Kos: Kos Melati')
    expect(session.started).toHaveBeenCalledTimes(1)
    expect(session.started).toHaveBeenCalledWith('org-1')
    expect(session.stopped).not.toHaveBeenCalled()
    view.unmount()
    expect(session.stopped).toHaveBeenCalledTimes(1)
  })

  it('reads every query again after a sync, and tells the user in a toast', async () => {
    setRepoForTests(new OfflineRepo(remote() as unknown as Repo))
    const { invalidate } = mount()
    await screen.findByText('Kos: Kos Melati')
    invalidate.mockClear()
    act(() => session.hooks!.invalidateAll())
    expect(invalidate).toHaveBeenCalledTimes(1)
    // no key: all queries of the app, so each screen shows the server's truth
    expect(invalidate.mock.calls[0]).toEqual([])
    act(() => session.hooks!.notify('Semua catatan offline sudah terkirim.', 'success'))
    expect(await screen.findByText('Semua catatan offline sudah terkirim.')).toBeTruthy()
  })

  it('never starts in Mode Demo (the local repo) nor for a repo without an offline copy', async () => {
    const local = new LocalRepo(emptyLocalDb())
    setRepoForTests(local)
    const { view } = mount()
    await screen.findByText(/Kos:/)
    view.unmount()
    cleanup()
    setRepoForTests(remote() as unknown as Repo)
    mount()
    await screen.findByText('Kos: Kos Melati')
    expect(session.started).not.toHaveBeenCalled()
  })
})
