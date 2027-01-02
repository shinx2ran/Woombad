/**
 * The sentences a "Hanya input" member reads before a save that touches money, and the short ones after it (SPEC 7.38).
 * Pure: no I/O. Dates in `startDate` / `checkoutDate` are as shown to people (the check-out day, SPEC 7.3).
 */
import { formatDate, formatRupiah } from '../lib/format'
import type { PaymentMethod } from '../types/db'
import { terbilangRupiah } from './terbilang'

export const METHOD_WORDS: Record<PaymentMethod, string> = { cash: 'tunai', transfer: 'transfer', qris: 'QRIS', deposit: 'potong jaminan', other: 'cara lain' }

/**
 * The same text for a "Hanya input" member: the detailed lease page ("halaman sewa") is closed to them, so it names the
 * button that is there instead.
 */
export const forSimple = (text: string, instead = 'lewat tombol “Pembayaran & biaya” di layar awal'): string => text.replaceAll('di halaman sewa', instead)

/** 'Sabtu 10 Jan 2026'. With the year: a date picked a year off must not read like the right one. */
export const dayWords = (date: string): string => formatDate(date, 'EEEE d MMM yyyy')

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
  // paid in full it is the total just read; any other amount is read in words too, and the rest is named
  const inPart = v.paid < v.total ? `${moneyWords(v.paid)}, belum dibayar ${formatRupiah(v.total - v.paid)}` : formatRupiah(v.paid)
  const paid = v.paid > 0 ? `diterima ${METHOD_WORDS[v.method]} ${inPart}` : 'uang sewa belum dibayar'
  const deposit = v.deposit ? `deposit ${moneyWords(v.deposit.amount)}${v.deposit.paidNow ? ` (diterima ${METHOD_WORDS[v.method]})` : ' (belum diterima)'}` : 'deposit Rp 0'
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
  /** nights after the last bill that nobody was asked for */
  unbilledNights?: number
  /** what an earlier try of this check-out already recorded */
  savedBefore?: string[]
}): string {
  const before = v.savedBefore?.length ? ` Sudah tersimpan sebelumnya: ${v.savedBefore.join(', ')}.` : ''
  const deposit =
    v.held > 0
      ? `Uang jaminan ${formatRupiah(v.held)}: dikembalikan ${moneyWords(v.refund)}` +
        (v.rent > 0 ? `, dipotong tagihan ${formatRupiah(v.rent)}` : '') +
        (v.damage > 0 ? `, dipotong kerusakan ${formatRupiah(v.damage)}` : '') +
        '.'
      : `Tidak ada uang jaminan${before ? ' lain' : ''} yang dipegang.`
  const owed = v.owed > 0 ? ` Tagihan yang belum dibayar ${moneyWords(v.owed)}.` : ''
  const unbilled = v.unbilledNights ? ` ${v.unbilledNights} malam belum ditagih.` : ''
  return `Check-out ${who(v.room, v.tenant)}, keluar ${dayWords(v.checkoutDate)}.${before} ${deposit}${owed}${unbilled}`
}

/** Pindah kamar: the agreed price stays, and is said so */
export function moveRoomSentence(v: { from: string; to: string; tenant: string | null | undefined; date: string; price: number; unit: string }): string {
  const tenant = v.tenant?.trim() ? `, atas nama ${v.tenant.trim()}` : ''
  return `Pindah dari kamar ${v.from} ke kamar ${v.to}${tenant}, tanggal ${dayWords(v.date)}. Harga sewa tetap ${moneyWords(v.price)} / ${v.unit}.`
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

/** `stay`: money returned to a tenant names the room and the person it goes back to */
export function expenseSentence(v: { amount: number; description: string; category: string; stay?: { room: string; tenant: string | null | undefined }; property: string; date: string }): string {
  return `Pengeluaran ${moneyWords(v.amount)} untuk "${v.description.trim()}" (${v.category})${v.stay ? `, dikembalikan ke ${who(v.stay.room, v.stay.tenant)}` : ''}, ${v.property}, tanggal ${dayWords(v.date)}.`
}

/** 'Ubah pembayaran' / 'Ubah tagihan' (SPEC 7.5): what is saved now, and what stood there before */
export function editSentence(v: {
  /** 'Ubah pembayaran', 'Ubah tagihan INV-…' */
  action: string
  room: string | null | undefined
  tenant: string | null | undefined
  amount: number
  previous: number
  /** a payment: how and when; left out for a bill */
  method?: { from: PaymentMethod; to: PaymentMethod }
  date?: { from: string; to: string }
  extra?: string
}): string {
  const about = v.room ? ` ${who(v.room, v.tenant)}` : ''
  const now = [moneyWords(v.amount), ...(v.method ? [METHOD_WORDS[v.method.to]] : []), ...(v.date ? [`tanggal ${dayWords(v.date.to)}`] : [])]
  const before = [
    ...(v.amount !== v.previous ? [formatRupiah(v.previous)] : []),
    ...(v.method && v.method.from !== v.method.to ? [METHOD_WORDS[v.method.from]] : []),
    ...(v.date && v.date.from !== v.date.to ? [`tanggal ${dayWords(v.date.from)}`] : []),
  ]
  return `${v.action}${about}: ${now.join(', ')}.${before.length > 0 ? ` Sebelumnya ${before.join(', ')}.` : ''}${v.extra ? ` ${v.extra}` : ''}`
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
