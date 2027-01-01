import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isNewOnlyFile } from '../../lib/repo/proofFiles'
import { SupabaseRepo } from '../../lib/repo/supabaseRepo'
import { ktpPhotoName } from './ktpPhoto'

// a "Hanya input" member may add files but not replace them (storage_input_only_update), and an upsert needs UPDATE
const TENANT = '11111111-2222-3333-4444-555555555555'

/** records the options each upload is sent with */
function uploads() {
  const sent: { bucket: string; path: string; upsert: boolean }[] = []
  const sb = {
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, _file: Blob, options: { upsert: boolean }) => (sent.push({ bucket, path, upsert: options.upsert }), { error: null }),
      }),
    },
  }
  return { repo: new SupabaseRepo(sb as unknown as SupabaseClient), sent }
}

describe('ktpPhotoName', () => {
  it('a "Hanya input" member gets a new name for every photo', () => {
    const first = ktpPhotoName(TENANT, true)
    expect(first).toMatch(new RegExp(`^baru-${TENANT}-[0-9a-f]{8}\\.jpg$`))
    expect(ktpPhotoName(TENANT, true)).not.toBe(first)
  })

  it('everyone else keeps one file per tenant', () => {
    expect(ktpPhotoName(TENANT, false)).toBe(`${TENANT}.jpg`)
  })
})

describe('upload of a document photo', () => {
  it('a new-only photo is sent without upsert, so INSERT rights are enough', async () => {
    const { repo, sent } = uploads()
    const path = `org-1/${ktpPhotoName(TENANT, true)}`
    await repo.uploadFile('ktp', path, new Blob(['x']), 'image/jpeg')
    await repo.uploadFile('ktp', `org-1/${ktpPhotoName(TENANT, false)}`, new Blob(['x']), 'image/jpeg')
    expect(sent.map((s) => s.upsert)).toEqual([false, true])
    expect(sent[0].path).toBe(path)
  })

  it('the prefix counts for the ktp bucket and the file name only', () => {
    expect(isNewOnlyFile('ktp', 'org-1/baru-x.jpg')).toBe(true)
    expect(isNewOnlyFile('receipts', 'org-1/baru-x.jpg')).toBe(false)
    expect(isNewOnlyFile('ktp', 'baru-org/x.jpg')).toBe(false)
    expect(isNewOnlyFile('receipts', 'org-1/bukti/x.jpg')).toBe(true)
  })
})
