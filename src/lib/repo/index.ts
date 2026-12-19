import { getSupabase, isSupabaseConfigured } from '../supabase'
import { LocalRepo } from './localRepo'
import { OfflineRepo } from './offlineRepo'
import { SupabaseRepo } from './supabaseRepo'
import type { Repo, RepoMode } from './types'

export * from './types'
export { LocalRepo } from './localRepo'
export { SupabaseRepo } from './supabaseRepo'
export { OfflineRepo } from './offlineRepo'
export { applyListOptions } from './listOptions'

let instance: Repo | null = null

export const repoMode: RepoMode = isSupabaseConfigured ? 'supabase' : 'local'

/**
 * Process-wide repository singleton; adapter chosen by presence of Supabase env vars. Online, reads are kept on the
 * device and answered from there when the server cannot be reached (OfflineRepo, SPEC 7.35); Mode Demo is unchanged.
 */
export function getRepo(): Repo {
  if (!instance) {
    instance = isSupabaseConfigured ? new OfflineRepo(new SupabaseRepo(getSupabase())) : new LocalRepo()
  }
  return instance
}

/** Test helper: inject a repo (e.g. a fresh LocalRepo with in-memory data). */
export function setRepoForTests(repo: Repo | null) {
  instance = repo
}
