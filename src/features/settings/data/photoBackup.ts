/**
 * Photo backup (SPEC 6.5): every KTP/passport photo, receipt photo and kos logo in one ZIP, plus daftar.csv.
 * Pure logic with the repo and `fetch` injected; the component only shows progress and starts the download.
 */
import { zipSync } from 'fflate'
import { toDateISO } from '../../../lib/format'
import type { OrgRepo, StorageBucket } from '../../../lib/repo/types'

export type PhotoKind = 'ktp' | 'struk' | 'logo'

export interface PhotoItem {
  kind: PhotoKind
  bucket: StorageBucket
  path: string
  /** tenant name, receipt description or kos name */
  label: string
  /** YYYY-MM-DD, or '' */
  date: string
  id: string
  /** where the file goes in the ZIP, unique within the ZIP */
  zipName: string
}

/** The part of a fetch Response the backup uses. */
export interface FetchedFile {
  ok: boolean
  arrayBuffer(): Promise<ArrayBuffer>
  headers?: { get(name: string): string | null }
}
export type FetchFn = (url: string) => Promise<FetchedFile>

export interface PhotoBackupResult {
  /** null when there is no photo at all */
  zip: Uint8Array | null
  total: number
  ok: number
  failed: number
}

export const MAX_PHOTO_PARALLEL = 4
/** Stop past this many bytes of photos: building the ZIP in memory would risk crashing a phone. */
export const MAX_PHOTO_BYTES = 300 * 1024 * 1024
export const PHOTO_CSV_HEADER = ['jenis', 'nama atau keterangan', 'tanggal', 'file', 'status'] as const

export class PhotoBackupTooLargeError extends Error {
  constructor() {
    super('Foto terlalu banyak untuk satu ZIP (lebih dari sekitar 300 MB). Unduh foto dari layar penyewa atau pengeluaran satu per satu.')
    this.name = 'PhotoBackupTooLargeError'
  }
}

const MAX_NAME_CHARS = 60

/** A text made safe for a file name inside a ZIP: no slashes or reserved characters, no emoji, bounded length. */
export function safeFileName(text: string | null | undefined, fallback = 'tanpa-nama'): string {
  const cleaned = (text ?? '')
    .normalize('NFKC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '-')
    .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}]/gu, '')
    .replace(/\u200d|\ufe0e|\ufe0f|[\u{1f3fb}-\u{1f3ff}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
  const cut = Array.from(cleaned).slice(0, MAX_NAME_CHARS).join('').replace(/^[.\s-]+|[.\s-]+$/g, '')
  return cut === '' ? fallback : cut
}

const CONTENT_TYPE_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'application/pdf': 'pdf',
}

/** File extension from the storage path, else from the content type, else 'jpg' (the app compresses to JPEG). */
export function fileExtension(path: string, contentType?: string | null): string {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(path.split('/').pop() ?? '')
  if (m) return m[1].toLowerCase()
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase()
  return CONTENT_TYPE_EXT[type] ?? 'jpg'
}

const id8 = (id: string) => id.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || 'x'
/** A plain date column ('YYYY-MM-DD'), or ''. */
const dateOnly = (v: string | null | undefined) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : '')
/** A timestamp (UTC ISO string) as the device's local date, so 01:00 WIB is not shown as the day before. */
export function localDate(v: string | null | undefined): string {
  if (!v) return ''
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? '' : toDateISO(d)
}

/** Makes names unique (case-insensitive, as on Windows and macOS) by adding -2, -3 … before the extension. */
function uniqueNames(items: PhotoItem[]): void {
  const used = new Set<string>()
  for (const item of items) {
    let name = item.zipName
    let n = 1
    while (used.has(name.toLowerCase())) {
      n += 1
      const dot = item.zipName.lastIndexOf('.')
      name = `${item.zipName.slice(0, dot)}-${n}${item.zipName.slice(dot)}`
    }
    used.add(name.toLowerCase())
    item.zipName = name
  }
}

/** Every tenant with a photo, every expense with a receipt and every property with a logo. */
export async function collectPhotos(repo: Pick<OrgRepo, 'list'>): Promise<PhotoItem[]> {
  const [tenants, expenses, properties] = await Promise.all([
    repo.list('tenants'),
    repo.list('expenses'),
    repo.list('properties'),
  ])
  const items: PhotoItem[] = []
  for (const t of tenants) {
    if (!t.ktp_image_path) continue
    items.push({
      kind: 'ktp',
      bucket: 'ktp',
      path: t.ktp_image_path,
      label: t.full_name,
      date: localDate(t.created_at),
      id: t.id,
      zipName: `ktp/${safeFileName(t.full_name)}-${id8(t.id)}.${fileExtension(t.ktp_image_path)}`,
    })
  }
  for (const e of expenses) {
    if (!e.receipt_path) continue
    items.push({
      kind: 'struk',
      bucket: 'receipts',
      path: e.receipt_path,
      label: e.description,
      date: dateOnly(e.expense_date),
      id: e.id,
      zipName: `struk/${dateOnly(e.expense_date) || 'tanpa-tanggal'}-${safeFileName(e.category, 'lainnya')}-${id8(e.id)}.${fileExtension(e.receipt_path)}`,
    })
  }
  for (const p of properties) {
    if (!p.logo_path) continue
    items.push({
      kind: 'logo',
      bucket: 'logos',
      path: p.logo_path,
      label: p.name,
      date: '',
      id: p.id,
      zipName: `logo/${safeFileName(p.name, 'logo')}.${fileExtension(p.logo_path)}`,
    })
  }
  uniqueNames(items)
  return items
}

/** One CSV cell: quoted when needed, and a leading = + - @ is defused so Excel does not read a name as a formula. */
function csvCell(value: string): string {
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** daftar.csv: one row per photo, failed ones included. UTF-8 with a BOM so Excel shows names correctly. */
export function photoListCsv(items: PhotoItem[], failed: ReadonlySet<PhotoItem>): string {
  const rows = [
    [...PHOTO_CSV_HEADER] as string[],
    ...items.map((i) => [i.kind, i.label, i.date, i.zipName, failed.has(i) ? 'gagal' : 'ok']),
  ]
  return `﻿${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`
}

/** Runs `worker` over `items`, at most `limit` at a time. */
async function pool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const run = async () => {
    while (next < items.length) await worker(items[next++])
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
}

/**
 * Fetch every photo (4 at a time) and build the ZIP. A photo that cannot be fetched is skipped and listed in daftar.csv
 * as "gagal". Throws PhotoBackupTooLargeError past MAX_PHOTO_BYTES. `onProgress(done, total)` after each photo.
 */
export async function buildPhotoBackup(
  repo: Pick<OrgRepo, 'list' | 'getFileUrl'>,
  fetchFn: FetchFn,
  onProgress?: (done: number, total: number) => void,
  maxBytes = MAX_PHOTO_BYTES,
): Promise<PhotoBackupResult> {
  const items = await collectPhotos(repo)
  if (items.length === 0) return { zip: null, total: 0, ok: 0, failed: 0 }

  const files = new Map<PhotoItem, Uint8Array>()
  const failed = new Set<PhotoItem>()
  let bytes = 0
  let done = 0
  let tooLarge = false

  await pool(items, MAX_PHOTO_PARALLEL, async (item) => {
    if (tooLarge) return
    try {
      const url = await repo.getFileUrl(item.bucket, item.path)
      if (!url) throw new Error('no url')
      const res = await fetchFn(url)
      if (!res.ok) throw new Error('bad response')
      const data = new Uint8Array(await res.arrayBuffer())
      bytes += data.byteLength
      if (bytes > maxBytes) {
        tooLarge = true
        return
      }
      if (!/\.[A-Za-z0-9]{1,5}$/.test(item.path.split('/').pop() ?? '')) {
        // the path had no extension: take it from the content type
        item.zipName = item.zipName.replace(/\.[^.]+$/, `.${fileExtension(item.path, res.headers?.get('content-type'))}`)
      }
      files.set(item, data)
    } catch {
      failed.add(item)
    }
    done += 1
    onProgress?.(done, items.length)
  })
  if (tooLarge) throw new PhotoBackupTooLargeError()

  uniqueNames(items) // a name changed by the content type may now collide
  const entries: Record<string, [Uint8Array, { level: 0 }]> = {}
  for (const [item, data] of files) entries[item.zipName] = [data, { level: 0 }] // photos are already compressed: store
  const csv = new TextEncoder().encode(photoListCsv(items, failed))
  entries['daftar.csv'] = [csv, { level: 0 }]
  return { zip: zipSync(entries), total: items.length, ok: files.size, failed: failed.size }
}

/** Toast text for a finished backup. */
export function photoBackupMessage(r: PhotoBackupResult): string {
  if (r.total === 0) return 'Belum ada foto untuk diunduh.'
  return r.failed > 0 ? `${r.ok} foto diunduh, ${r.failed} gagal` : `${r.ok} foto diunduh`
}
