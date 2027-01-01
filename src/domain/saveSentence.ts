/**
 * The sentences a "Hanya input" member reads before a save that touches money, and the short ones after it (SPEC 7.38).
 * Pure: no I/O. Dates in `startDate` / `checkoutDate` are as shown to people (the check-out day, SPEC 7.3).
 */
import { formatDate, formatRupiah } from '../lib/format'
import type { PaymentMethod } from '../types/db'
import { terbilangRupiah } from './terbilang'

const METHOD_WORDS: Record<PaymentMethod, string> = { cash: 'tunai', transfer: 'transfer', qris: 'QRIS', deposit: 'potong jaminan', other: 'cara lain' }

/** 'Sabtu 10 Jan' */
export const dayWords = (date: string): string => formatDate(date, 'EEEE d MMM')

/** 'Rp 750.000 (tujuh ratus lima puluh ribu rupiah)' */
export const moneyWords = (amount: number): string => `${formatRupiah(amount)} (${terbilangRupiah(amount)})`

const who = (room: string, tenant: string | null | undefined) => `kamar ${room}${tenant?.trim() ? `, atas nama ${tenant.trim()}` : ''}`

export function checkInSentence(v: {
  room: string
  tenant: string
  /** '3 malam' */
  duration: string
  startDate: string
  checkoutDate: string
  total: number
  paid: number
  method: PaymentMethod
  deposit: { amount: number; paidNow: boolean } | null
}): string {
  const paid = v.paid > 0 ? `diterima ${METHOD_WORDS[v.method]} ${formatRupiah(v.paid)}` : 'uang sewa belum dibayar'
  const deposit = v.deposit ? `deposit ${formatRupiah(v.deposit.amount)}${v.deposit.paidNow ? ` (diterima ${METHOD_WORDS[v.method]})` : ' (belum diterima)'}` : 'deposit Rp 0'
  const room = who(v.room, v.tenant)
  return `${room[0].toUpperCase()}${room.slice(1)}, ${v.duration}, ${dayWords(v.startDate)} sampai ${dayWords(v.checkoutDate)}. Total ${moneyWords(v.total)}, ${paid}, ${deposit}.`
}

export function checkoutSentence(v: {
  room: string
  tenant: string | null | undefined
  checkoutDate: string
  /** uang jaminan held, and what happens to it */
  held: number
  refund: number
  rent: number
  damage: number
  /** rent and charges still owed before the check-out */
  owed: number
}): string {
  const deposit =
    v.held > 0
      ? `Uang jaminan ${formatRupiah(v.held)}: dikembalikan ${moneyWords(v.refund)}` +
        (v.rent > 0 ? `, dipotong tagihan ${formatRupiah(v.rent)}` : '') +
        (v.damage > 0 ? `, dipotong kerusakan ${formatRupiah(v.damage)}` : '') +
        '.'
      : 'Tidak ada uang jaminan yang dipegang.'
  const owed = v.owed > 0 ? ` Tagihan yang belum dibayar ${moneyWords(v.owed)}.` : ''
  return `Check-out ${who(v.room, v.tenant)}, keluar ${dayWords(v.checkoutDate)}. ${deposit}${owed}`
}

export function correctionSentence(v: {
  room: string
  tenant: string | null | undefined
  /** what changes, as the correction lists it; `amount` set for money, said in words too */
  changes: { label: string; from: string; to: string; amount?: number }[]
  /** 'Kurang bayar Rp X: …' */
  money: string | null
}): string {
  const changes = v.changes.map((c) => `${c.label.toLowerCase()} dari ${c.from} menjadi ${c.to}${c.amount ? ` (${terbilangRupiah(c.amount)})` : ''}`).join('; ')
  return `Koreksi ${who(v.room, v.tenant)}: ${changes}.${v.money ? ` ${v.money}.` : ''}`
}

export function expenseSentence(v: { amount: number; description: string; category: string; property: string; date: string }): string {
  return `Pengeluaran ${moneyWords(v.amount)} untuk "${v.description.trim()}" (${v.category}), ${v.property}, tanggal ${dayWords(v.date)}.`
}

/** a payment, a deposit or a charge: money about one stay */
export function moneySentence(v: {
  /** 'Terima pembayaran', 'Terima uang jaminan', 'Biaya tambahan' */
  action: string
  room: string | null | undefined
  tenant: string | null | undefined
  amount: number
  /** null = not paid yet */
  method: PaymentMethod | null
  date: string
  /** anything to add, e.g. 'Sisa tagihan sesudahnya Rp 0.' */
  extra?: string
}): string {
  const about = v.room ? ` ${who(v.room, v.tenant)}` : ''
  const how = v.method ? `, ${METHOD_WORDS[v.method]}` : ', belum dibayar'
  return `${v.action}${about}: ${moneyWords(v.amount)}${how}, tanggal ${dayWords(v.date)}.${v.extra ? ` ${v.extra}` : ''}`
}
