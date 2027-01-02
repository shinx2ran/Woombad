import type { OrgTableName } from '../types/db'

/** Tables whose rows belong to one kos; for a limited member a row without a kos (shared, "Kos mana saja") is hidden too. */
const ONE_KOS_TABLES: ReadonlySet<OrgTableName> = new Set<OrgTableName>(['rooms', 'leases', 'invoices', 'payments', 'expenses', 'waitlist', 'history_income'])

/**
 * Whether a member may change a tenant's record (SPEC 7.41): tenants are shared by all kos, but a limited member writes only
 * those of her kos and those without a kos (the database refuses the rest), so the app does not try.
 */
export function mayChangeTenant(tenant: { property_id: string | null }, memberPropertyId: string | null | undefined): boolean {
  return !memberPropertyId || !tenant.property_id || tenant.property_id === memberPropertyId
}

/** Said on a check-in form when what was typed or scanned will not reach such a record (nothing is written to it). */
export const TENANT_OF_OTHER_KOS_MESSAGE = 'Data penyewa lama ini hanya bisa diubah pemilik atau admin. NIK, data KTP, dan foto KTP dari isian ini tidak disimpan; sewanya tetap tercatat atas namanya.'

/**
 * What a staff member tied to one kos (SPEC 7.41) gets of a table: the rows of her kos. Add-ons of the whole
 * organisation (property_id null) stay, they are offered in every kos. Tenants are shared by all kos, and the other
 * tables have no kos of their own, so they pass as they are. Without a limit (null) nothing is filtered.
 */
export function ownKosRows<R>(table: OrgTableName, rows: R[], propertyId: string | null): R[] {
  if (!propertyId) return rows
  const kosOf = (row: R) => (row as { property_id?: string | null }).property_id ?? null
  if (ONE_KOS_TABLES.has(table)) return rows.filter((row) => kosOf(row) === propertyId)
  if (table === 'addon_catalog') return rows.filter((row) => kosOf(row) === null || kosOf(row) === propertyId)
  return rows
}
