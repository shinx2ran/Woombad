/** SPEC 7.38: nights between the last billed night and the check-out day, which no bill asks for. */
import { activeInvoicesSorted } from '../../domain/billing'
import { daysBetween } from '../../domain/period'
import { checkoutISO, formatDate } from '../../lib/format'
import type { Invoice } from '../../types/db'

export interface CheckoutUnbilled {
  nights: number
  text: string
}

/** null when every night up to `checkoutDate` (the day the guest leaves) is on a bill, or the stay has no bill at all. */
export function unbilledAtCheckout(leaseId: string, invoices: readonly Invoice[], checkoutDate: string): CheckoutUnbilled | null {
  const rent = activeInvoicesSorted(invoices.filter((i) => i.lease_id === leaseId && i.period_start < checkoutDate))
  const lastNight = rent.reduce<string | null>((last, i) => (last === null || i.period_end > last ? i.period_end : last), null)
  if (lastNight === null) return null
  const billedUntil = checkoutISO(lastNight)
  const nights = daysBetween(billedUntil, checkoutDate)
  if (nights <= 0) return null
  return { nights, text: `Tagihan hanya sampai ${formatDate(billedUntil)}: ${nights} malam sesudahnya belum ditagih. Buat tagihannya dulu, atau beri tahu pemilik.` }
}
