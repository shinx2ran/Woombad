/** Said before signing out while records made offline have not reached the server (SPEC 7.35, phase 2). */
export function unsentSignOutMessage(count: number): string {
  return `Ada ${count} catatan yang belum terkirim. Keluar akan menghapusnya dari perangkat ini.`
}
