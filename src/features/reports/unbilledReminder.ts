import { honorific } from '../../domain/messages'
import type { UnbilledLate } from '../../domain/billing'
import { formatDate, formatRupiah } from '../../lib/format'
import { PERIOD_UNIT_LABEL, type PeriodType } from '../../types/db'

/**
 * WhatsApp reminder for rent that is late but not invoiced yet (SPEC 7.33.7). `reminderText` / `leaseReminderText` cannot be
 * reused: they state a firm invoice amount and an invoice period, while this row is an estimate (rent only, the periods
 * counted up to today). So the text says "perkiraan", names no end date (a Rencana keluar cannot make it run past the
 * check-out) and says add-ons are not included. Null without a phone number.
 */
export function unbilledReminderText(
  item: Pick<UnbilledLate, 'dueDate' | 'periods' | 'amount'> & { lease: { period_type: PeriodType } },
  who: { tenantName: string; phone: string | null | undefined; roomName: string; propertyName: string; paymentInfo: string | null | undefined },
): string | null {
  if (!who.phone) return null
  const lines = [
    `Halo ${honorific(who.tenantName)}, ini pengingat dari ${who.propertyName}.`,
    `Sewa kamar ${who.roomName} sejak ${formatDate(item.dueDate)} belum dibayar (${item.periods} ${PERIOD_UNIT_LABEL[item.lease.period_type]}), perkiraan ± *${formatRupiah(item.amount)}*, belum termasuk tambahan seperti listrik bila ada.`,
  ]
  if (who.paymentInfo?.trim()) lines.push(`Pembayaran dapat dilakukan ke: ${who.paymentInfo.trim()}`)
  lines.push('Mohon konfirmasi setelah transfer ya. Terima kasih 🙏')
  return lines.join('\n')
}
