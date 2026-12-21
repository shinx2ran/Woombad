/**
 * The server's own row of a table, without the queued records of the device on top (the confirmation of "Tetap kirim
 * perubahan saya" shows what the server holds now). Works on the org repo or the raw repo; only an OfflineRepo can answer.
 */
import type { TableName } from '../../types/db'

interface HasServerRow {
  serverRow(table: TableName, id: string): Promise<Record<string, unknown> | null>
}

const hasServerRow = (value: unknown): value is HasServerRow => typeof (value as Partial<HasServerRow> | null)?.serverRow === 'function'

/** The row; null = the server has no such row; undefined = it cannot be read now (offline, refused, no OfflineRepo). */
export async function readServerRow(repo: object | null | undefined, table: TableName, id: string): Promise<Record<string, unknown> | null | undefined> {
  if (!repo) return undefined
  const base = 'raw' in repo ? (repo as { raw: unknown }).raw : repo
  if (!hasServerRow(base)) return undefined
  try {
    return await base.serverRow(table, id)
  } catch {
    return undefined
  }
}
