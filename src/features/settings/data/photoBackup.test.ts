import { afterEach, describe, expect, it, vi } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import {
  MAX_PHOTO_PARALLEL,
  PhotoBackupTooLargeError,
  buildPhotoBackup,
  collectPhotos,
  fileExtension,
  localDate,
  photoBackupMessage,
  safeFileName,
  type FetchFn,
} from './photoBackup'

interface Rows {
  tenants?: Array<{ id: string; full_name: string; ktp_image_path: string | null; created_at?: string }>
  expenses?: Array<{ id: string; category: string; description: string; expense_date: string; receipt_path: string | null }>
  properties?: Array<{ id: string; name: string; logo_path: string | null }>
}

function fakeRepo(rows: Rows, urls: Record<string, string | null> = {}) {
  return {
    list: (async (table: string) => (rows as Record<string, unknown[]>)[table] ?? []) as never,
    getFileUrl: async (bucket: string, path: string | null | undefined) => {
      const key = `${bucket}/${path}`
      return key in urls ? urls[key] : `https://files.test/${key}`
    },
  }
}

const bytesFor = (url: string) => new TextEncoder().encode(`bytes:${url}`)
const okFetch: FetchFn = async (url) => ({ ok: true, arrayBuffer: async () => bytesFor(url).buffer as ArrayBuffer })

const csvRows = (zip: Record<string, Uint8Array>) =>
  strFromU8(zip['daftar.csv']).replace(/^﻿/, '').trim().split('\r\n')

describe('safeFileName', () => {
  it('replaces slashes and reserved characters', () => {
    expect(safeFileName('Budi/Santoso: "A"')).toBe('Budi-Santoso- -A')
  })
  it('drops emoji and collapses spaces', () => {
    expect(safeFileName('  Sari 🌸  Dewi 👩‍👩‍👧 ')).toBe('Sari Dewi')
  })
  it('cuts very long names to 60 characters', () => {
    expect(Array.from(safeFileName('a'.repeat(300))).length).toBe(60)
  })
  it('falls back when nothing is left', () => {
    expect(safeFileName('🌸🌸')).toBe('tanpa-nama')
    expect(safeFileName('..')).toBe('tanpa-nama')
    expect(safeFileName(null, 'logo')).toBe('logo')
  })
})

describe('fileExtension', () => {
  it('uses the path, then the content type, then jpg', () => {
    expect(fileExtension('org/abc.PNG')).toBe('png')
    expect(fileExtension('org/abc', 'image/webp; charset=x')).toBe('webp')
    expect(fileExtension('org/abc')).toBe('jpg')
  })
})

describe('localDate (Jakarta, UTC+7)', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('shows a tenant created at 01:00 WIB on that day, not the UTC day before', async () => {
    vi.stubEnv('TZ', 'Asia/Jakarta')
    expect(localDate('2026-10-31T18:00:00Z')).toBe('2026-11-01')
    expect(localDate('2026-10-01T03:00:00Z')).toBe('2026-10-01')
    expect(localDate('')).toBe('')
    expect(localDate('not a date')).toBe('')
    const items = await collectPhotos(
      fakeRepo({ tenants: [{ id: 'aaaaaaaa-1', full_name: 'Budi', ktp_image_path: 'o/t.jpg', created_at: '2026-10-31T18:00:00Z' }] }),
    )
    expect(items[0].date).toBe('2026-11-01')
  })
})

describe('collectPhotos', () => {
  it('lists only rows with a file and names them', async () => {
    const items = await collectPhotos(
      fakeRepo({
        tenants: [
          { id: 'aaaaaaaa-1111', full_name: 'Budi', ktp_image_path: 'org/t1.jpg', created_at: '2026-10-01T03:00:00Z' },
          { id: 'bbbbbbbb-2222', full_name: 'Tanpa Foto', ktp_image_path: null },
        ],
        expenses: [
          { id: 'cccccccc-3333', category: 'Listrik/air/internet', description: 'Token', expense_date: '2026-11-03', receipt_path: 'org/r.png' },
          { id: 'dddddddd-4444', category: 'Lainnya', description: 'x', expense_date: '2026-11-04', receipt_path: null },
        ],
        properties: [{ id: 'p1', name: 'EG Kost 1', logo_path: 'org/logo.webp' }],
      }),
    )
    expect(items.map((i) => i.zipName)).toEqual([
      'ktp/Budi-aaaaaaaa.jpg',
      'struk/2026-11-03-Listrik-air-internet-cccccccc.png',
      'logo/EG Kost 1.webp',
    ])
    expect(items.map((i) => i.bucket)).toEqual(['ktp', 'receipts', 'logos'])
  })

  it('keeps two tenants with the same name apart (id) and two kos with the same name apart (-2)', async () => {
    const items = await collectPhotos(
      fakeRepo({
        tenants: [
          { id: 'aaaaaaaa-1', full_name: 'Budi', ktp_image_path: 'a.jpg' },
          { id: 'bbbbbbbb-2', full_name: 'Budi', ktp_image_path: 'b.jpg' },
        ],
        properties: [
          { id: 'p1', name: 'Kos', logo_path: 'l1.png' },
          { id: 'p2', name: 'KOS', logo_path: 'l2.png' },
        ],
      }),
    )
    expect(items.map((i) => i.zipName)).toEqual(['ktp/Budi-aaaaaaaa.jpg', 'ktp/Budi-bbbbbbbb.jpg', 'logo/Kos.png', 'logo/KOS-2.png'])
  })
})

describe('buildPhotoBackup', () => {
  const rows: Rows = {
    tenants: [{ id: 'aaaaaaaa-1', full_name: 'Budi, "Si" Santoso', ktp_image_path: 'org/t1.jpg', created_at: '2026-10-01T03:00:00Z' }],
    expenses: [{ id: 'cccccccc-3', category: 'Perbaikan', description: '=cmd', expense_date: '2026-11-03', receipt_path: 'org/r.jpg' }],
    properties: [{ id: 'p1', name: 'EG Kost', logo_path: 'org/logo.png' }],
  }

  it('zips every photo byte for byte, stored, with daftar.csv', async () => {
    const result = await buildPhotoBackup(fakeRepo(rows), okFetch)
    expect(result).toMatchObject({ total: 3, ok: 3, failed: 0 })
    const zip = unzipSync(result.zip!)
    expect(Object.keys(zip).sort()).toEqual(['daftar.csv', 'ktp/Budi, -Si- Santoso-aaaaaaaa.jpg', 'logo/EG Kost.png', 'struk/2026-11-03-Perbaikan-cccccccc.jpg'])
    expect(strFromU8(zip['logo/EG Kost.png'])).toBe('bytes:https://files.test/logos/org/logo.png')
    expect(strFromU8(zip['ktp/Budi, -Si- Santoso-aaaaaaaa.jpg'])).toBe('bytes:https://files.test/ktp/org/t1.jpg')
    expect(csvRows(zip)).toEqual([
      'jenis,nama atau keterangan,tanggal,file,status',
      'ktp,"Budi, ""Si"" Santoso",2026-10-01,"ktp/Budi, -Si- Santoso-aaaaaaaa.jpg",ok',
      "struk,'=cmd,2026-11-03,struk/2026-11-03-Perbaikan-cccccccc.jpg,ok",
      'logo,EG Kost,,logo/EG Kost.png,ok',
    ])
    expect(photoBackupMessage(result)).toBe('3 foto diunduh')
  })

  it('skips a failed file, lists it as gagal and still makes the ZIP', async () => {
    const badFetch: FetchFn = async (url) =>
      url.includes('/receipts/') ? { ok: false, arrayBuffer: async () => new ArrayBuffer(0) } : okFetch(url)
    const result = await buildPhotoBackup(fakeRepo(rows, { 'logos/org/logo.png': null }), badFetch)
    expect(result).toMatchObject({ total: 3, ok: 1, failed: 2 })
    const zip = unzipSync(result.zip!)
    expect(Object.keys(zip).sort()).toEqual(['daftar.csv', 'ktp/Budi, -Si- Santoso-aaaaaaaa.jpg'])
    const lines = csvRows(zip)
    expect(lines[2].endsWith(',gagal')).toBe(true)
    expect(lines[3].endsWith(',gagal')).toBe(true)
    expect(photoBackupMessage(result)).toBe('1 foto diunduh, 2 gagal')
  })

  it('counts a fetch that throws as failed', async () => {
    const result = await buildPhotoBackup(fakeRepo(rows), async () => {
      throw new Error('offline')
    })
    expect(result).toMatchObject({ total: 3, ok: 0, failed: 3 })
    expect(unzipSync(result.zip!)['daftar.csv']).toBeTruthy()
  })

  it('returns no ZIP when there is no photo at all', async () => {
    const result = await buildPhotoBackup(fakeRepo({ tenants: [{ id: 'a', full_name: 'X', ktp_image_path: null }] }), okFetch)
    expect(result).toEqual({ zip: null, total: 0, ok: 0, failed: 0 })
    expect(photoBackupMessage(result)).toBe('Belum ada foto untuk diunduh.')
  })

  it('fetches at most 4 at a time and reports progress', async () => {
    const many: Rows = {
      tenants: Array.from({ length: 11 }, (_, i) => ({ id: `id${i}xxxxxxx`, full_name: `T${i}`, ktp_image_path: `p${i}.jpg` })),
    }
    let running = 0
    let peak = 0
    const slow: FetchFn = async (url) => {
      running += 1
      peak = Math.max(peak, running)
      await new Promise((r) => setTimeout(r, 5))
      running -= 1
      return okFetch(url)
    }
    const progress: string[] = []
    const result = await buildPhotoBackup(fakeRepo(many), slow, (d, t) => progress.push(`${d}/${t}`))
    expect(result.ok).toBe(11)
    expect(peak).toBe(MAX_PHOTO_PARALLEL)
    expect(progress[0]).toBe('1/11')
    expect(progress.at(-1)).toBe('11/11')
  })

  it('stops with a clear error past the size limit', async () => {
    await expect(buildPhotoBackup(fakeRepo(rows), okFetch, undefined, 40)).rejects.toBeInstanceOf(PhotoBackupTooLargeError)
  })

  it('takes the extension from the content type when the path has none', async () => {
    const f: FetchFn = async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer as ArrayBuffer, headers: { get: () => 'image/png' } })
    const result = await buildPhotoBackup(fakeRepo({ tenants: [{ id: 'abcdefghij', full_name: 'Ani', ktp_image_path: 'org/noext' }] }), f)
    expect(Object.keys(unzipSync(result.zip!)).sort()).toEqual(['daftar.csv', 'ktp/Ani-abcdefgh.png'])
  })
})
