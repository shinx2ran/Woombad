/**
 * Pesan bibi -> isian form: what the housekeeper reports in WhatsApp (loose Indonesian / Pontianak Malay) turned into
 * entries a person checks before anything is saved. The contract is shared by the parse-intake Edge Function's reply
 * (checked here by normalizeIntakeResult) and by the on-device heuristic reader (parseIntakeByRules: Mode Demo, or the
 * server cannot be reached). Pure functions, no I/O.
 */

import { doubtIn, findPayAlone, findPaymentDoubts, hideOffTopic, showHidden, type DoubtHit } from './paymentDoubts'

export type IntakeMethod = 'cash' | 'transfer'
export interface IntakeExtra {
  name: string
  amount: number
}
export interface IntakeCheckIn {
  kind: 'checkin'
  room: string | null
  tenant_name: string | null
  start_date: string | null
  period_type: 'daily' | 'weekly' | 'monthly' | null
  quantity: number | null
  rent_total: number | null
  /** what was received of the rent: null = as the rent (paid), 0 = nothing (or how much is not clear), else that part. Never null in a new reading without a rent. */
  paid_amount: number | null
  deposit: number | null
  /** set when the deposit is agreed but not (clearly) received */
  deposit_unpaid?: true
  method: IntakeMethod | null
  extras: IntakeExtra[]
  /** doubts about the money, shown on the card and in the form */
  warnings?: string[]
}
export interface IntakeCheckOut {
  kind: 'checkout'
  room: string | null
  tenant_name: string | null
  date: string | null
  deposit_returned: boolean | null
}
export interface IntakeExpense {
  kind: 'expense'
  date: string | null
  amount: number | null
  description: string | null
  method: IntakeMethod | null
}
export type IntakeEntry = IntakeCheckIn | IntakeCheckOut | IntakeExpense
export interface IntakeResult {
  entries: IntakeEntry[]
  unclear: string[]
  notes: string
  /** the chat answer: what was read, then one question about what is missing (composeReply when there is no other) */
  reply: string
  engine: 'ai' | 'rules'
}
export interface IntakeHistoryItem {
  role: 'user' | 'assistant'
  content: string
}

export const MAX_INTAKE_ENTRIES = 5
/** the same limit as the Edge Function's */
export const MAX_INTAKE_TEXT_CHARS = 4_000
/** the same limits as the Edge Function's for the earlier messages of the chat */
export const MAX_INTAKE_HISTORY = 12
export const MAX_INTAKE_HISTORY_CHARS = 2_000
export const MAX_REPLY_CHARS = 600

const MAX_QUANTITY = 366
const MAX_EXTRAS = 10
const MAX_NAME_CHARS = 80
const MAX_DESCRIPTION_CHARS = 200
const MAX_UNCLEAR = 20
const MAX_NOTES_CHARS = 500

const NOT_RECOGNISED = 'Pesan tidak dikenali sebagai check-in, check-out, atau pengeluaran. Isi lewat formulir biasa.'
/** the same sentence as the Edge Function's prompt */
export const OFF_TOPIC_REPLY = 'Saya hanya membantu mencatat check-in, check-out, dan pengeluaran kos.'

// ---------- rooms ----------

/** 'kmr 15 a', 'A15', 'a-015' -> 'a|15'; '101', 'Kamar 101' -> '|101'; other names: compacted lower case. */
function roomKey(written: string): string {
  const s = written
    .trim()
    .toLowerCase()
    .replace(/^(?:(?:kamar|kmr|kamr|kmar|km|room|nomor|no)(?![a-z])[\s.:#-]*)+/, '')
    .replace(/[\s._-]/g, '')
  const letterFirst = /^([a-z]+)(\d+)$/.exec(s)
  if (letterFirst) return `${letterFirst[1]}|${Number(letterFirst[2])}`
  const numberFirst = /^(\d+)([a-z]+)$/.exec(s)
  if (numberFirst) return `${numberFirst[2]}|${Number(numberFirst[1])}`
  if (/^\d+$/.test(s)) return `|${Number(s)}`
  return s
}

/**
 * The room name from the list that the written form means, else null. An exact match (ignoring case) wins; otherwise
 * letter and number may stand in either order with or without leading zeros. Two different names that both fit give
 * null; the same name listed twice (two kos with a room "A1") is that name, and the form asks which kos.
 */
export function matchRoomName(written: string, roomNames: string[]): string | null {
  const w = written.trim().toLowerCase()
  if (!w) return null
  const only = (names: string[]) => {
    const distinct = [...new Set(names)]
    return distinct.length === 1 ? distinct[0] : null
  }
  const exact = roomNames.filter((n) => n.trim().toLowerCase() === w)
  if (exact.length > 0) return only(exact)
  const key = roomKey(w)
  if (!key) return null
  return only(roomNames.filter((n) => roomKey(n) === key))
}

// ---------- dates ----------

const DAY_MS = 86_400_000
const pad = (n: number) => String(n).padStart(2, '0')

/** the instant of a real calendar day (UTC, so no daylight or time zone shifts), else null */
function utcDay(y: number, m: number, d: number): number | null {
  const t = Date.UTC(y, m - 1, d)
  const date = new Date(t)
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? t : null
}

const isoOf = (t: number) => {
  const d = new Date(t)
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}

function parseIso(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return m ? utcDay(Number(m[1]), Number(m[2]), Number(m[3])) : null
}

interface DayRef {
  day: number
  month: number | null
  year: number | null
}

/** every day the reference can mean around `anchor`: the written parts fixed, the missing ones tried */
function candidates(ref: DayRef, anchor: number): number[] {
  const a = new Date(anchor)
  const ay = a.getUTCFullYear()
  const am = a.getUTCMonth() + 1
  const out: (number | null)[] = []
  if (ref.year !== null && ref.month !== null) out.push(utcDay(ref.year, ref.month, ref.day))
  else if (ref.month !== null) for (const y of [ay - 1, ay, ay + 1]) out.push(utcDay(y, ref.month, ref.day))
  else {
    for (const offset of [-2, -1, 0, 1, 2]) {
      const first = new Date(Date.UTC(ay, am - 1 + offset, 1))
      out.push(utcDay(first.getUTCFullYear(), first.getUTCMonth() + 1, ref.day))
    }
  }
  return out.filter((t): t is number => t !== null)
}

/**
 * The day meant: nearest to today, where a day ahead counts double because messages mostly report what has happened.
 * So "31" read on 1 Jan is 31 Dec, and "1" read on 31 Dec is 1 Jan.
 */
function nearest(ref: DayRef, today: number): number | null {
  const score = (t: number) => (t <= today ? today - t : (t - today) * 2)
  const all = candidates(ref, today)
  return all.length ? all.reduce((best, t) => (score(t) < score(best) ? t : best)) : null
}

const after = (ref: DayRef, start: number) => candidates(ref, start).filter((t) => t > start).sort((a, b) => a - b)[0] ?? null
const before = (ref: DayRef, end: number) => candidates(ref, end).filter((t) => t < end).sort((a, b) => b - a)[0] ?? null

const MONTHS: ReadonlyArray<readonly [string, number]> = [
  ['jan', 1],
  ['feb', 2],
  ['mar', 3],
  ['apr', 4],
  ['mei', 5],
  ['may', 5],
  ['jun', 6],
  ['jul', 7],
  ['agu', 8],
  ['agt', 8],
  ['ags', 8],
  ['aug', 8],
  ['sep', 9],
  ['okt', 10],
  ['oct', 10],
  ['nov', 11],
  ['nop', 11],
  ['des', 12],
  ['dec', 12],
]
const MONTH = '(?:januari|january|jan|februari|february|feb|maret|march|mar|april|apr|mei|may|juni|june|jun|juli|july|jul|agustus|august|agu|agt|ags|aug|september|sept|sep|oktober|october|okt|oct|november|nopember|nov|nop|desember|december|des|dec)(?![a-z])'
const monthNumber = (word: string | undefined) => (word ? (MONTHS.find(([p]) => word.startsWith(p))?.[1] ?? null) : null)

/** words after a number that make it a length, a sum or a head count rather than a day */
const NOT_A_DAY = '(?!\\s*(?:rb|ribu|k|jt|juta|hari|hr|malam|mlm|minggu|mgg|bulan|bln|org|orang)(?![a-z]))'
/** day, then optionally a month name ('28 des 2026') or '/12' ('28/12/2026') */
const DAY_REF = `(\\d{1,2})(?:\\s*(${MONTH})(?:\\s+(20\\d\\d))?|\\/(\\d{1,2})(?:\\/(\\d{4}|\\d{2}))?)?`
const RANGE_RE = new RegExp(
  `(?<![a-z0-9.,/])${DAY_REF}\\s*(-|–|—|s\\/d|s\\.d\\.?|sampai|sampe|smp|sd|hingga|ke)\\s*(?:(?:tanggal|tgl)\\.?\\s*)?${DAY_REF}(?![a-z0-9/]|[.,]\\d)${NOT_A_DAY}`,
)
const SINGLE_RE = new RegExp(`\\b(?:tanggal|tgl|dari|dr|mulai|sejak)\\.?\\s*${DAY_REF}(?![a-z0-9/]|[.,]\\d)${NOT_A_DAY}`)
const NAMED_RE = new RegExp(`(?<![a-z0-9.,/])(\\d{1,2})\\s*(${MONTH})(?:\\s+(20\\d\\d))?`)
const FULL_RE = /(?<![a-z0-9.,/-])(\d{1,2})[-/](\d{1,2})[-/](20\d\d)(?![a-z0-9])/

const fullYear = (y: string | undefined) => (y === undefined ? null : y.length === 2 ? 2000 + Number(y) : Number(y))

function dayRef(day: string, monthWord?: string, wordYear?: string, slashMonth?: string, slashYear?: string): DayRef | null {
  const d = Number(day)
  const month = monthWord ? monthNumber(monthWord) : slashMonth ? Number(slashMonth) : null
  if (d < 1 || d > 31 || (month !== null && (month < 1 || month > 12))) return null
  return { day: d, month, year: fullYear(wordYear ?? slashYear) }
}

interface DateRead {
  start: number | null
  /** the last day written (check-out day of a stay), null when only one day is written */
  end: number | null
}

function readDates(t: string, today: number): DateRead {
  // 'tadi malam' may be yesterday, so it is left open
  const relative = /\b(?:hari|hr) ini\b|\bbarusan\b|\bbaru saja\b|\btadi\b(?!\s*(?:malam|mlm))/.test(t)
    ? today
    : /\b(?:kemarin|kemaren|kmrn|kmarin|kemrn)\b/.test(t)
      ? today - DAY_MS
      : /\b(?:besok|bsk|besuk)\b/.test(t)
        ? today + DAY_MS
        : null

  const full = FULL_RE.exec(t)
  if (full && !RANGE_RE.test(t.replace(full[0], ' '))) {
    return { start: utcDay(Number(full[3]), Number(full[2]), Number(full[1])), end: null }
  }

  const range = RANGE_RE.exec(t)
  if (range) {
    const [, d1, mw1, wy1, sm1, sy1, separator, d2, mw2, wy2, sm2, sy2] = range
    const a = dayRef(d1, mw1, wy1, sm1, sy1)
    const b = dayRef(d2, mw2, wy2, sm2, sy2)
    if (a && b) {
      // '17-12' with a hyphen and no month is more likely 17 December than 17th to 12th; '31-1' and '28-4' cross a month
      const dayMonth = /^[-–—]$/.test(separator) && a.month === null && b.month === null && b.day < a.day && !(a.day >= 25 && b.day <= 7) && b.day <= 12
      if (dayMonth) return { start: nearest({ day: a.day, month: b.day, year: null }, today), end: null }
      if (a.month === null && b.month !== null) {
        const end = nearest(b, today)
        return { start: end === null ? null : before(a, end), end }
      }
      const start = nearest(a, today)
      return { start, end: start === null ? null : after(b, start) }
    }
  }

  const single = SINGLE_RE.exec(t)
  const named = single ? null : NAMED_RE.exec(t)
  const ref = single ? dayRef(single[1], single[2], single[3], single[4], single[5]) : named ? dayRef(named[1], named[2], named[3]) : null
  if (ref) return { start: nearest(ref, today), end: null }
  return { start: relative, end: null }
}

// ---------- money ----------

/**
 * A number with an optional unit; captures (number, unit). A number followed by a length or a head count is not a sum,
 * except before "hari ini" (today): '25rb hari ini' and '250 hari ini' are money, '1 hari ini' is still a length.
 */
const MONEY =
  '(?:rp\\.?\\s*)?(?<![a-z\\d.,])(\\d+(?:[.,]\\d+)*)\\s*(rb|ribu|k|jt|juta)?(?![a-z0-9])' +
  '(?!\\s*(?:malam|mlm|minggu|mgg|bulan|bln|org|orang)(?![a-z]))' +
  '(?!\\s*(?:hari|hr)(?![a-z])(?!\\s*ini(?![a-z])))' +
  '(?!(?<=(?<![a-z\\d.,])\\d{1,2})\\s*(?:hari|hr)(?![a-z]))'

/** rupiah, or null when the number cannot be read safely or is absurd. A bare number under 10.000 means thousands. */
function toRupiah(num: string, unit: string | undefined): number | null {
  const grouped = /^\d{1,3}(?:[.,]\d{3})+$/.test(num)
  const plain = grouped ? Number(num.replace(/[.,]/g, '')) : Number(num.replace(',', '.'))
  if (!Number.isFinite(plain)) return null
  let value: number
  if (unit === 'jt' || unit === 'juta') value = plain * 1_000_000
  else if (unit) value = plain * 1_000
  else if (grouped) value = plain
  else if (!Number.isInteger(plain)) return null
  else value = plain < 10_000 ? plain * 1_000 : plain
  value = Math.round(value)
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_SUM ? value : null
}

/** The first sum that follows `pattern` (which ends right before the number); the match is blanked out of the text. */
function take(state: { text: string }, pattern: string): number | null {
  const m = new RegExp(pattern).exec(state.text)
  if (!m) return null
  const value = toRupiah(m[m.length - 2], m[m.length - 1])
  if (value !== null) state.text = state.text.slice(0, m.index) + ' ; ' + state.text.slice(m.index + m[0].length)
  return value
}

const DEPOSIT_WORD = '(?:deposito|deposit|depo|jaminan)(?:\\s?(?:nya|nye|ny)(?![a-z]))?(?![a-z])'

const EXTRA_KINDS: ReadonlyArray<readonly [string, string]> = [
  ['extra bed', '(?:ekstra|extra|exstra|ekstrak)\\s*(?:bed|bad|bet|kasur)'],
  ['kasur tambahan', 'kasur\\s+tambahan'],
  ['parkir', 'parkir(?:\\s+(?:motor|mobil))?'],
  ['laundry', '(?:laundry|londri)'],
]

function readMethod(t: string): IntakeMethod | null {
  const cash = /\b(?:cash|cas|tunai|kontan)\b/.test(t)
  const transfer = /\b(?:transfer|trf|tfr|tf|qris)\b/.test(t)
  return cash === transfer ? null : cash ? 'cash' : 'transfer'
}

const rupiah = (n: number) => `Rp ${String(n).replace(/\B(?=(\d{3})+$)/g, '.')}`

// ---------- the money of a check-in ----------
//
// The rule (SPEC 7.36): money is recorded as received only when the message affirms it. A form is never pre-filled with
// a figure the message does not clearly state. A rent counts as paid in full only when a sum is placed as the rent or
// total, the message says it was received (lunas, "sudah bayar", a pay or method word with the sum) and no doubt marker
// stands in it (paymentDoubts.ts). Otherwise only a part the message clearly states is filled in, else nothing, and a
// warning says why. In doubt a figure is left out. Words the reader did not use, and doubts it took for something else,
// are quoted in a warning; and whatever is read here is only a proposal: the form asks the person to attest it.

const NEG = '(?:tidak|tdk|gak|ga|gk|nggak|ngga|enggak|engga)'
const NOT_YET = '(?:belum|blm|belom|blom|blum|belun|blon|lom|lum)'
const DONE = '(?:sudah|udah|udh|sdh|dah)'
/** digits of a sum right after */
const AMOUNT_NEXT = '\\s*(?:(?:sebesar|sejumlah|sudah|udah|udh|sdh|=|:)\\s*)*(?:rp\\.?\\s*)?\\d'
const amountNext = (rest: string) => new RegExp(`^${AMOUNT_NEXT}`).test(rest)

// 'tanpa deposit', 'deposit tidak ada': there is none, and no number around it is one
const NO_DEPOSIT_RE = new RegExp(
  `\\b(?:tanpa|no|${NEG}\\s+(?:pakai|pake|ada))\\s+(?:uang\\s+)?${DEPOSIT_WORD}|\\b${DEPOSIT_WORD}\\s*[:=]?\\s*${NEG}\\s+(?:ada|pakai|pake)(?![a-z])`,
  'g',
)
// 'jaminan ktp', 'ktp ditahan': an identity card is held, which is not a money deposit
const ID_CARD = '(?:ktp|kartu(?:\\s+(?:keluarga|pelajar|mahasiswa|identitas))?|kk|sim|paspor|passport|identitas)(?![a-z])'
const ID_HELD_RE = new RegExp(
  `\\b(?:uang\\s+)?(?:jaminan|deposit)(?:nya)?\\s*[:=]?\\s*(?:(?:pakai|pake|berupa)\\s+)?${ID_CARD}(?:\\s*nya(?![a-z]))?` +
    `|\\b${ID_CARD}(?:\\s*nya)?\\s+(?:(?:di)?(?:tahan|titip(?:kan)?)|(?:sebagai|buat|untuk|jadi|utk)\\s+(?:uang\\s+)?jaminan(?:nya)?)(?![a-z])`,
  'g',
)
// 'deposit belum (dibayar)', 'belum bayar deposit', 'deposit menyusul': agreed or not, it has not been received
const DEPOSIT_UNPAID_RES = [
  new RegExp(
    `\\b${DEPOSIT_WORD}\\s*(?:masih\\s+)?(?:${NOT_YET}|nanti|besok|bsk|menyusul|nyusul)(?:\\s+(?:ada|di(?:bayar|byr|kasih|beri|terima)(?:kan|in)?|(?:bayar|byr|kasih)(?!${AMOUNT_NEXT})))?(?![a-z])`,
    'g',
  ),
  new RegExp(`\\b(?:(?:${NOT_YET}|${NEG})\\s+(?:ada\\s+|(?:di)?(?:bayar|byr|kasih|beri|terima)(?:kan|in)?\\s+)|${NOT_YET}\\s+)(?:uang\\s+)?${DEPOSIT_WORD}`, 'g'),
]
// 'deposit 200rb belum (dibayar)': the sum is the deposit, and the 'belum' is about it, not about the rent
const DEPOSIT_SUM_UNPAID_RE = new RegExp(
  `(\\b${DEPOSIT_WORD}\\s*[:=]?\\s*(?:rp\\.?\\s*)?\\d[\\d.,]*\\s*(?:rb|ribu|k|jt|juta)?)\\s+(?:masih\\s+)?${NOT_YET}(?:\\s+(?:di)?(?:bayar|byr|kasih|terima)(?:kan|in)?)?(?![a-z])(?!\\s+(?:lunas|termasuk|${DEPOSIT_WORD}))`,
  'g',
)
const DEPOSIT_RECEIVED_RE = new RegExp(`\\b${DEPOSIT_WORD}[^\\n;.,]{0,20}?\\b(?:${DONE}|(?<!(?:belum|blm) )lunas)(?![a-z])`)
/** 'deposit kurang 100', 'dp deposit 100': part of a deposit, so the figure is not the deposit */
const DEPOSIT_PART_RE = new RegExp(`(?:\\b${DEPOSIT_WORD}\\s*(?:masih\\s+)?(?:kurang|sisa|dp)|\\bdp\\s+(?:uang\\s+)?${DEPOSIT_WORD})\\s*[:=]?\\s*(?:rp\\.?\\s*)?$`)

const INCLUDES = '(?:termasuk|trmsk|tmsk|include[sd]?|incl|inklusif|inclusive)'
const INCLUSIVE_RE = new RegExp(
  `(?<![a-z])(?:${DONE}\\s+(?:${INCLUDES}|sama|dengan|dg|dgn|plus)|${INCLUDES})(?![a-z])\\s*\\.?\\s*(?:uang\\s+)?(?=${DEPOSIT_WORD})` +
    `|\\b${DEPOSIT_WORD}(?:\\s*(?:rp\\.?\\s*)?\\d[\\d.,]*\\s*(?:rb|ribu|k|jt|juta)?)?\\s+${DONE}\\s+${INCLUDES}(?![a-z])(?!\\s+(?:extra|ekstra|parkir|laundry|listrik|air|kasur|wifi))`,
)
/** 'sama deposit' alone can mean 'together with' or 'included' */
const MAYBE_INCLUSIVE_RE = new RegExp(`(?<![a-z])(?:sama|dengan|dg|dgn)\\s+(?:uang\\s+)?${DEPOSIT_WORD}`)

const PAY_VERB = '(?:(?:di)?bayar(?:kan|in)?|(?:di)?byr|(?:di)?(?:transfer|trf|tfr|tf)(?:kan|in)?)'
const LATER_WORD = '(?:nanti|besok|bsk|lusa)'
const UNPAID_WORDS =
  `\\b(?:${NOT_YET}|${NEG})\\s+${PAY_VERB}(?:nya)?(?![a-z])` +
  `|\\b${PAY_VERB}(?:\\s?nya)?\\s+(?:${LATER_WORD}|belakangan|menyusul|nyusul)(?![a-z])` +
  `|\\b(?:${LATER_WORD}(?:\\s+(?:sore|pagi|siang|malam))?(?:\\s+baru)?|mau|akan)\\s+${PAY_VERB}(?:nya)?(?![a-z])` +
  // 'ktp ada, bayar belum'
  `|\\b${PAY_VERB}(?:\\s?nya)?\\s+(?:masih\\s+)?${NOT_YET}(?![a-z])(?!\\s+(?:lunas|penuh|semua(?:nya)?|full|cukup|termasuk|trmsk|sama|ada|${DEPOSIT_WORD}))`
/** 'bayar 450rb besok' at the end of a line */
const PAY_LATER = '(?:rb|ribu|k|jt|juta|\\d{3})\\s+(?:nanti|besok|bsk|lusa)(?=\\s*(?:[.,!\\n]|$))'
const UNPAID_RE = new RegExp(`${UNPAID_WORDS}|${PAY_LATER}|\\b(?:hutang|utang|ngutang|ngebon)(?![a-z])`)
const DP_WORDS = '(?:dp(?:nya)?|d\\.p\\.?|uang muka(?:nya)?|panj[ae]r(?:nya)?|tanda jadi|cicil(?:an)?|nyicil|titip(?:an)?|uang masuk(?:nya)?)'
const PARTIAL_RE = new RegExp(
  `\\b(?:${NOT_YET}|${NEG})\\s+(?:lunas|penuh|semua(?:nya)?|full)\\b` +
    // the rest comes later
    `|\\b(?:kurangnya|(?:kurang|sisa)\\s+(?:nanti|besok|bsk|menyusul|nyusul|belakangan))(?![a-z])` +
    `|\\b(?:bayar|byr)\\s+dulu(?![a-z])|(?:\\d\\s*(?:rb|ribu|k|jt|juta)|\\d{3})\\s+dulu(?![a-z])` +
    `|\\b(?:${DP_WORDS}|sebagian|separuh|separo)(?![a-z])` +
    `|(?<!(?:jt|juta) )\\bsetengah\\b(?!\\s*(?:juta|jt|hari))` +
    `|\\b(?:kurang|sisa)(?:nya)?\\s*(?:(?:bayar|byr|lagi|uang)\\s*)?[:=]?\\s*(?:rp\\.?\\s*)?(?!0(?![.,]?\\d))\\d+(?!\\d*\\s*(?:hari|hr|malam|mlm|minggu|mgg|bulan|bln|jam|orang|org)(?![a-z]))` +
    // 'sewa belum', 'uangnya belum', and a 'belum' that ends the sentence
    `|\\b(?:sewa|uang|duit)(?:nya)?\\s+(?:masih\\s+)?${NOT_YET}(?![a-z])(?!\\s+(?:termasuk|trmsk|sama))|\\b${NOT_YET}(?=\\s*(?:[.,!\\n]|$))` +
    `|\\bmasih\\s+kurang\\b(?!\\s+lebih)|\\bkurang\\s+(?:bayar|byr)\\b|\\bkekurangan|\\bsisanya\\b` +
    `|(?<!(?:tamu|orang) )\\bbaru\\s+(?:di)?(?:bayar|byr)(?![a-z])` +
    `|(?:\\d\\s*(?:rb|ribu|k|jt|juta)|\\d{3}),?\\s*(?:lagi\\s+)?${NOT_YET}(?![a-z])(?!\\s+(?:termasuk|trmsk|sama|ada|deposit|jaminan))`,
)
/** words that make a sum a part of the rent ('titip motor' is no such word) */
const PART_WORD_RE = new RegExp(
  `\\b(?:${NOT_YET}|${NEG})\\s+(?:lunas|penuh|semua|full)|\\b(?:dulu|dlu|baru|kurang[a-z]*|kekurangan|sisa[a-z]*|sebagian|separuh|separo|setengah)(?![a-z])` +
    `|\\b(?!titip)${DP_WORDS}(?![a-z])|\\btitip(?:an)?(?![a-z])(?!\\s+(?:motor|mobil|sepeda|helm|kunci|barang|koper|tas|ktp)(?![a-z]))`,
)
const PAID_OFF_RE = new RegExp(`(?<!(?:${NOT_YET}|${NEG}) )\\blunas\\b`)

// ---------- what affirms a payment ----------

const METHOD_RE = /\b(?:cash|cas|tunai|kontan|transfer|trf|tfr|tf|qris)\b/
const PAID_WORD = '(?:(?:di)?(?:bayar|byr|tf|tfr|trf|transfer)(?:kan|in)?(?:nya|an)?|membayar|(?:di)?terima)'
const HAND_WORD = '(?:cash|cas|tunai|kontan|qris|kasih)'
/** what may stand between a pay word and its sum: 'bayar sewa 600rb', 'bayar semalam 150rb' */
const SUM_FILLER = '(?:sewa|kamar|kmr|uang|duit|harga|total|sebesar|sejumlah|sudah|udah|udh|sdh|lunas|penuh|full|semua|via|pakai|pake|lewat|cash|tunai|kontan|tf|transfer|qris|semalam|rp)(?:nya)?(?![a-z])'
const DIRECT_BEFORE_RE = new RegExp(`(?<![a-z])(?:${PAID_WORD}|${HAND_WORD})(?![a-z])(?:[\\s:=.]*${SUM_FILLER})*[\\s:=.]*$`)
const DIRECT_AFTER_RE = new RegExp(`^\\s*(?:${DONE}\\s+)?(?:${PAID_WORD}|${HAND_WORD})(?![a-z])`)
/** a word that says money moves, not only how ('cash' alone does not): 'bayar semalam 250rb' */
const PAY_BEFORE_RE = new RegExp(`(?<![a-z])${PAID_WORD}(?![a-z])(?:[\\s:=.]*${SUM_FILLER})*[\\s:=.]*$`)
/** 'uang sudah saya terima', 'uangnya sudah masuk', 'sudah masuk rekening' */
const ARRIVED = `${DONE}\\s+(?:saya|sy|kami|aku)\\s+(?:di)?terima|(?<=\\b(?:uang|duit)(?:nya)?\\s+)${DONE}\\s+(?:(?:di)?terima|masuk)|${DONE}\\s+masuk\\s+(?:ke\\s+)?(?:rek|rekening|bank|atm|bca|bri|bni|mandiri|dana|gopay|ovo)`
/** 'sudah bayar', 'udah ditransfer': said of the rent unless a deposit word follows */
const DONE_PAY_RE = new RegExp(`\\b(?:${DONE}\\s+(?:${PAID_WORD}|lunas)|${ARRIVED})(?:nya)?(?![a-z])(?!\\s+(?:uang\\s+)?${DEPOSIT_WORD})`)

const DEPOSIT_SUM = `\\b${DEPOSIT_WORD}(?:\\s*[:=]?\\s*(?:rp\\.?\\s*)?\\d[\\d.,]*\\s*(?:rb|ribu|k|jt|juta)?)?`
/** words that say the deposit was paid: they say nothing about the rent ('depositnya sudah lunas') */
const DEPOSIT_PAID_RES = [
  new RegExp(`${DEPOSIT_SUM}\\s+(?:${DONE}\\s+)?(?:(?:di)?(?:bayar|byr|terima)(?:kan)?\\s+)?lunas(?![a-z])`, 'g'),
  new RegExp(`${DEPOSIT_SUM}\\s+${DONE}\\s+(?:${PAID_WORD}|kasih)(?![a-z])`, 'g'),
  new RegExp(`\\b${DONE}\\s+(?:lunas\\s+)?${PAID_WORD}\\s+(?:uang\\s+)?${DEPOSIT_WORD}`, 'g'),
  // not 'lunas deposit belum': there the rent is paid and the deposit is not
  new RegExp(`\\blunas\\s+(?:uang\\s+)?${DEPOSIT_WORD}(?!\\s*[:=]?\\s*(?:rp\\.?\\s*)?\\d)(?!\\s*(?:masih\\s+)?(?:${NOT_YET}|${NEG}|(?:me)?nyusul|nanti|besok|bsk|lusa)(?![a-z]))`, 'g'),
]
const HOW_WORD = '(?:cash|cas|tunai|kontan|transfer|trf|tfr|tf|qris)'
/** 'cash depositnya', ', deposit cash': how the deposit came, which says nothing about the rent. With a sum beside it ('deposit 100rb cash') the method is about everything. */
const DEPOSIT_METHOD_RES = [
  new RegExp(`(?<!\\d\\s*(?:rb|ribu|k|jt|juta)?\\s+)\\b${DEPOSIT_WORD}\\s+(?:${DONE}\\s+)?(?:(?:di)?bayar\\s+)?${HOW_WORD}(?![a-z])(?!\\s*[:=]?\\s*(?:rp\\.?\\s*)?\\d)`, 'g'),
  new RegExp(`(?:\\b${HOW_WORD}\\s+(?:uang\\s+)?(?:deposito|deposit|depo|jaminan)\\s?(?:nya|nye|ny)|(?<=(?:^|[,;.\\n])\\s*)${HOW_WORD}\\s+(?:uang\\s+)?${DEPOSIT_WORD})(?![a-z])(?!\\s*[:=]?\\s*(?:rp\\.?\\s*)?\\d)(?!\\s+(?:${NOT_YET}|${NEG}|nanti|besok|bsk|(?:me)?nyusul)(?![a-z]))`, 'g'),
]
/** without the words that say the deposit was paid: what is left speaks of the rent */
const withoutDepositPaid = (text: string) => DEPOSIT_PAID_RES.reduce((t, re) => t.replace(re, ' ; '), text)

const DEFERRED = `(?:(?:me)?nyusul|menyusul|nanti|besok|bsk|besuk|lusa|(?:minggu|bulan)\\s+depan|(?:tgl|tanggal)\\.?\\s*\\d{1,2})`
/** a 'not yet' or 'later' that is tied to the deposit, and so does not speak of the rent */
const DEPOSIT_LATER_RES = [
  new RegExp(
    `${DEPOSIT_SUM}\\s*(?:nya\\s+)?(?:masih\\s+)?(?:(?:akan|mau)\\s+)?(?:${PAY_VERB}(?:nya)?\\s+)?(?:${NOT_YET}(?:\\s+(?:ada|${PAY_VERB}|(?:di)?(?:kasih|terima)(?:kan|in)?))?|${DEFERRED})(?:\\s+${PAY_VERB})?(?:\\s+(?:sore|siang|pagi|malam))?(?![a-z])`,
    'g',
  ),
  new RegExp(`\\b(?:(?:${NOT_YET}|${NEG})\\s+(?:ada\\s+|(?:${PAY_VERB}|(?:di)?(?:kasih|beri|terima)(?:kan|in)?)\\s+)?|${LATER_WORD}\\s+${PAY_VERB}\\s+)(?:uang\\s+)?${DEPOSIT_WORD}`, 'g'),
]
/** 'belum termasuk deposit' says what the sum holds, not that something is unpaid */
const NOT_INCLUDED_RE = new RegExp(`\\b(?:${NOT_YET}|${NEG})\\s+(?=(?:${INCLUDES}|sama)(?![a-z])\\s*(?:uang\\s+)?${DEPOSIT_WORD})`, 'g')

/** sums above this are not sums of a kos: taken as not stated */
export const MAX_SUM = 1_000_000_000

type MoneyRole = 'approx' | 'change' | 'either' | 'part' | 'deposit' | 'unpaid' | 'short' | 'dp' | 'total' | 'price' | 'paid'
/** the words that say what a sum is; earlier in the list wins when several stand together ('bayar dp', 'bayar sewa') */
const ROLE_WORDS: ReadonlyArray<readonly [MoneyRole, string]> = [
  ['approx', 'kurang\\s+lebih|sekitar|kira[\\s-]*kira'],
  ['change', '\\b(?:kembalian(?:nya)?|susuk)(?![a-z])'],
  ['deposit', `\\b${DEPOSIT_WORD}`],
  ['unpaid', UNPAID_WORDS],
  ['short', '\\b(?:kurang(?:nya)?|kekurangan(?:nya)?|sisa(?:nya)?|hutang|utang)(?![a-z])'],
  ['dp', `\\b${DP_WORDS}(?![a-z])`],
  ['total', '\\b(?:total(?:nya|nye|ny)?|jumlah(?:nya)?)(?![a-z])'],
  ['price', '\\b(?:sewa(?:nya)?|harga(?:nya)?|tarif(?:nya)?|(?:kamar|kmr)(?:nya|nye|ny))(?![a-z])'],
  // 'baru 300' is what has come in so far; 'tamu baru' is a new guest
  ['paid', '\\b(?:bayar(?:nya|an)?|byr|dibayar|membayar|dibyr|(?:di)?terima)(?![a-z])|(?<!(?:tamu|orang) )\\bbaru(?=\\s*(?:(?:tf|trf|transfer|kasih|masuk)\\s*)?(?:rp\\.?\\s*)?$)'],
]

const LENGTH_WORD = 'malam|mlm|hari|hr|minggu|mgg|bulan|bln'
/**
 * One sum as written: an optional multiplier ('3 x 150rb'), the number and unit, an optional trailing multiplier
 * ('150rb x 3') and what it is for ('/malam', 'per hari', 'semalam'). Captures (times, number, unit, times, per, se).
 */
const FIGURE =
  '(?<![a-z\\d.,])(?:(\\d{1,3})\\s*(?:x|×|kali)\\s*@?\\s*)?(?:rp\\.?\\s*)?(\\d+(?:[.,]\\d+)*)\\s*(rb|ribu|k|jt|juta)?(?![a-z0-9])' +
  `(?:\\s*[x×]\\s*(\\d{1,3})(?![a-z0-9.,])(?!\\s*(?:${LENGTH_WORD})(?![a-z])))?` +
  `(?:\\s*(?:\\/|per(?![a-z]))\\s*(${LENGTH_WORD})(?![a-z])|\\s*(semalam|sehari|seminggu|sebulan)(?![a-z]))?`

/** a written sum, for placing the words 'harian', '1 malam' beside it */
const SUM_TEXT = '(?:rp\\.?\\s*)?(?:\\d+(?:[.,]\\d+)*\\s*(?:rb|ribu|k|jt|juta)(?![a-z0-9])|\\d{1,3}(?:[.,]\\d{3})+)'
const PER_OF_ADJECTIVE: Record<string, string> = { harian: '/hari', mingguan: '/minggu', bulanan: '/bulan' }

/** every way of saying a price per night / week / month, brought to the forms FIGURE reads */
function perUnitWords(message: string): { text: string; firstNight: boolean } {
  let firstNight = false
  let text = message
    .replace(/\b(?:(?:untuk|utk|buat)\s+)?(?:malam|mlm|hari)\s+(?:yang\s+)?(?:pertama|ke\s*-?\s*1(?![\d]))(?:nya)?(?![a-z])/g, () => {
      firstNight = true
      return ' semalam '
    })
    .replace(/\bper\s*(malam|mlm|hari|minggu|bulan)(?:nya)?(?![a-z])/g, ' /$1')
    .replace(/\b(?:se)?tiap\s+(malam|mlm|hari|minggu|bulan)(?:nya)?(?![a-z])/g, ' /$1')
    .replace(/\b(semalam|sehari|seminggu|sebulan)nya(?![a-z])/g, '$1')
    .replace(new RegExp(`(${SUM_TEXT})\\s+(harian|mingguan|bulanan)(?:nya)?(?![a-z])`, 'g'), (_, sum: string, word: string) => `${sum} ${PER_OF_ADJECTIVE[word]} `)
    .replace(new RegExp(`\\b(harian|mingguan|bulanan)(?:nya)?\\s*[:=]?\\s*(?=${SUM_TEXT})`, 'g'), (_, word: string) => ` ${PER_OF_ADJECTIVE[word]} `)
  // 'satu malam' is a length of stay; beside a sum, when the stay is longer, it says the sum is for one night
  const longer = /(?<![\d.,])(?:[2-9]|[1-9]\d+)\s*(?:hari|hr|malam|mlm|minggu|mgg|bulan|bln)(?![a-z])/.test(text)
  const oneNight = '(?<![\\d.,a-z])(?:satu|1)\\s+(?:malam|mlm|hari)(?![a-z])'
  if (longer) {
    text = text
      .replace(new RegExp(`(${SUM_TEXT})\\s+${oneNight}`, 'g'), '$1 /malam ')
      .replace(new RegExp(`${oneNight}\\s*[:=]?\\s*(?=${SUM_TEXT})`, 'g'), ' /malam ')
  }
  return { text: text.replace(/\bsatu\s+(?=(?:malam|mlm|hari|minggu|bulan)(?![a-z]))/g, '1 '), firstNight }
}

const periodOfWord = (w: string): NonNullable<IntakeCheckIn['period_type']> =>
  /minggu|mgg/.test(w) ? 'weekly' : /bulan|bln/.test(w) ? 'monthly' : 'daily'
type Per = NonNullable<IntakeCheckIn['period_type']> | 'unit' | null

interface Figure {
  value: number
  /** the sum as written, before any multiplication or taking the deposit out */
  written: number
  role: MoneyRole | null
  /** stated per night / week / month ('unit': per the stay's own unit) */
  per: Per
  /** 'semalam 150rb', '150rb semalam': per night only beside a written number of nights */
  se: Per
  /** 'tf 500rb', '500rb cash': money handed over */
  viaMethod: boolean
  via: IntakeMethod | null
  /** a pay or method word stands directly with the sum */
  direct: boolean
  /** a word that says money moves stands directly before it ('bayar 250rb') */
  payWord: boolean
  /** called a transfer ('tf 600rb') */
  transfer: boolean
  times: number | null
  start: number
  end: number
}

interface MoneyScan {
  /** the message with the ID card held and the per-night words brought to one form: what the doubt markers are read in */
  source: string
  /** `source` without what speaks of the deposit being paid: what affirms the rent is read here */
  signalText: string
  text: string
  /** the phrases of the message that are not about money, taken out of all three texts (paymentDoubts.ts) */
  hidden: string[]
  /** those of them that carried a doubt marker: shown to the person */
  quoted: string[]
  extras: IntakeExtra[]
  figures: Figure[]
  noDeposit: boolean
  depositUnpaid: boolean
  depositReceived: boolean
  /** a method is named for the deposit alone: 'cash depositnya' */
  depositMethod: boolean
  /** where 'sudah termasuk deposit' stands, else null */
  inclusiveAt: number | null
  maybeInclusiveAt: number | null
  unpaid: boolean
  partial: boolean
  /** 'lunas', not said of the deposit alone */
  paidOff: boolean
  /** 'sudah bayar' / 'sudah transfer' */
  donePay: boolean
  /** a sum that cannot be told apart, e.g. '1jt 200', or is absurd */
  garbled: boolean
  idHeld: boolean
  /** 'malam pertama': what was paid is for the first night */
  firstNight: boolean
  /** a bare number that reads like a sum ('dikasih 300') and that nothing says what it is */
  unread: boolean
}

function roleBefore(segment: string): MoneyRole | null {
  const found = ROLE_WORDS.flatMap(([role, words], rank) => [...segment.matchAll(new RegExp(words, 'g'))].map((m) => ({ role, rank, start: m.index, end: m.index + m[0].length })))
  if (found.length === 0) return null
  found.sort((a, b) => a.start - b.start || a.end - b.end)
  let best = found[found.length - 1]
  let start = best.start
  for (let i = found.length - 2; i >= 0; i--) {
    const before = found[i]
    if (before.end < start && !/^[\s:=]*(?:nya)?[\s:=]*$/.test(segment.slice(before.end, start))) break
    start = Math.min(start, before.start)
    if (before.rank < best.rank) best = before
  }
  return best.role
}

const methodOfWord = (word: string): IntakeMethod => (/^(?:cash|cas|tunai|kontan)$/.test(word) ? 'cash' : 'transfer')

/** every sum of the message with what the words around it make of it; the extras are taken out first. `paidDay`: see hideOffTopic. */
function scanMoney(message: string, paidDay?: (written: string) => boolean): MoneyScan {
  const idHeld = new RegExp(ID_HELD_RE.source).test(message)
  const spoken = message.replace(ID_HELD_RE, ' ')
  const { text: onTopic, hidden, quoted } = hideOffTopic(spoken, withoutDepositPaid(spoken), paidDay)
  const { text: source, firstNight } = perUnitWords(onTopic)
  const depositMethod = DEPOSIT_METHOD_RES.some((re) => new RegExp(re.source).test(source))
  let text = DEPOSIT_METHOD_RES.reduce((t, re) => t.replace(re, ' ; '), source)
  const signalText = withoutDepositPaid(text)
  const noDeposit = new RegExp(NO_DEPOSIT_RE.source).test(text)
  text = text.replace(NO_DEPOSIT_RE, ' ; ')
  let depositUnpaid = false
  text = text.replace(DEPOSIT_SUM_UNPAID_RE, (_, sum: string) => {
    depositUnpaid = true
    return `${sum} ; `
  })
  for (const re of DEPOSIT_UNPAID_RES) {
    text = text.replace(re, (whole: string, ...args: unknown[]) => {
      depositUnpaid = true
      const all = args[args.length - 1] as string
      const offset = args[args.length - 2] as number
      // 'deposit belum dibayar 200rb': the sum after it is still the deposit
      return amountNext(all.slice(offset + whole.length)) ? ' deposit ' : ' ; '
    })
  }
  const depositReceived = !depositUnpaid && DEPOSIT_RECEIVED_RE.test(text)

  const state = { text }
  const extras: IntakeExtra[] = []
  for (const [name, words] of EXTRA_KINDS) {
    const amount = take(state, `(?:\\+\\s*)?\\b${words}(?![a-z])\\s*(?:nya)?(?:\\s*\\d{1,2}\\s*(?:x|=|:))?\\s*[=:+]?\\s*\\(?\\s*${MONEY}\\s*\\)?`)
    if (amount !== null) extras.push({ name, amount })
  }

  // '1jt 200rb' is one sum; '1jt 200' and '1jt setengah' are left for the person
  let garbled = false
  text = state.text
    .replace(
      /(?<![a-z\d.,])(\d{1,3})\s*(?:jt|juta)\s*(\d{1,3})\s*(?:rb|ribu|k)(?![a-z0-9])(?!\s*(?:(?:untuk|buat)\s+)?(?:deposito|deposit|depo|jaminan))/g,
      (_, millions: string, thousands: string) => `${Number(millions) * 1_000 + Number(thousands)}.000`.replace(/^(\d+)(\d{3})\./, '$1.$2.'),
    )
    .replace(/(?<![a-z\d.,])\d+\s*(?:jt|juta)\s+(?:\d{3}(?![a-z0-9.,])|setengah(?![a-z]))/g, () => {
      garbled = true
      return ' ; '
    })

  let inclusiveAt: number | null = null
  const inclusive = INCLUSIVE_RE.exec(text)
  if (inclusive) {
    const before = text.slice(0, inclusive.index)
    const negated = new RegExp(`\\b(?:(${NOT_YET})|${NEG}|di\\s*luar)\\s*$`).exec(before)
    if (!negated) inclusiveAt = inclusive.index
    // 'belum termasuk deposit': the deposit is on top, and nothing says it was handed over
    else if (negated[1]) depositUnpaid = true
  }
  const maybe = inclusive ? null : MAYBE_INCLUSIVE_RE.exec(text)

  const figures: Figure[] = []
  let unread = false
  let last = 0
  for (const m of text.matchAll(new RegExp(FIGURE, 'g'))) {
    const [whole, timesBefore, num, unit, timesAfter, perWord, seWord] = m
    const start = m.index
    let end = start + whole.length
    const value = toRupiah(num, unit)
    if (value === null) {
      // a long bare run of digits is a number of another kind (phone, ID), not an absurd sum
      if (unit || /[.,]/.test(num)) garbled = true
      continue
    }
    // the words since the sum before, without lengths of stay
    const segment = text
      .slice(last, start)
      .replace(new RegExp(`(\\d{1,3})\\s*(?:${LENGTH_WORD})(?![a-z])(?!\\s*[x×@])`, 'g'), ' ')
      .split(';')
      .pop()!
      .slice(-40)
    const rest = text.slice(end)
    const bare = !unit && !/[.,]\d{3}$/.test(num)
    if (!unit && /^\s*(?:%|persen)/.test(rest)) continue
    // 'bayar 2x', 'dibayar 2 kali': how often, not how much
    if (bare && /^\s*(?:x|×|kali)(?![a-z0-9])(?!\s*(?:rp\.?\s*)?@?\s*\d)/.test(rest)) continue
    if (bare && !perWord) {
      // a number that is a length, a head count, a room, a time or a part of a date is no sum
      if (num.length <= 2 && /^\s*(?:kamar|kmr|unit)(?![a-z])/.test(rest)) continue
      if (/\b(?:jam|pukul|lantai|lt|umur|hp|wa|nik|ktp|plat)\.?\s*$/.test(segment)) continue
      if (/^\s*(?:malam|mlm|minggu|mgg|bulan|bln|org|orang)(?![a-z])/.test(rest)) continue
      if (/^\s*(?:hari|hr)(?![a-z])/.test(rest) && (num.length <= 2 || !/^\s*(?:hari|hr)\s+ini(?![a-z])/.test(rest))) continue
      if (/\b(?:kamar|kmr|kamr|kmar|km|room|nomor|no|tgl|tanggal)\.?\s*$/.test(segment)) continue
      if (/\b(?:tgl|tanggal)\.?\s*\d{1,2}\s*[a-z]*\s+(?:sampai|sampe|smp|sd|hingga|ke)\s*$/.test(segment)) continue
      if (/\d\s*[-/]\s*$/.test(segment) || /^\s*[-/]\s*\d/.test(rest) || new RegExp(`^\\s*${MONTH}`).test(rest)) continue
    }
    let role = roleBefore(segment)
    // '200rb dari 500rb'
    if (!role && figures.length > 0 && /\bdari\s*$/.test(segment)) role = 'total'
    // 'sisa 0' owes nothing
    if (value === 0 && (role === 'short' || role === 'unpaid')) continue
    const wordBefore = /\b(cash|cas|tunai|kontan|transfer|trf|tfr|tf|qris|kasih)\s*[:=]?\s*$/.exec(segment)?.[1]
    const wordAfter = /^\s*(cash|cas|tunai|kontan|transfer|trf|tfr|tf|qris)(?![a-z])/.exec(rest)?.[1]
    const viaMethod = wordBefore !== undefined || wordAfter !== undefined
    const method = wordBefore && wordBefore !== 'kasih' ? wordBefore : wordAfter
    const via = method ? methodOfWord(method) : null
    const direct = DIRECT_BEFORE_RE.test(segment) || DIRECT_AFTER_RE.test(rest)
    const payWord = PAY_BEFORE_RE.test(segment)
    const transfer = via === 'transfer' || /(?<![a-z])(?:di)?(?:transfer|trf|tfr|tf)(?:kan|in)?(?:nya)?[\s:=]*$/.test(segment)
    // a bare number counts only beside a word that says what it is
    if (bare && !role && !perWord && !timesBefore && !/(?:cash|tunai|transfer|tf)\s*$/.test(segment)) {
      if (/^\d{2}[05]$/.test(num)) unread = true
      continue
    }
    let per: Per = perWord ? periodOfWord(perWord) : null
    let se: Per = seWord ? periodOfWord(seWord) : null
    const perBefore = new RegExp(`(?:\\/|\\bper)\\s*(${LENGTH_WORD})\\s*[:=]?\\s*$`).exec(segment)
    const seBefore = /(?<!(?:masuk|datang|tadi|in)\s)\b(semalam|sehari|seminggu|sebulan)\s*[:=]?\s*$/.exec(segment)
    const nightsTimes = new RegExp(`\\d{1,3}\\s*(${LENGTH_WORD})\\s*[x×@]\\s*$`).exec(segment)
    const timesNights = new RegExp(`^\\s*[x×]\\s*\\d{1,3}\\s*(${LENGTH_WORD})(?![a-z])`).exec(rest)
    if (perBefore) per = periodOfWord(perBefore[1])
    else if (nightsTimes) per = periodOfWord(nightsTimes[1])
    else if (timesNights) per = periodOfWord(timesNights[1])
    else if (!per && /@\s*$/.test(segment)) per = 'unit'
    if (!per && seBefore) se = periodOfWord(seBefore[1])

    // words after the sum: '200rb deposit', '450rb belum', '100rb dp'
    const forDeposit = new RegExp(`^\\s*(?:(?:untuk|buat|utk)\\s+)?(?:uang\\s+)?${DEPOSIT_WORD}`).exec(rest)
    const depositFollows = forDeposit !== null && !amountNext(rest.slice(forDeposit[0].length))
    if (!role) {
      if (depositFollows) role = 'deposit'
      else if (new RegExp(`^\\s*(?:lagi\\s+)?${NOT_YET}(?![a-z])(?!\\s+(?:termasuk|trmsk|sama))`).test(rest)) role = 'unpaid'
      else if (/^\s*dp(?![a-z])(?!\s*[:=]?\s*\d)/.test(rest)) role = 'dp'
      else if (/^\s*(?:lagi\s+)?kurang(?![a-z])(?!\s*(?:lebih|[:=]?\s*\d))/.test(rest)) role = 'short'
    } else if (role === 'paid' && /^\s*(?:nanti|besok|bsk|menyusul|nyusul)(?=\s*(?:[.,!\n]|$))/.test(rest)) role = 'unpaid'
    else if (role === 'paid' && /^\s*dp(?![a-z])(?!\s*[:=]?\s*\d)/.test(rest)) role = 'dp'
    else if (role === 'deposit' && new RegExp(`^\\s*${NOT_YET}(?![a-z])`).test(rest)) depositUnpaid = true
    // 'bayar 200rb deposit': rent or deposit? Neither, then.
    else if ((role === 'paid' || role === 'price') && depositFollows) role = 'either'
    if (role === 'deposit' && DEPOSIT_PART_RE.test(segment)) role = 'part'
    figures.push({ value, written: value, role, per, se, viaMethod, via, direct, payWord, transfer, times: timesBefore || timesAfter ? Number(timesBefore || timesAfter) : null, start, end })
    last = end
  }

  return {
    source,
    signalText,
    text,
    hidden,
    quoted,
    extras,
    figures,
    noDeposit,
    depositUnpaid,
    depositReceived,
    depositMethod,
    inclusiveAt,
    maybeInclusiveAt: maybe ? maybe.index : null,
    unpaid: UNPAID_RE.test(text),
    partial: PARTIAL_RE.test(text),
    paidOff: PAID_OFF_RE.test(signalText),
    donePay: DONE_PAY_RE.test(signalText),
    garbled,
    idHeld,
    firstNight,
    unread,
  }
}

/**
 * The doubt markers of the message, told apart: those that speak of the rent, and those tied to the deposit alone
 * ('deposit nyusul'), which leave the rent as it is. A sum that includes the deposit cannot be told apart that way.
 */
function doubtsOf(scan: MoneyScan, source: string = scan.source): { rent: DoubtHit[]; deposit: boolean } {
  let text = source.replace(NOT_INCLUDED_RE, ' ')
  let deposit = new RegExp(`\\b${DEPOSIT_WORD}[^\\n.,;]{0,25}?\\b(?:tgl|tanggal)\\b\\.?\\s*\\d`).test(text)
  if (scan.inclusiveAt === null && scan.maybeInclusiveAt === null) {
    for (const re of DEPOSIT_LATER_RES) {
      text = text.replace(re, () => {
        deposit = true
        return ' deposit '
      })
    }
  }
  return { rent: [...findPaymentDoubts(text), ...findPayAlone(text)], deposit }
}

const DOUBT_LINE = 'Pesan memuat '
export const doubtWarning = (words: readonly string[]) => `${DOUBT_LINE}${[...new Set(words)].slice(0, 3).map((w) => `"${w}"`).join(', ')}: periksa berapa uang yang sudah diterima.`

/** the sum is said to be still to come: 'besok tf 600rb', '600rb nanti', 'bayar 600rb tanggal 5' */
function isDeferred(scan: MoneyScan, f: Figure): boolean {
  const before = scan.text.slice(0, f.start).split(/[.,;\n]/).pop()!
  const after = scan.text.slice(f.end)
  return (
    new RegExp(`\\b(?:${NOT_YET}|${LATER_WORD}|mau|akan)(?:\\s+(?:sore|pagi|siang|malam|mau|akan|ada|baru|sewa|uang|dp|${PAY_VERB}(?:nya)?))*\\s*[:=]?\\s*(?:rp\\.?\\s*)?$`).test(before) ||
    new RegExp(
      `^\\s*(?:(?:${DONE}\\s+)?(?:${INCLUDES}|sama)\\s+${DEPOSIT_SUM}\\s*)?(?:(?:nya|baru|mau|akan|${PAY_VERB})\\s+)*` +
        `(?:${DEFERRED}|${NOT_YET}(?!\\s+(?:lunas|semua|penuh|full|termasuk|sama|ada|${DEPOSIT_WORD}))|pas\\s+(?:keluar|pulang)|(?:setelah|habis|abis|tunggu)\\s+gajian)(?![a-z])(?!\\s+(?:lagi|sisa|kurang|lunas))`,
    ).test(after)
  )
}

/** the message without the sums and their '/malam', so those are not read as the length of the stay (its hidden phrases still hidden) */
function withoutSums(scan: MoneyScan): string {
  let out = scan.text
  for (const f of [...scan.figures].reverse()) {
    const keep = f.se && !scan.firstNight ? (/(?:semalam|sehari|seminggu|sebulan)$/.exec(out.slice(f.start, f.end))?.[0] ?? '') : ''
    out = `${out.slice(0, f.start)} ; ${keep} ${out.slice(f.end)}`
  }
  return out
}

const PARTIAL_LINE = 'Ada DP atau kekurangan bayar'
export const UNPAID_WARNING = 'Disebut belum dibayar: tidak ada pembayaran sewa yang disimpan. Uang yang sudah diterima dicatat di halaman sewa.'
export const PAID_UNCLEAR_WARNING = `${PARTIAL_LINE}, tetapi jumlah yang sudah diterima tidak jelas: tidak ada pembayaran sewa yang disimpan. Catat di halaman sewa sesudah check-in.`
export const NOT_AFFIRMED_WARNING = 'Pesan tidak menyebut uang sudah diterima: tidak ada pembayaran sewa yang disimpan. Centang “Sudah dibayar lunas” bila uangnya sudah ada.'
export const PAID_NO_PRICE_WARNING = 'Disebut sudah dibayar, tetapi harga sewanya tidak disebut: tidak ada pembayaran sewa yang disimpan. Isi sendiri.'
/** beside a part payment whose rent the message does not say */
export const RENT_BY_RATE_WARNING = 'Harga sewa tidak disebut: tagihan mengikuti tarif kamar, periksa Total bayar.'
export const DEPOSIT_UNPAID_WARNING = 'Deposit dicatat belum diterima. Centang “Deposit sudah diterima” bila uangnya sudah ada.'
/** the method was named for the deposit alone */
export const DEPOSIT_ONLY_WARNING = 'Hanya deposit yang disebut diterima: tidak ada pembayaran sewa yang disimpan. Centang “Sudah dibayar lunas” bila uang sewanya sudah ada.'
/** a room, a length and a sum, without a word that a guest came in */
export const NO_CHECK_IN_WORD_WARNING = 'Tidak ada kata check-in: pastikan ini tamu masuk'
/** 'lunas' with a sum on a draft that holds a DP: the rest, or the whole? */
export const PAID_OFF_AFTER_DP_WARNING = 'Pelunasan disebut: periksa jumlah yang diterima'
const DEPOSIT_MISMATCH_WARNING = 'Uang yang diserahkan tidak sama dengan sewa ditambah deposit: periksa depositnya.'
const dpWarning = (paid: number) => `${PARTIAL_LINE}: yang dicatat diterima hanya ${rupiah(paid)}, periksa harga sewa penuh.`

interface Stay {
  period: IntakeCheckIn['period_type']
  /** the written number of nights / weeks / months, else null */
  quantity: number | null
  /** what an earlier message already gave */
  rent?: number | null
  deposit?: number | null
}

interface Money {
  rent: number | null
  paid: number | null
  deposit: number | null
  depositUnpaid: boolean
  /** the deposit was received, and nothing says so of the rent */
  depositOnly: boolean
  /** set when two methods are named: the first one */
  method: IntakeMethod | null
  warnings: string[]
}

/** how many of the price's units the stay is, only when that is certain (weeks are 7 nights; a month is not counted) */
function unitsOf(quantity: number | null, stay: IntakeCheckIn['period_type'], price: NonNullable<IntakeCheckIn['period_type']>): number | null {
  if (quantity === null) return null
  if (stay === null || stay === price) return quantity
  if (stay === 'daily' && price === 'weekly') return quantity % 7 === 0 ? quantity / 7 : null
  if (stay === 'weekly' && price === 'daily') return quantity * 7
  return null
}

/** every sum for the whole stay: a price per night times the nights, '3 x 150rb' */
function wholeStay(scan: MoneyScan, stay: Stay, warn: (line: string) => void) {
  const broken = new Set<MoneyRole | null>()
  const figures = scan.figures.map((f) => ({ ...f }))
  /** what was paid when the message pays one night of a longer stay */
  let onePaid: number | null = null
  for (const f of figures) {
    const first = scan.firstNight && f.se !== null
    const per = f.per ?? (first ? 'daily' : f.se && stay.quantity !== null ? f.se : null)
    if (per) {
      const unit = per === 'unit' ? (stay.period ?? 'daily') : per
      const word = PERIOD_UNIT[unit]
      const count = f.times !== null && stay.quantity === null ? f.times : unitsOf(stay.quantity, stay.period, unit)
      const paysOne = (first || f.se !== null || f.per !== null) && f.payWord && f.times === null && !scan.paidOff
      if (stay.quantity !== null && (count === null || (f.times !== null && f.times !== count))) {
        warn(`Harga ${rupiah(f.value)} per ${word} tidak cocok dengan lama menginap. Isi sendiri.`)
        broken.add('price')
        if (paysOne || first) onePaid = f.value
      } else if (count === null) {
        warn(`Harga ${rupiah(f.value)} per ${word}, tetapi jumlah ${word} tidak disebut.`)
        broken.add('price')
        if (first) onePaid = f.value
      } else {
        if (count > 1 && (paysOne || (first && !scan.paidOff))) onePaid = f.value
        f.value *= count
      }
      // a price per night is a price, also after 'bayar'; a DP or a deposit per night is nothing we know
      if (f.role === 'dp' || f.role === 'short' || f.role === 'deposit') broken.add(f.role)
      else if (f.role !== 'approx' && f.role !== 'either') f.role = 'price'
    } else if (f.times !== null) {
      if (stay.quantity !== null && f.times !== stay.quantity) {
        warn(`"${f.times} x ${rupiah(f.value)}" tidak cocok dengan lama menginap. Isi sendiri.`)
        broken.add(f.role ?? 'price')
      }
      f.value *= f.times
    }
    if (f.value > MAX_SUM) {
      warn('Jumlah uang ditulis tidak jelas. Isi sendiri.')
      broken.add(f.role ?? 'price')
      broken.add('price')
    }
  }
  return { figures, broken, onePaid }
}

/** the message says the rent was received: lunas, "sudah bayar", or a pay or method word with the sum */
function affirmsReceipt(scan: MoneyScan, figures: readonly Figure[], rent: number, extraSum: number, held: number): boolean {
  if (scan.paidOff || scan.donePay) return true
  const fits = (v: number) => v === rent || v === rent + extraSum || v === rent + held || v === rent + extraSum + held
  const mine = figures.filter((f) => f.role !== 'deposit' && f.role !== 'part')
  const ofRent = (f: Figure) => fits(f.value) || fits(f.written)
  return mine.some((f) => f.direct && ofRent(f)) || (METHOD_RE.test(scan.signalText) && mine.length > 0 && mine.every(ofRent))
}

/** what the scanned sums make of the rent, what was received of it, and the deposit */
function settleMoney(scan: MoneyScan, stay: Stay): Money {
  const warnings: string[] = []
  const warn = (line: string) => void (warnings.includes(line) || warnings.push(line))
  const extraSum = scan.extras.reduce((s, e) => s + e.amount, 0)
  if (scan.garbled) warn('Jumlah uang ditulis tidak jelas. Isi sendiri.')
  if (scan.unread) warn('Ada angka yang tidak jelas untuk apa: periksa berapa uang yang sudah diterima.')

  const { figures, broken, onePaid } = wholeStay(scan, stay, warn)
  if (figures.some((f) => f.role === 'approx')) {
    warn('Ada jumlah perkiraan (kurang lebih). Isi sendiri.')
    broken.add('price')
  }
  const either = figures.find((f) => f.role === 'either')
  if (either) {
    warn(`${rupiah(either.value)} disebut bersama kata deposit: tidak jelas sewa atau deposit. Tidak ada pembayaran yang disimpan, isi sendiri.`)
    broken.add('price')
  }
  const part = figures.some((f) => f.role === 'part')
  if (part) warn('Deposit disebut kurang atau baru sebagian: isi deposit dan yang sudah diterima sendiri.')
  const change = figures.some((f) => f.role === 'change')
  if (change) {
    warn('Ada uang kembalian: periksa harga sewa.')
    for (const f of figures) if (f.role === 'paid') f.role = 'change'
  }

  const of = (role: MoneyRole | null) => figures.filter((f) => f.role === role)
  const one = (role: MoneyRole, what: string) => {
    const list = of(role)
    if (list.length > 1) {
      warn(`Ada lebih dari satu jumlah ${what}. Isi sendiri.`)
      broken.add(role)
    }
    return list.length === 1 && !broken.has(role) ? list[0] : null
  }

  // ---- the deposit ----
  const depositFigure = one('deposit', 'deposit')
  let deposit: number | null = scan.noDeposit ? 0 : part || either ? null : (depositFigure?.value ?? (of('deposit').length === 0 ? (stay.deposit ?? null) : null))
  if (scan.noDeposit && depositFigure && depositFigure.value > 0) {
    warn('Pesan menyebut tanpa deposit dan juga jumlah deposit. Isi sendiri.')
    deposit = null
  }
  const held = deposit ?? 0

  // ---- 'termasuk deposit' ----
  const inclusiveAt = scan.inclusiveAt ?? scan.maybeInclusiveAt
  let inclusive = false
  if (inclusiveAt !== null) {
    const others = figures.filter((f) => f.role !== 'deposit')
    const target = [...others].reverse().find((f) => f.start < inclusiveAt) ?? others[0]
    if (target) {
      const whole = target.value
      const same = others.filter((f) => f.value === whole)
      if (scan.inclusiveAt !== null && held > 0 && whole > held) {
        for (const f of same) f.value -= held
        inclusive = true
      } else if (!(scan.noDeposit || deposit === 0)) {
        warn(
          scan.inclusiveAt === null
            ? 'Tidak jelas apakah jumlahnya sudah termasuk deposit. Isi harga sewa sendiri.'
            : 'Disebut termasuk deposit, tetapi jumlah depositnya tidak cocok atau tidak disebut. Isi harga sewa sendiri.',
        )
        for (const f of same) broken.add(f.role)
      }
    }
  }
  const value = (role: MoneyRole, what: string) => {
    const f = one(role, what)
    return f && !broken.has(role) ? f.value : null
  }

  // ---- the sums without a word that says what they are ----
  let price = value('price', 'harga sewa')
  const total = value('total', 'total')
  let paid = value('paid', 'yang dibayar')
  let dp = value('dp', 'DP')
  const short = value('short', 'kekurangan')
  const owedUnpaid = value('unpaid', 'yang belum dibayar')
  let loose = of(null)
  const said = figures.some((f) => f.role !== null && f.role !== 'deposit')
  const unpaidSaid = scan.unpaid || of('unpaid').length > 0
  const partialSaid = scan.partial || unpaidSaid || of('dp').length > 0 || of('short').length > 0
  /** 'tf 300 cash 200': one payment in two ways */
  let split: IntakeMethod | null = null
  let unplaced = false
  // '450rb deposit 100rb total 550rb', '450rb deposit 100rb tf 550rb': the bare sum is the rent when it and the deposit
  // make up exactly what is called the total or was handed over
  if (price === null && depositFigure && held > 0 && !inclusive && inclusiveAt === null && loose.length > 0 && !broken.has(null) && !broken.has('price') && of('price').length === 0) {
    const makesUp = (f: Figure, sum: number) => f.value + extraSum + held === sum
    const bare = loose.filter((f) => !f.direct && !f.viaMethod)
    const handed = loose.filter((f) => f.direct || f.viaMethod)
    if (bare.length === 1 && handed.length === 0 && [total, paid].some((sum) => sum !== null && makesUp(bare[0], sum))) {
      price = bare[0].value
      loose = []
    } else if (bare.length === 1 && handed.length === 1 && total === null && paid === null && of('dp').length === 0 && makesUp(bare[0], handed[0].value)) {
      price = bare[0].value
      loose = []
    }
  }
  if (loose.length > 1 && loose.every((f) => f.via !== null) && new Set(loose.map((f) => f.via)).size === loose.length && of('paid').length === 0 && of('dp').length === 0 && !broken.has(null)) {
    paid = loose.reduce((s, f) => s + f.value, 0)
    split = loose[0].via
    loose = []
    warn(`Dibayar dengan dua cara (${rupiah(paid)} seluruhnya): dicatat sebagai ${METHOD_WORD[split!]} saja, periksa.`)
  }
  // '400rb cash, uang dan ktp belum': a doubt, but no word that this sum is only a part: it is the rent, nothing received
  const vague = partialSaid && !said && !PART_WORD_RE.test(scan.text)
  // 'sewa 700rb, tf 500rb' / '500rb cash kurang 200rb': the sum handed over beside the price is what was paid
  if (loose.length === 1 && loose[0].viaMethod && (said || (partialSaid && !vague)) && !unpaidSaid && of('paid').length === 0 && of('dp').length === 0 && !broken.has(null)) {
    paid = loose[0].value
    loose = []
  }
  if (loose.length > 0) {
    if (!said && loose.length === 1 && (!partialSaid || unpaidSaid || vague) && !broken.has('price') && !broken.has(null)) price = loose[0].value
    else {
      unplaced = true
      warn(`Ada jumlah uang yang tidak jelas untuk apa (${loose.map((f) => rupiah(f.value)).join(', ')}).`)
      // two sums side by side: neither can be trusted
      for (const f of loose) {
        const beside = figures.find(
          (g) => g !== f && g.role !== null && g.role !== 'deposit' && /^(?:[\s,+&.()]|dan(?![a-z]))*$/.test(scan.text.slice(Math.min(f.end, g.end), Math.max(f.start, g.start))),
        )
        if (beside) {
          broken.add(beside.role)
          if (beside.role === 'price') price = null
          if (beside.role === 'paid') paid = null
          if (beside.role === 'dp') dp = null
        }
      }
    }
  }

  // ---- the rent ----
  let rentBroken = broken.has('price') || broken.has('total') || broken.has(null)
  if (price !== null && total !== null && total !== price + extraSum && total !== price + extraSum + held) {
    warn('Total tidak cocok dengan rincian harga.')
    price = null
    rentBroken = true
  }
  if (!rentBroken && price === null) price = stay.rent ?? null
  const totalHasDeposit = held > 0 && !inclusive
  let rent = rentBroken ? null : (price ?? (total !== null && !totalHasDeposit && total >= extraSum ? total - extraSum : null))

  // ---- what was received of it ----
  const doubts = doubtsOf(scan)
  const doubted = doubts.rent.length > 0 || unplaced || scan.unread || scan.garbled || part || change || onePaid !== null || figures.some((f) => f.role === 'approx')
  const paidTwice = of('paid').length > 1 || of('dp').length > 1 || (dp !== null && paid !== null) || (onePaid !== null && (dp !== null || paid !== null))
  if (dp !== null && paid !== null) warn('Ada DP dan jumlah bayar. Isi jumlah yang diterima sendiri.')
  let got = paidTwice ? null : (dp ?? paid ?? onePaid)
  // a sum still to come is not received
  const sources = figures.filter((f) => f.value === got && (f.role === 'paid' || f.role === 'dp' || f.role === null))
  if (got !== null && doubted && sources.length > 0 && sources.every((f) => isDeferred(scan, f))) got = 0
  const owes = short ?? (got !== null ? owedUnpaid : null)
  if (rent === null && !rentBroken && got === null && owedUnpaid !== null && short === null) rent = owedUnpaid
  const partial = partialSaid || paidTwice
  const depositTalk = !scan.noDeposit && (of('deposit').length > 0 || scan.depositUnpaid || held > 0)
  const fits = (sum: number, base: number) => [base, base + extraSum, base + held, base + extraSum + held].includes(sum)

  if (rent === null && total !== null && totalHasDeposit && got === null) warn('Total disebut, tetapi tidak jelas apakah sudah termasuk deposit')

  /** null = the whole rent */
  let received: number | null = null
  if (either) received = 0
  else if (!partial && !doubted) {
    if (got !== null) {
      if (rent === null && !rentBroken) {
        rent = got
        if (total !== null && !fits(total, got)) {
          warn('Total tidak cocok dengan rincian harga.')
          rent = null
        }
      } else if (rent !== null && got < rent) received = got
      else if (rent !== null && !fits(got, rent)) {
        warn('Jumlah yang dibayar berbeda dengan harga sewa. Periksa.')
        received = 0
      }
    }
  } else if (got !== null) {
    received = got
    if (owes !== null) {
      if (rent === null && !rentBroken && total === null && !depositTalk && extraSum === 0) rent = got + owes
      else if (rent === null || !fits(got + owes, rent)) warn('DP dan kekurangannya tidak cocok dengan harga sewa. Periksa harga sewa penuh.')
    }
  } else if (!unpaidSaid && !paidTwice && rent !== null && owes !== null && owes < rent && !depositTalk && extraSum === 0) {
    // 'sewa 700rb kurang 200rb': the rest was paid, when nothing else than the shortfall is in doubt
    received = doubtsOf(scan, scan.source.replace(/\b(?:kekurangan|kurang|krg|sisa)[^.,;\n]*/g, ' ')).rent.length === 0 ? rent - owes : 0
  } else received = 0

  if (rent !== null && rent > MAX_SUM) rent = null
  /** nothing in the message says the money is here */
  const notAffirmed = received === null && (rent === null || rent <= 0 || (split === null && !affirmsReceipt(scan, figures, rent, extraSum, held)))
  if (notAffirmed) received = 0
  // 'total 500rb, cash depositnya': the deposit is here, the rent is not known to be
  const depositOnly = notAffirmed && scan.depositMethod && !scan.depositUnpaid && !doubts.deposit && rent !== null && held > 0

  if (received !== null && received > 0 && rent !== null && received >= rent) {
    // a sum that includes the deposit goes to the rent first
    if (inclusive && received <= rent + held) received = rent
    else {
      warn(partial ? 'Pesan menyebut belum lunas, tetapi jumlah yang dibayar tidak lebih kecil dari sewa.' : 'Jumlah yang dibayar tidak lebih kecil dari sewa, tetapi pesannya meragukan: tidak ada pembayaran sewa yang disimpan.')
      received = 0
    }
  }
  if (received !== null && !either) {
    if (notAffirmed) warn(rent === null && (scan.paidOff || scan.donePay) ? PAID_NO_PRICE_WARNING : depositOnly ? DEPOSIT_ONLY_WARNING : NOT_AFFIRMED_WARNING)
    else {
      if (partial && scan.paidOff) warn('Pesan menyebut lunas dan juga DP atau kekurangan: periksa berapa yang sudah diterima.')
      warn(received > 0 ? dpWarning(received) : unpaidSaid && got === null && !paidTwice ? UNPAID_WARNING : PAID_UNCLEAR_WARNING)
    }
  }
  if (rent === null && (received ?? 0) > 0) warn(RENT_BY_RATE_WARNING)
  if (onePaid !== null) warn(`Disebut bayar satu malam (${rupiah(onePaid)}) dari beberapa: periksa berapa yang sudah diterima.`)
  if (doubts.rent.length > 0) warn(doubtWarning(doubts.rent.map((d) => d.word)))

  // ---- was the deposit handed over? Only with the whole rent, and when what was handed over holds both. ----
  const depositKeyword = depositFigure !== null && /(?:kurang|sisa|belum|blm)\s*(?:bayar\s*)?(?:uang\s*)?(?:deposit|depo|jaminan)/.test(scan.text)
  const priced = figures.some((f) => f.role === 'price')
  const handed = figures.filter((f) => f.role !== 'deposit' && (f.role === 'total' || f.transfer || (priced && f.role !== 'price' && (f.role === 'paid' || f.direct))))
  const handedSums = split !== null ? [paid ?? 0] : handed.map((f) => f.written)
  const mismatch = held > 0 && rent !== null && handedSums.length > 0 && !handedSums.some((v) => v === rent + held || v === rent + extraSum + held)
  if (mismatch) warn(DEPOSIT_MISMATCH_WARNING)
  const depositUnpaid = held > 0 && (scan.depositUnpaid || depositKeyword || doubts.deposit || mismatch || (received !== null && !depositOnly))
  if (depositUnpaid) warn(DEPOSIT_UNPAID_WARNING)
  if (scan.depositUnpaid && deposit === null) warn('Deposit disebut belum diterima dan jumlahnya tidak disebut.')

  return { rent, paid: received, deposit, depositUnpaid, depositOnly: depositOnly && !depositUnpaid, method: split, warnings }
}

// ---------- the message ----------

const CHECK_OUT_RE = /\b(?:check|chek|cek|chk)[\s-]*(?:out|ot)\b|\bc\/o\b|\b(?:sudah|udah|udh|sdh|dah)\s+(?:keluar|pulang)\b|\bkeluar\s+(?:kamar|kmr)\b/
const CHECK_IN_RE = /\b(?:check|chek|cek|chk)[\s-]*in\b|\bc\/i\b|\bmasuk\s+(?:kamar|kmr)\b|\b(?:ini|baru|tamu)\s+masuk\b|\bmasuk\s+\d+\s*(?:hari|malam|minggu|bulan)\b/
const EXPENSE_RE =
  /\b(?:beli|belanja|ongkos|servis|service|perbaikan|token|upah|gaji)\b|\b(?:bayar|byr)\s+(?:listrik|air|pdam|wifi|internet|sampah|gas|tukang|iuran|pajak)\b/

type Action = 'checkin' | 'checkout' | 'expense' | 'both' | null

function actionOf(t: string): Action {
  const out = CHECK_OUT_RE.test(t)
  const into = CHECK_IN_RE.test(t) || (!out && /\bmasuk\b/.test(t) && /\b(?:kamar|kmr)\b/.test(t))
  if (out && into) return 'both'
  if (out) return 'checkout'
  if (into) return 'checkin'
  return EXPENSE_RE.test(t) ? 'expense' : null
}

/**
 * With one of these a room, a length and a sum are no guest coming in: money going out, work or a service, a longer stay
 * of someone who is there already ('3 malam lagi', 'perpanjang'), leaving, or a question.
 */
const NOT_ARRIVING_RE = new RegExp(
  '\\?|(?<![a-z])(?:refund[a-z]*|(?:di|ke|me|men|mem|meng)?(?:kembali|balik)(?:kan|in|an)?(?:nya)?|kembalian(?:nya)?' +
    '|tukang|teknisi|servis|servi[cs]e?|(?:di|men)?cuci(?:an|in|kan)?|nyuci|(?:di|nge|men)?cat|pengecatan|(?:di|mem)?perbaik[a-z]*|(?:di)?(?:benerin|betulin)|(?:di|meng)?ganti(?:in|kan|an)?|(?:di|mem)?beli(?:in|kan)?|belanja|ongkos|upah|gaji|laundry|londri' +
    '|out|keluar(?:nya)?|pulang(?:nya)?|checkout|cekout|c\\/o|(?:di|mem)?perpanjang[a-z]*|extend|(?:di)?sambung|(?:di|me)?lanjut(?:kan|in|an)?|(?:di|me|men|ke)?(?:tambah|nambah)(?:in|kan|i)?' +
    `|\\d+\\s*(?:${LENGTH_WORD})\\s+lagi|kosong|berapa|brp|kapan|apakah|bisa|boleh)(?![a-z])`,
)
const NIGHTS_RE = /(?<![\d.,a-z])(?:[1-9]\d{0,2}|satu)\s*(?:hari|hr|malam|mlm|minggu|mgg|bulan|bln)(?![a-z])(?!\s*ini\b)|\b(?:semalam|sehari|seminggu|sebulan)\b/

/**
 * What happened, also when 'check in' is left out: a room of the list, a length of stay and a sum may be a check-in.
 * Nothing in such a message says that a guest came, so readCheckIn takes none of its money as received (saysCheckIn).
 */
function eventOf(t: string, roomNames: string[]): Action {
  const action = actionOf(t)
  if (action !== null || NOT_ARRIVING_RE.test(t) || EXPENSE_RE.test(t) || !NIGHTS_RE.test(t)) return action
  return readRoom(t, roomNames).room !== null && scanMoney(namePrices(t, roomNames)).figures.length > 0 ? 'checkin' : null
}

/** the message itself says that a guest came in: 'check in', 'masuk kamar', or 'masuk' beside the room ('a15 masuk') */
function saysCheckIn(t: string, roomNames: string[]): boolean {
  if (actionOf(t) === 'checkin') return true
  return [...t.matchAll(BARE_ROOM_RE)].some((m) => matchRoomName(m[1], roomNames) !== null && (/\bmasuk\s*$/.test(t.slice(0, m.index)) || /^\s*masuk(?![a-z])(?!\s+(?:ke\s+)?(?:rek|bank|atm))/.test(t.slice(m.index + m[0].length))))
}

const ROOM_AFTER_PREFIX_RE =
  /\b(?:kamar|kmr|kamr|kmar|km|room)(?![a-z])\s*(?:(?:nomor|no)(?![a-z])\.?\s*)?((?:\d{1,3}\s?[a-z]|[a-z]{1,2}[\s.-]?\d{1,3}|\d{1,3})(?![a-z0-9])(?![.,]\d)(?!\s*(?:hari|hr|malam|mlm|minggu|mgg|bulan|bln|rb|ribu|jt|juta|k|org|orang)(?![a-z])))/g
const BARE_ROOM_RE = /(?<![a-z0-9.,])(\d{1,3}[a-z]|[a-z]-?\d{1,3})(?![a-z0-9])/g

/** 'kamar 300' beside a room that is on the list: what the room costs, not a second room, when other sums stand with it */
const ROOM_PRICE_RE = /^[1-9]\d[05]$/

/** 'sebelah kamar 200', 'teman a15': another room, named only to say where or whose */
const ROOM_BESIDE_RE =
  /\b(?:di\s+)?(?:sebelah|seberang|samping|depan|dpn|belakang|dekat|teman|temen)(?:nya)?\s+(?:(?:dari|dengan|sama)\s+)?(?:((?:kamar|kmr|kamr|kmar|km|room)(?![a-z])\s*(?:(?:nomor|no)(?![a-z])\.?\s*)?(?:\d{1,3}\s?[a-z]|[a-z]{1,2}[\s.-]?\d{1,3}|\d{1,3}))|(\d{1,3}[a-z]|[a-z]-?\d{1,3}))(?![a-z0-9])(?![.,]\d)(?!\s*(?:hari|hr|malam|mlm|minggu|mgg|bulan|bln|rb|ribu|jt|juta|org|orang)(?![a-z]))/g
/** a sum written anywhere: with a unit, dotted, or three digits and more (not a year) */
const SOME_SUM_RE = /\d\s*(?:rb|ribu|k|jt|juta)(?![a-z])|\d{1,3}(?:[.,]\d{3})+|(?<![a-z\d.,])(?!20\d\d(?!\d))[1-9]\d{2,}(?![a-z\d])/

interface Asides {
  /** the message without the rooms named beside its own, and with 'kamar 300' called a price ('sewa 300') where it is one */
  text: string
  /** those rooms, as written: never a price */
  rooms: string[]
}

function readAsides(t: string, roomNames: string[]): Asides {
  const known = (w: string) => matchRoomName(w, roomNames) !== null
  const roomNamed = (text: string) => [...text.matchAll(ROOM_AFTER_PREFIX_RE), ...text.matchAll(BARE_ROOM_RE)].some((m) => known(m[1]))
  if (!roomNamed(t)) return { text: t, rooms: [] }
  const rooms: string[] = []
  // only beside a room of the message's own: in 'check in kamar depan a15' that is the room
  const own = t.replace(ROOM_BESIDE_RE, ' ')
  let text = t
  if (roomNamed(own)) {
    text = t.replace(ROOM_BESIDE_RE, (_, withWord: string | undefined, bare: string | undefined) => {
      rooms.push((withWord ?? bare)!)
      return ' '
    })
  }
  text = text.replace(ROOM_AFTER_PREFIX_RE, (whole: string, w: string, at: number, all: string) => {
    // 'kamar 1d dan kamar 305' names a second room
    if (!ROOM_PRICE_RE.test(w) || known(w) || /(?:\b(?:dan|sama|ke|atau)|[&/+])\s*$/.test(all.slice(0, at))) return whole
    // the only number that could be a sum: nothing tells that it is one
    if (!SOME_SUM_RE.test(`${all.slice(0, at)} ; ${all.slice(at + whole.length)}`)) {
      rooms.push(whole)
      return ' '
    }
    return `sewa ${w}`
  })
  return { text, rooms }
}

const namePrices = (t: string, roomNames: string[]) => readAsides(t, roomNames).text
const asideWarning = (rooms: readonly string[]) => `Disebut ${rooms.map((w) => `"${w}"`).join(', ')}: dibaca sebagai kamar lain, bukan harga sewa.`

interface RoomRead {
  room: string | null
  /** how the room was written, when it is not one of the list */
  unknown: string | null
  several: boolean
}

function readRoom(message: string, roomNames: string[]): RoomRead {
  const t = namePrices(message, roomNames)
  const written = [...t.matchAll(ROOM_AFTER_PREFIX_RE)].map((m) => m[1])
  const bare = [...t.matchAll(BARE_ROOM_RE)].map((m) => m[1])
  written.push(...bare.filter((b) => matchRoomName(b, roomNames) !== null))
  const found = new Map<string, { room: string | null; written: string }>()
  for (const w of written) {
    const room = matchRoomName(w, roomNames)
    found.set(room ?? `?${roomKey(w)}`, { room, written: w })
  }
  if (found.size > 1) return { room: null, unknown: null, several: true }
  const [hit] = found.values()
  if (hit) return { room: hit.room, unknown: hit.room ? null : hit.written, several: false }
  // '15a' that is no room of the list is still worth naming ('250k' and '3x' are not rooms)
  return { room: null, unknown: bare.find((b) => /^\d+[a-jl-wyz]$/.test(b)) ?? null, several: false }
}

const roomUnclear = (r: RoomRead) => (r.unknown ? `Kamar "${r.unknown}" tidak cocok dengan daftar kamar` : 'Kamar tidak disebut')

const NAME_STOP_WORDS = new Set(
  (
    'check chek cek in out checkin checkout cekin cekout kamar kmr kamarnya kmrnya kmrnye ini itu udah sudah udh sdh dah lunas belum blm cash tunai kontan ' +
    'transfer tf trf qris bayar byr dibayar deposit depo jaminan hari malam minggu bulan harian mingguan bulanan tanggal tgl dari sampai sampe masuk keluar ' +
    'pulang baru tamu orang ya iya yaa yah ok oke okay baik siap makasih makasi terima terimakasih kasih thanks selamat pagi siang sore assalamualaikum ' +
    'waalaikumsalam halo hallo hai maaf lapor laporan info bibi bu pak ibu bapak mbak mas kak dan yang yg di ke untuk buat ada tidak tdk gak ga nggak ' +
    'dikembalikan kembali kembalikan total totalnya sewa harga extra ekstra bed bad kasur parkir laundry dp kurang sisa nanti besok kemarin kmrn tadi barusan sekarang'
  ).split(' '),
)
const HONORIFIC_RE = /^(?:(?:pak|bapak|bu|ibu|mas|mbak|kak|sdri|sdr|mrs|mr|ms)\.?\s+)+/

const titleName = (s: string) =>
  s
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')

/** "atas nama X", or the one line that holds nothing but a name (as bibi writes it); two candidates give null */
function readName(t: string): string | null {
  const said = /\b(?:atas nama|a\.n\.|a\/n|an\.|a\.n |nama(?:nya)?(?![a-z]))\s*[:=]?\s*([a-z][a-z' ]{0,40})/.exec(t)
  if (said) {
    const words = said[1].trim().replace(HONORIFIC_RE, '').split(/\s+/)
    const stop = words.findIndex((w) => NAME_STOP_WORDS.has(w))
    const name = (stop === -1 ? words : words.slice(0, stop)).slice(0, 4).join(' ')
    if (name) return titleName(name)
  }
  const lines = t
    .split('\n')
    .map((l) =>
      l
        .trim()
        .replace(/^[-*•:]+\s*|[\s.,:;!]+$/g, '')
        .replace(HONORIFIC_RE, ''),
    )
    .filter((l) => /^[a-z][a-z.' ]{1,40}$/.test(l))
    .filter((l) => {
      const words = l.split(/\s+/)
      return words.length <= 3 && !words.some((w) => NAME_STOP_WORDS.has(w.replace(/\./g, '')))
    })
  return lines.length === 1 ? titleName(lines[0]) : null
}

// ---------- one event ----------

/** 'bayar besok', 'tf tanggal 5', 'besok saya transfer': the day of a payment, not of the stay */
const PAY_DAY_RE = new RegExp(
  `\\b(?:${PAY_VERB})(?:nya)?(?:\\s+(?:di|pada|nya|baru))*\\s+(?:besok|bsk|lusa|(?:tgl|tanggal)\\.?\\s*\\d{1,2})(?![a-z0-9])|\\b(?:besok|bsk|lusa)\\s+(?:(?:pagi|siang|sore|malam|baru|saya|sy)\\s+)*(?:${PAY_VERB})(?![a-z])|\\b(?:besok|bsk|lusa)\\s+(?:lagi|sisanya)(?![a-z])`,
  'g',
)

/**
 * Tells whether the day written beside a payment ('bayar 400rb tgl 31') is one on which it can have been made: today, or
 * the first day of the stay when that is not still to come. `start`: that first day when it is known already.
 */
function paidDayOf(t: string, today: number, start?: number | null): (written: string) => boolean {
  return (written) => {
    const day = readDates(written, today).start
    if (day === null || day > today) return false
    if (day === today) return true
    const first = start !== undefined ? start : readStayDates(t.replace(written, ' ; '), today).start
    return first === day
  }
}

const LAST_DAY_RE = new RegExp(
  `(?<![a-z])(?:sampai|sampe|smp|s\\/d|s\\.d\\.?|hingga|keluar(?:nya)?|pulang(?:nya)?|check\\s?-?out|checkout|c\\/o)\\s*(?:(?:nanti|pada|di|hari|hr)\\s+)*(?:(besok|bsk|besuk)|(lusa)|((?:tanggal|tgl)\\.?\\s*${DAY_REF}))(?![a-z0-9/]|[.,]\\d)`,
)

/** the first day of a stay, and its last when that is written with it ('tgl 28 sampai 31') or alone ('sampai besok') */
function readStayDates(t: string, today: number): DateRead & { nights: number | null } {
  const last = RANGE_RE.test(t) ? null : LAST_DAY_RE.exec(t)
  if (!last) {
    const { start, end } = readDates(t, today)
    return { start, end, nights: start !== null && end !== null ? Math.round((end - start) / DAY_MS) : null }
  }
  const { start } = readDates(t.replace(last[0], ' ; '), today)
  const day = last[1] ? today + DAY_MS : last[2] ? today + 2 * DAY_MS : readDates(last[3], today).start
  // a last day that is not after the first is not understood
  const end = day !== null && (start === null || day > start) ? day : null
  return { start, end, nights: start !== null && end !== null ? Math.round((end - start) / DAY_MS) : null }
}

// ---------- the words the reader did not use ----------

/** words the reader places (room, dates, length, sums, method, deposit, extras) or that carry nothing */
const PLAIN_WORDS = new Set(
  (
    'ini itu di ke yang yg dan dgn dengan dg sama untuk utk buat ada nya ya iya yaa yah ok oke okay baik siap bu ibu pak bapak bang mbak mas kak dek bibi bi om tante assalamualaikum waalaikumsalam halo hallo hai ' +
    'selamat pagi siang sore maaf lapor laporan info thanks makasih makasi terimakasih saya sy kami kita juga jg saja aja ' +
    'check chek cek chk in checkin cekin cek-in masuk baru tamu tamunya orang orangnya org kamar kmr kamr kmar kamarnya kmrnya kmrnye km room nomor no kos menginap nginap atas nama namanya an ' +
    'tgl tanggal dari dr mulai sejak sampai sampe smp sd hingga hari hr ini malam mlm minggu mgg bulan bln tahun thn harian mingguan bulanan semalam sehari seminggu sebulan semalamnya permalam perhari perminggu perbulan per tiap setiap satu pertama ' +
    'tadi barusan kemarin kemaren kmrn sekarang senin selasa rabu kamis jumat sabtu ahad keluar pulang ' +
    'rp rb ribu jt juta sewa sewanya harga harganya tarif tarifnya total totalnya totalnye jumlah jumlahnya sebesar sejumlah uang uangnya duit duitnya semua semuanya masing sekamar ' +
    'bayar bayarnya byr dibayar dibayarkan membayar bayaran lunas penuh full terima diterima kasih dikasih sudah udah udh sdh dah telah tf tfr trf transfer transferan transfernya ditransfer ditf cash cas tunai kontan qris via pakai pake pk lewat secara ' +
    'bank rek rekening atm bca bri bni bsi btn cimb mandiri permata danamon jago seabank dana gopay ovo shopeepay linkaja ' +
    'deposit depositnya deposito depo jaminan jaminannya termasuk trmsk tmsk include included incl inklusif inclusive plus tambah tanpa tidak tdk gak ga nggak ngga enggak x kali atau ' +
    'extra ekstra exstra ekstrak bed bad bet kasur tambahan parkir motor mobil laundry londri ktp kk sim'
  ).split(' '),
)
const MONTH_WORD_RE = new RegExp(`^${MONTH}$`)
/** 'cash senin', 'cash tgl 5', 'tamu ke atm': words that are plain on their own, and beside cash may be a day to come */
const LOOSE_DAY_RE = new RegExp(
  `(?<![a-z])(?:cash|cas|tunai|kontan)\\s+(?:(?:hari\\s+)?(?:senin|selasa|rabu|kamis|jumat|sabtu|ahad)|(?:hari\\s+)?minggu|pagi|siang|sore|malam|mlm|(?:tgl|tanggal)\\.?\\s*\\d{1,2})(?![a-z\\d])(?!\\s*(?:tadi|kemarin))|(?<![a-z])ke\\s+(?:atm|bank)(?![a-z])`,
  'g',
)
/** the one spoken to ('makasih bu'), but someone else after 'di', 'ke', 'sama': 'uangnya di bapak' */
const PERSON_WORD = /^(?:bu|ibu|pak|bapak|bang|mbak|mas|kak|dek|bibi|bi|om|tante)$/
const TO_SOMEONE = /(?<![a-z])(?:di|ke|sama|dengan|dgn|dari|dr|lewat|via|oleh)\s*$/
/** words that make what follows hearsay: never taken for a guest's name */
const HEARSAY = /^(?:katanya|kata|ngaku|ngakunya|bilang|bilangnya|mungkin|kayaknya|kayanya|sepertinya|rasanya|semoga|kalau|kalo|klo|asal)$/

/**
 * The parts of a check-in message that nothing was made of, clause by clause, as they are written. A doubt the marker
 * list does not know ('orangnya kabur') stands in one of them. One or two words right after the room or 'check in' are
 * a guest's name (the line about the missing name covers them).
 */
function unusedWords(text: string, scan: MoneyScan, name: string | null): string[] {
  let own = text.replace(ID_HELD_RE, ' ')
  // the hidden phrases are quoted on their own when they carried a doubt; without one they are the dates of the stay
  for (const phrase of scan.hidden) own = own.replace(showHidden(phrase, scan.hidden), ' . ')
  if (name) own = own.replace(new RegExp(`(?<![a-z])${escaped(name.toLowerCase())}(?:nya)?(?![a-z])`, 'g'), ' ')
  const hasExtra = (word: string) => scan.extras.length > 0 || !/^(?:motor|mobil|laundry|londri|kasur|parkir|tambah)$/.test(word)
  const found: string[] = [...own.matchAll(LOOSE_DAY_RE)].map((m) => m[0].replace(/\s+/g, ' '))
  for (const clause of own.split(/[;\n?!()]|[.,](?!\d)/)) {
    const words = [...clause.matchAll(/(?<![a-z0-9])[a-z][a-z']+(?![a-z0-9])/g)].map((m) => ({ word: m[0], at: m.index, end: m.index + m[0].length }))
    let odd = words.filter(({ word, at }) => !(PLAIN_WORDS.has(word) && hasExtra(word) && !(PERSON_WORD.test(word) && TO_SOMEONE.test(clause.slice(0, at)))) && !MONTH_WORD_RE.test(word))
    // a doubt marker is quoted by the line about it
    odd = odd.filter(({ at, end }) => !doubtIn(clause, at, end))
    const arrival = /^.*?\b(?:(?:check|chek|cek|chk)[\s-]*in|c\/i|masuk)\b(?:\s*(?:di|ke))?(?:\s*(?:kamar|kmr|km|room))?|^/.exec(clause)![0].length
    const room = /(?<![a-z0-9])(?:\d{1,3}\s?[a-z]|[a-z]-?\d{1,3}|(?<=(?:kamar|kmr|km|room)\s)\d{1,3})(?![a-z0-9])/.exec(clause)
    const after = Math.max(arrival, room ? room.index + room[0].length : 0)
    if (after > 0) {
      const run = odd.filter((w, i) => (i === 0 ? /^\s*(?:(?:a\.?n\.?|pak|bu|mas|mbak|kak)\s+)*$/.test(clause.slice(after, Math.max(after, w.at))) && w.at >= after : clause.slice(odd[i - 1].end, w.at).trim() === '' && i < 3))
      const next = run.length > 0 ? clause.slice(run[run.length - 1].end) : ''
      if (run.length > 0 && run[0] === odd[0] && !run.some((w) => HEARSAY.test(w.word)) && (run.length === 1 || (run.length === 2 && /^\s*(?:$|\d)/.test(next)))) odd = odd.slice(run.length)
    }
    if (odd.length > 0) found.push(clause.slice(odd[0].at, odd[odd.length - 1].end).replace(/\s+/g, ' ').trim())
  }
  return found
}

const UNUSED_LINE = 'Bagian pesan ini tidak dipakai: '
/** short enough to come back from the server unharmed (200 characters) */
function unusedWarning(parts: readonly string[]): string {
  const quoted: string[] = []
  let left = 110
  for (const part of new Set(parts)) {
    if (left < 12) {
      quoted.push('…')
      break
    }
    const shown = part.length + 4 > left ? `${part.slice(0, left - 5).trim()}…` : part
    quoted.push(`"${shown}"`)
    left -= shown.length + 4
  }
  return `${UNUSED_LINE}${quoted.join(', ')}; pastikan uangnya sudah diterima.`
}

interface BlockRead {
  entry: IntakeEntry | null
  unclear: string[]
}

function readCheckIn(t: string, today: number, roomNames: string[]): BlockRead {
  const room = readRoom(t, roomNames)
  if (room.several) return severalRooms()
  const unclear: string[] = []
  const asides = readAsides(t, roomNames)
  const scan = scanMoney(asides.text, paidDayOf(asides.text, today))
  // the day a payment is promised for is not the day the guest moves in; the days of the stay were hidden from the money
  const rest = showHidden(withoutSums(scan).replace(PAY_DAY_RE, ' '), scan.hidden)
  const dates = readStayDates(rest, today)

  let period: IntakeCheckIn['period_type'] = null
  let quantity: number | null = null
  const duration = /(?<![\d.,])(\d{1,3})\s*(hari|hr|malam|mlm|minggu|mgg|bulan|bln)(?![a-z])(?!\s*ini\b)/.exec(rest)
  if (duration) {
    period = periodOfWord(duration[2])
    quantity = Number(duration[1]) || null
  } else if (/\b(?:sehari|semalam)\b/.test(rest)) [period, quantity] = ['daily', 1]
  else if (/\bseminggu\b/.test(rest)) [period, quantity] = ['weekly', 1]
  else if (/\bsebulan\b/.test(rest)) [period, quantity] = ['monthly', 1]
  else if (/\bbulanan\b/.test(rest)) period = 'monthly'
  else if (/\bmingguan\b/.test(rest)) period = 'weekly'
  else if (/\bharian\b/.test(rest)) [period, quantity] = ['daily', dates.nights]
  else if (dates.nights !== null && dates.nights <= 27) [period, quantity] = ['daily', dates.nights]
  if (period === 'daily' && quantity !== null && dates.nights !== null && dates.nights !== quantity) {
    unclear.push(`Tanggal (${dates.nights} malam) tidak cocok dengan lama menginap (${quantity} hari)`)
  }
  // 'harga 150rb/malam' alone says the kind of stay, not how long
  if (!period) {
    const per = scan.figures.find((f) => f.per && f.per !== 'unit')?.per
    if (per && per !== 'unit') period = per
  }
  const money = settleMoney(scan, { period, quantity })
  const name = readName(t)
  const said = saysCheckIn(t, roomNames)
  const depositUnpaid = money.depositUnpaid || (!said && (money.deposit ?? 0) > 0)
  const unused = [...scan.quoted, ...unusedWords(asides.text, scan, name)]
  const warnings = [
    // nothing says that a guest came: what the message calls paid is left to the person
    ...(said ? money.warnings : [NO_CHECK_IN_WORD_WARNING, ...(money.paid ? [...money.warnings.filter((w) => !w.startsWith(PARTIAL_LINE)), PAID_UNCLEAR_WARNING] : money.warnings)]),
    ...(depositUnpaid ? [DEPOSIT_UNPAID_WARNING] : []),
    ...(asides.rooms.length > 0 ? [asideWarning(asides.rooms)] : []),
    ...(unused.length > 0 ? [unusedWarning(unused)] : []),
  ].filter((w, i, all) => all.indexOf(w) === i)
  // only the last day is written: the first follows from the number of nights
  const length = quantity === null ? null : period === 'daily' ? quantity : period === 'weekly' ? quantity * 7 : null
  const start = dates.start ?? (dates.end !== null && length !== null ? dates.end - length * DAY_MS : null)

  const entry: IntakeCheckIn = {
    kind: 'checkin',
    room: room.room,
    tenant_name: name,
    start_date: start === null ? null : isoOf(start),
    period_type: period,
    quantity,
    rent_total: money.rent,
    paid_amount: said ? money.paid : 0,
    deposit: money.deposit,
    ...(depositUnpaid ? { deposit_unpaid: true as const } : {}),
    method: money.method ?? readMethod(t),
    extras: scan.extras,
    ...(warnings.length > 0 ? { warnings } : {}),
  }
  return { entry, unclear: [...unclear, ...missingLines(entry, roomUnclear(room))] }
}

/** a deposit that is received together with this check-in */
const takesDeposit = (e: IntakeCheckIn) => (e.deposit ?? 0) > 0 && !e.deposit_unpaid
/** false when the check-in writes no payment at all, so there is no method to ask */
const mayPay = (e: IntakeCheckIn) => e.paid_amount !== 0 || takesDeposit(e)

/** what an entry still lacks, one line each; `roomLine` says why there is no room */
function missingLines(entry: IntakeEntry, roomLine: string): string[] {
  const lines: (string | false)[] =
    entry.kind === 'checkin'
      ? [
          !entry.room && roomLine,
          !entry.tenant_name && 'Nama penyewa tidak disebut',
          !entry.start_date && 'Tanggal masuk tidak disebut',
          (!entry.period_type || entry.quantity === null) && 'Lama menginap tidak disebut',
          entry.rent_total === null && 'Harga sewa tidak disebut',
          entry.deposit === null && 'Deposit tidak disebut',
          !entry.method && mayPay(entry) && 'Cara bayar tidak disebut',
          ...(entry.warnings ?? []),
        ]
      : entry.kind === 'checkout'
        ? [
            !entry.room && roomLine,
            !entry.tenant_name && 'Nama penyewa tidak disebut',
            !entry.date && 'Tanggal keluar tidak disebut',
            entry.deposit_returned === null && 'Pengembalian deposit tidak disebut',
          ]
        : [
            !entry.date && 'Tanggal tidak disebut',
            entry.amount === null && 'Ada lebih dari satu jumlah uang. Isi jumlahnya sendiri.',
            !entry.description && 'Keterangan tidak disebut',
            !entry.method && 'Cara bayar tidak disebut',
          ]
  return lines.filter((line): line is string => Boolean(line))
}

const severalRooms = (): BlockRead => ({ entry: null, unclear: ['Lebih dari satu kamar disebut. Tempel satu kejadian setiap kali.'] })

function readDepositReturned(t: string): boolean | null {
  const word = DEPOSIT_WORD
  const no = '(?:belum|blm|tidak|tdk|gak|ga|nggak|ngga|enggak|hangus)(?![a-z])'
  const back = '(?:(?:di)?kembali(?:kan|in)?|(?:di)?balik(?:kan|in)?|(?:di)?pulang(?:kan|in))(?![a-z])'
  if (new RegExp(`\\b${word}[^\\n.,]{0,40}?\\b${no}|\\b${no}[^\\n.,]{0,25}?\\b${word}`).test(t)) return false
  if (new RegExp(`\\b${word}[^\\n.,]{0,40}?\\b${back}|\\b${back}[^\\n.,]{0,25}?\\b${word}`).test(t)) return true
  return null
}

function readCheckOut(t: string, today: number, roomNames: string[]): BlockRead {
  const room = readRoom(t, roomNames)
  if (room.several) return severalRooms()
  const dates = readDates(t, today)
  const day = dates.end ?? dates.start
  const entry: IntakeCheckOut = {
    kind: 'checkout',
    room: room.room,
    tenant_name: readName(t),
    date: day === null ? null : isoOf(day),
    deposit_returned: readDepositReturned(t),
  }
  return { entry, unclear: missingLines(entry, roomUnclear(room)) }
}

function readExpense(t: string, today: number): BlockRead {
  const all = [...t.matchAll(new RegExp(MONEY, 'g'))]
  const sums = all.filter((m) => m[2] || /[.,]\d{3}$/.test(m[1]) || Number(m[1]) >= 10_000)
  // a bare '50' counts only right after a word that announces a sum
  const found = sums.length > 0 ? sums : [...t.matchAll(new RegExp(`\\b(?:bayar|byr|total(?:nya)?|harga(?:nya)?)\\s*[:=]?\\s*${MONEY}`, 'g'))]
  if (found.length === 0) return { entry: null, unclear: ['Pengeluaran tanpa jumlah uang. Isi lewat formulir biasa.'] }
  const amount = found.length === 1 ? toRupiah(found[0][found[0].length - 2], found[0][found[0].length - 1]) : null

  const line = t.split('\n').find((l) => EXPENSE_RE.test(l)) ?? ''
  const description = line
    .replace(new RegExp(MONEY, 'g'), (whole, num: string, unit: string | undefined) => (unit || /[.,]\d{3}$/.test(num) || Number(num) >= 10_000 ? ' ' : whole))
    .replace(/\brp\b\.?|\b(?:hari ini|kemarin|kemaren|kmrn|tadi|cash|tunai|kontan|transfer|tf)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.:;=-]+|[\s,.:;=-]+$/g, '')
    .slice(0, MAX_DESCRIPTION_CHARS)
  const dates = readDates(t, today)
  const entry: IntakeExpense = {
    kind: 'expense',
    date: dates.start === null ? null : isoOf(dates.start),
    amount,
    description: description ? description.charAt(0).toUpperCase() + description.slice(1) : null,
    method: readMethod(t),
  }
  return { entry, unclear: missingLines(entry, '') }
}

// every run of blanks becomes one space, newline or empty line: long runs would make the patterns below backtrack
const tidyMessage = (text: string) =>
  text
    .slice(0, MAX_INTAKE_TEXT_CHARS)
    .replace(/\r\n?/g, '\n')
    // the marks of paymentDoubts.ts are private-use characters
    .replace(/[\ue000-\uf8ff]/g, ' ')
    .replace(/\s+/g, (run) => (!run.includes('\n') ? ' ' : run.indexOf('\n') === run.lastIndexOf('\n') ? '\n' : '\n\n'))
    .toLowerCase()

/** the events of one message */
function readMessage(all: string, todayIso: string, roomNames: string[]): { entries: IntakeEntry[]; unclear: string[] } {
  const today = parseIso(todayIso)
  if (today === null || !all.trim()) return { entries: [], unclear: [NOT_RECOGNISED] }

  const paragraphs = all.split(/\n\s*\n/).filter((p) => p.trim())
  const blocks = paragraphs.length > 1 && paragraphs.every((p) => eventOf(p, roomNames) !== null) ? paragraphs : [all]

  const entries: IntakeEntry[] = []
  const unclear: string[] = []
  for (const block of blocks.slice(0, MAX_INTAKE_ENTRIES)) {
    const action = eventOf(block, roomNames)
    const read: BlockRead =
      action === 'checkin'
        ? readCheckIn(block, today, roomNames)
        : action === 'checkout'
          ? readCheckOut(block, today, roomNames)
          : action === 'expense'
            ? readExpense(block, today)
            : { entry: null, unclear: [action === 'both' ? 'Ada check-in dan check-out sekaligus. Tempel satu kejadian setiap kali.' : NOT_RECOGNISED] }
    if (read.entry) entries.push(read.entry)
    unclear.push(...read.unclear)
  }
  if (blocks.length > MAX_INTAKE_ENTRIES) unclear.push(`Hanya ${MAX_INTAKE_ENTRIES} kejadian pertama yang dibaca`)
  return { entries, unclear }
}

// ---------- a follow-up in the chat ----------

/** words that may stand around a short answer without changing it */
const FOLLOW_UP_FILLER_RE =
  /\b(?:bayar|byr|dibayar|membayar|pakai|pake|pk|via|lewat|secara|uang|sewa|harga|total|nya|nye|ya|iya|yah|bu|ibu|pak|bapak|kak|sudah|udah|udh|sdh|dah|lunas|hari ini|tadi|barusan)\b/g
const METHOD_WORDS_RE = /\b(?:cash|cas|tunai|kontan|transfer|trf|tfr|tf|qris)\b/g

/** a message that ends in a question mark (perhaps with an emoji after it) */
const ASKS_RE = /\?[^a-z0-9?]*$/
export const QUESTION_REPLY = 'Ini terbaca sebagai pertanyaan, jadi isiannya tidak diubah. Tulis tanpa tanda tanya bila itu yang harus dicatat.'

interface FollowUp {
  method: IntakeMethod | null
  room: string | null
  amount: number | null
  deposit: number | null
  /** the sum was called a payment ('bayar 100rb') */
  paid?: boolean
  /** nothing but 'sudah lunas' / 'sudah transfer': the rent has been received */
  affirmed?: boolean
  /** a sum said to have been handed over: '250rb cash', 'sudah bayar 250rb' */
  received?: boolean
  /** a sum with 'lunas' */
  paidOff?: boolean
}

/**
 * A message that only answers a question about the draft: a payment method, a room of the list, a sum, or those
 * together. Anything else in it gives null (it is then read as a message of its own).
 */
function readFollowUp(all: string, roomNames: string[], roomMissing: boolean): FollowUp | null {
  let rest = all.replace(/\n/g, ' ').replace(/[.!?;:,]+(?=\s|$)/g, ' ')
  const method = readMethod(rest)
  if (method) rest = rest.replace(METHOD_WORDS_RE, ' ')

  let room: string | null = null
  const prefixed = /\b(?:(?:kamar|kmr|kamr|kmar|km|room)(?![a-z])[\s.:#]*(?:(?:nomor|no)(?![a-z])[\s.:#]*)?)([a-z]{0,3}[\s.-]?\d{1,3}\s?[a-z]?)(?![a-z0-9])/.exec(rest)
  if (prefixed) {
    room = matchRoomName(prefixed[1], roomNames)
    if (!room) return null
    rest = rest.replace(prefixed[0], ' ')
  } else {
    // without "kamar": letters and digits ('15a'), or digits alone only while a room is being asked for
    const bare = rest.replace(FOLLOW_UP_FILLER_RE, ' ').trim()
    const hit = /[a-z]/.test(bare) || roomMissing ? matchRoomName(bare, roomNames) : null
    if (hit) return { method, room: hit, amount: null, deposit: null }
  }

  let amount: number | null = null
  let deposit: number | null = null
  const forDeposit = new RegExp(`\\b${DEPOSIT_WORD}`).test(rest)
  if (forDeposit) rest = rest.replace(new RegExp(`\\b${DEPOSIT_WORD}`, 'g'), ' ')
  const sums = [...rest.matchAll(new RegExp(MONEY, 'g'))]
  if (sums.length === 1) {
    const [written, num, unit] = sums[0]
    // a bare '3' is more likely a number of nights than Rp 3.000
    const value = unit || num.replace(/[.,]/g, '').length >= 3 ? toRupiah(num, unit) : null
    if (value !== null) {
      if (forDeposit) deposit = value
      else amount = value
      rest = rest.replace(written, ' ')
    }
  }
  if (forDeposit && deposit === null) return null
  if (rest.replace(FOLLOW_UP_FILLER_RE, ' ').replace(/[\s=+-]+/g, '') !== '') return null
  const paid = /\b(?:bayar|byr|dibayar|membayar)\b/.test(all)
  const affirmed = !forDeposit && amount === null && (PAID_OFF_RE.test(all) || DONE_PAY_RE.test(all))
  const paidOff = amount !== null && PAID_OFF_RE.test(all)
  const received = amount !== null && (paid || paidOff || method !== null || DONE_PAY_RE.test(all))
  return method || room || amount !== null || deposit !== null || affirmed ? { method, room, amount, deposit, paid, affirmed, received, paidOff } : null
}

const SILENT_WARNINGS: readonly string[] = [NOT_AFFIRMED_WARNING, PAID_NO_PRICE_WARNING, DEPOSIT_ONLY_WARNING]
/** lines that do not say the money has not come: a later 'sudah lunas' may still settle the rent */
const asideFromMoney = (w: string) => w === DEPOSIT_UNPAID_WARNING || w === NO_CHECK_IN_WORD_WARNING || w.startsWith(UNUSED_LINE) || w.startsWith('Disebut "')
/** the draft only lacked a word that the money had come, or the price: nothing in it says it has not */
const onlySilent = (e: IntakeCheckIn) => e.paid_amount === 0 && (e.warnings ?? []).every((w) => SILENT_WARNINGS.includes(w) || asideFromMoney(w))
/** a line saying that the rent is not, or only partly, recorded as received (the Edge Function's own line too) */
const aboutUnpaidRent = (line: string) =>
  SILENT_WARNINGS.includes(line) || line === UNPAID_WARNING || line === RENT_BY_RATE_WARNING || line.startsWith(PARTIAL_LINE) || line.startsWith(DOUBT_LINE) || line.startsWith('Disebut belum dibayar atau jumlahnya belum jelas')

/** the first entry that lacks the value, else the only one that has such a field at all */
function target<T extends IntakeEntry>(entries: T[], lacks: (e: T) => boolean): T | null {
  return entries.find(lacks) ?? (entries.length === 1 ? entries[0] : null)
}

const sumLacking = (e: IntakeEntry) => (e.kind === 'checkin' ? e.rent_total === null : e.kind === 'expense' && e.amount === null)

/** the draft with the answer filled in. A sum already written is never replaced: that is corrected in the form. */
function applyFollowUp(draft: IntakeEntry[], answer: FollowUp): { entries: IntakeEntry[]; unclear: string[] } {
  const entries = draft.map((e) => ({ ...e }))
  const notes: string[] = []
  const elsewhere = (what: string) => notes.push(`${what} belum dipasang. Isi atau ubah di formulirnya.`)
  if (answer.room) {
    const entry = target(
      entries.filter((e) => e.kind !== 'expense'),
      (e) => !e.room,
    )
    if (entry) entry.room = answer.room
    else elsewhere('Kamar')
  }
  if (answer.method) {
    const entry = target(
      entries.filter((e) => e.kind !== 'checkout'),
      (e) => !e.method,
    )
    if (entry) entry.method = answer.method
    else elsewhere('Cara bayar')
  }
  const checkIns = entries.filter((e): e is IntakeCheckIn => e.kind === 'checkin')
  const [only] = checkIns
  // '300rb lunas' after 'dp 100rb': the rest or the whole? The rent and the DP stay as they are.
  const lacking = entries.find(sumLacking)
  const paidOff = lacking ?? (checkIns.length === 1 ? only : undefined)
  const withDp = answer.paidOff && answer.amount !== null && paidOff?.kind === 'checkin' && (paidOff.paid_amount ?? 0) > 0 && answer.amount !== paidOff.rent_total
  if (withDp) paidOff.warnings = [...new Set([...(paidOff.warnings ?? []), PAID_OFF_AFTER_DP_WARNING])]
  const paidInFull = (entry: IntakeCheckIn) => {
    entry.paid_amount = null
    const lines = (entry.warnings ?? []).filter((w) => !aboutUnpaidRent(w))
    if (lines.length > 0) entry.warnings = lines
    else delete entry.warnings
  }
  if (answer.affirmed) {
    if (checkIns.length === 1 && only.rent_total !== null && onlySilent(only)) paidInFull(only)
    else if (checkIns.some((e) => e.paid_amount !== null)) elsewhere('Pembayaran')
  }
  if (answer.amount !== null && !withDp) {
    const entry = lacking
    if (entry?.kind === 'checkin') {
      // the draft may have said 'lunas' and only lacked the price
      const lacksPrice = (entry.warnings ?? []).includes(PAID_NO_PRICE_WARNING)
      entry.rent_total = answer.amount
      // 'belum bayar' said before gives way to 'lunas' alone
      if (entry.paid_amount !== null && (answer.paidOff || (onlySilent(entry) && (answer.received || lacksPrice)))) paidInFull(entry)
      else if (entry.paid_amount !== null) entry.warnings = entry.warnings?.filter((w) => w !== RENT_BY_RATE_WARNING)
    } else if (entry?.kind === 'expense') entry.amount = answer.amount
    // 'bayar 700rb' against a rent of 700rb that nothing had called paid
    else if (checkIns.length === 1 && answer.amount === only.rent_total && only.paid_amount !== null && (answer.paidOff || (answer.received && onlySilent(only)))) paidInFull(only)
    // 'bayar 500rb' against a rent of 700rb: part of it was paid
    else if (answer.paid && checkIns.length === 1 && !only.paid_amount && only.rent_total !== null && answer.amount < only.rent_total) {
      only.paid_amount = answer.amount
      if ((only.deposit ?? 0) > 0) only.deposit_unpaid = true
      const lines = (only.warnings ?? []).filter((w) => !SILENT_WARNINGS.includes(w))
      only.warnings = [...new Set([...lines, dpWarning(answer.amount), ...(only.deposit_unpaid ? [DEPOSIT_UNPAID_WARNING] : [])])]
    } else elsewhere('Jumlah uang')
  }
  if (answer.deposit !== null) {
    const entry = entries.find((e): e is IntakeCheckIn => e.kind === 'checkin' && e.deposit === null)
    if (entry) {
      entry.deposit = answer.deposit
      // beside a part payment, nothing says the deposit came with it
      if (entry.paid_amount !== null && answer.deposit > 0) {
        entry.deposit_unpaid = true
        entry.warnings = [...new Set([...(entry.warnings ?? []), DEPOSIT_UNPAID_WARNING])]
      }
    } else elsewhere('Deposit')
  }
  return { entries, unclear: [...notes, ...entries.flatMap((e) => missingLines(e, 'Kamar tidak disebut'))] }
}

/**
 * A follow-up about what has or has not been paid ('belum bayar', 'dp 100rb', 'kurang 200rb', 'deposit belum') put into
 * the draft's check-in; null when the message says nothing of the kind.
 */
function followUpPayment(draft: IntakeEntry[], all: string, roomNames: string[]): { entries: IntakeEntry[]; unclear: string[] } | null {
  const scan = scanMoney(all)
  const doubts = doubtsOf(scan)
  const rentPart = scan.unpaid || scan.partial || doubts.rent.length > 0
  const depositDoubt = scan.depositUnpaid || doubts.deposit
  if (!rentPart && !depositDoubt && !scan.noDeposit) return null
  const entries = draft.map((e) => ({ ...e }))
  const room = readRoom(all, roomNames).room
  const checkIns = entries.filter((e): e is IntakeCheckIn => e.kind === 'checkin')
  const named = room ? checkIns.filter((e) => e.room === room) : []
  const targets = named.length > 0 ? named : checkIns
  if (targets.length === 0) return null
  // which guest is meant is not said: nothing is taken as paid for any of them
  if (targets.length > 1) {
    for (const e of targets) {
      if (rentPart) e.paid_amount = 0
      if ((e.deposit ?? 0) > 0) e.deposit_unpaid = true
      e.warnings = [...new Set([...(e.warnings ?? []), PAID_UNCLEAR_WARNING, ...(doubts.rent.length > 0 ? [doubtWarning(doubts.rent.map((d) => d.word))] : [])])]
    }
  } else {
    const [e] = targets
    const money = settleMoney(scan, { period: e.period_type, quantity: e.quantity, rent: e.rent_total, deposit: e.deposit })
    e.room ??= room
    e.method ??= money.method ?? readMethod(all)
    e.rent_total ??= money.rent
    if (rentPart) e.paid_amount = money.paid ?? 0
    if (scan.noDeposit || e.deposit === null) e.deposit = money.deposit
    if ((e.deposit ?? 0) > 0 && (depositDoubt || (rentPart && !scan.depositReceived))) e.deposit_unpaid = true
    else if (e.deposit === 0) delete e.deposit_unpaid
    const warnings = [...new Set([...(rentPart ? [] : (e.warnings ?? [])), ...money.warnings, ...(e.deposit_unpaid ? [DEPOSIT_UNPAID_WARNING] : [])])]
    if (warnings.length > 0) e.warnings = warnings
    else delete e.warnings
  }
  return { entries, unclear: entries.flatMap((e) => missingLines(e, 'Kamar tidak disebut')) }
}

/** the same event, perhaps with more filled in: nothing it already says about who and when has become something else */
export function continuesEntry(before: IntakeEntry, after: IntakeEntry): boolean {
  const kept = (a: unknown, b: unknown) => a === null || a === b
  if (before.kind === 'checkin') {
    return after.kind === 'checkin' && kept(before.room, after.room) && kept(before.tenant_name?.toLowerCase() ?? null, after.tenant_name?.toLowerCase() ?? null) && kept(before.start_date, after.start_date)
  }
  if (before.kind === 'checkout') return after.kind === 'checkout' && kept(before.room, after.room) && kept(before.tenant_name, after.tenant_name)
  return after.kind === 'expense' && kept(before.amount, after.amount) && kept(before.description, after.description)
}

/** the same guest's check-in, also when the newer reading leaves out what the older one said */
function sameGuest(before: IntakeEntry, after: IntakeEntry): boolean {
  if (before.kind !== 'checkin' || after.kind !== 'checkin') return false
  const room = [before.room, after.room]
  const name = [before.tenant_name?.toLowerCase() ?? null, after.tenant_name?.toLowerCase() ?? null]
  const agrees = ([a, b]: (string | null)[]) => a === null || b === null || a === b
  const shared = ([a, b]: (string | null)[]) => a !== null && a === b
  return agrees(room) && agrees(name) && (shared(room) || shared(name) || (before.room === null && before.tenant_name === null))
}

/** the message itself says the rent has been paid: 'lunas', 'sudah transfer', with nothing that casts doubt */
function saysPaid(scan: MoneyScan): boolean {
  return (scan.paidOff || scan.donePay) && !scan.unpaid && !scan.partial && doubtsOf(scan).rent.length === 0
}

/** a check-in said again without saying the rent is paid keeps what the draft knew was not paid */
function keepUnpaid(before: IntakeEntry | undefined, after: IntakeEntry, scan: MoneyScan): IntakeEntry {
  if (before?.kind !== 'checkin' || after.kind !== 'checkin' || !sameGuest(before, after) || saysPaid(scan)) return after
  if (before.paid_amount === null && !before.deposit_unpaid) return after
  // a part payment is not lost because the new message is silent about money
  const silent = !scan.unpaid && !scan.partial && doubtsOf(scan).rent.length === 0
  const keepPart = before.paid_amount !== null && (after.paid_amount === null || (before.paid_amount > 0 && after.paid_amount === 0 && silent))
  const keepDeposit = before.deposit_unpaid === true && (after.deposit ?? 0) > 0
  if (!keepPart && !keepDeposit) return after
  const warnings = [...new Set([...(before.warnings ?? []), ...(after.warnings ?? [])])]
  return {
    ...after,
    ...(keepPart ? { paid_amount: before.paid_amount } : {}),
    ...(keepDeposit ? { deposit_unpaid: true as const } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  }
}

interface Mention {
  start: number
  end: number
}

const escaped = (words: string) => words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** where the text names the guest of a check-in (the room as written, the name), first to last; null when it does not */
function mentionOf(text: string, e: IntakeCheckIn): Mention | null {
  const found: RegExpExecArray[] = []
  const look = (pattern: string) => {
    const m = new RegExp(pattern).exec(text)
    if (m) found.push(m)
  }
  const code = e.room?.toLowerCase().replace(/[^a-z0-9]/g, '') ?? ''
  if (code) {
    // digits alone ('12') are only a room after 'kamar'
    const prefix = /[a-z]/.test(code) ? '(?<![a-z0-9])' : '\\b(?:kamar|kmr|km|room|no|nomor)\\.?\\s*'
    // 'A15' is also written '15a'
    const parts = /^([a-z]+)0*(\d+)$/.exec(code) ?? /^0*(\d+)([a-z]+)$/.exec(code)
    const [letters, digits] = parts ? (/\d/.test(parts[1]) ? [parts[2], parts[1]] : [parts[1], parts[2]]) : []
    const forms = parts ? [`${letters}[\\s.-]?0*${digits}`, `0*${digits}\\s?${letters}`] : [[...code].join('[\\s.-]?')]
    look(`${prefix}(?:${forms.join('|')})(?![a-z0-9])`)
  }
  const name = e.tenant_name?.toLowerCase()
  if (name) look(`(?<![a-z])${escaped(name)}(?:nya)?(?![a-z])`)
  return found.length > 0 ? { start: Math.min(...found.map((m) => m.index)), end: Math.max(...found.map((m) => m.index + m[0].length)) } : null
}

/** a sum, a pay word or a doubt: the words that must not end up with the wrong guest */
const MONEY_SAID_RE = new RegExp(`\\d\\s*(?:rb|ribu|k|jt|juta)(?![a-z])|\\d{1,3}(?:[.,]\\d{3})+|\\b(?:lunas|cash|cas|tunai|kontan|qris)\\b|(?<![a-z])${PAY_VERB}(?![a-z])`)
const speaksOfMoney = (text: string) => MONEY_SAID_RE.test(text) || findPaymentDoubts(text).length > 0

/** paragraphs, then lines, then clauses: the ways a message sets its guests apart, the clearest first */
const PART_BREAKS: readonly RegExp[] = [/\n\n/, /\n/, /;|,(?!\d)|(?<!\d),|:(?=\s*(?:kamar|kmr|km|room)(?![a-z]))/, /\s(?:dan|sama|&|\+)\s+(?=(?:kamar|kmr|km|room)(?![a-z]))/]

/** the part of the message that speaks of each check-in; null when it cannot be split between them */
function messageParts(all: string, checkIns: readonly IntakeCheckIn[]): string[] | null {
  if (checkIns.length <= 1) return checkIns.map(() => all)
  // 'semua belum bayar' speaks of them all
  if (/\b(?:semua(?:nya)?|keduanya|dua[\s-]*duanya|masing[\s-]*masing)\b/.test(all)) return null
  if (checkIns.some((e) => mentionOf(all, e) === null)) return null

  const parts = checkIns.map((): string[] => [])
  /** what stands before the first guest is named */
  const head: string[] = []
  let last: number | null = null
  const give = (i: number, text: string) => {
    if (last === null) parts[i].push(...head)
    parts[i].push(text)
    last = i
  }

  /** one clause that names several guests: cut at each of them; false when it says one thing of them together */
  const cutClause = (text: string, named: { i: number; at: Mention }[]): boolean => {
    named.sort((a, b) => a.at.start - b.at.start)
    for (let n = 1; n < named.length; n++) {
      const between = named[n].at.start - named[n - 1].at.end
      // 'kamar 1a dan 3b', 'imran sama sari'
      if (between <= 0 || /^\s*(?:(?:dan|sama|&|\+|\/|-|di|kamar|kmr|km|room)\s*)*$/.test(text.slice(named[n - 1].at.end, named[n].at.start))) return false
    }
    // 'lunas 250rb kamar 1a belum bayar 300rb kamar 3b': the money stands before its room
    const roomLast = speaksOfMoney(text.slice(0, named[0].at.start))
    named.forEach(({ i, at }, n) => {
      const from = n === 0 ? 0 : roomLast ? named[n - 1].at.end : at.start
      const to = n === named.length - 1 ? text.length : roomLast ? at.end : named[n + 1].at.start
      give(i, text.slice(from, to))
    })
    return true
  }

  const place = (text: string, level: number): boolean => {
    const units = text.split(PART_BREAKS[level])
    const named = units.map((unit) => checkIns.flatMap((e, i) => {
      const at = mentionOf(unit, e)
      return at ? [{ i, at }] : []
    }))
    // 'kamar 1a dan kamar 3b 500rb lunas': what follows is said of both
    if (level === PART_BREAKS.length - 1 && units.some((unit, n) => n < units.length - 1 && named[n].length > 0 && !speaksOfMoney(unit))) return false
    return units.every((unit, n) => {
      if (named[n].length === 1) give(named[n][0].i, unit)
      else if (named[n].length > 1) return level + 1 < PART_BREAKS.length ? place(unit, level + 1) : cutClause(unit, named[n])
      else if (last === null) head.push(unit)
      else parts[last].push(unit)
      return true
    })
  }
  if (!place(all, 0)) return null
  // a doubt before the first guest is named may be about any of them; an affirmation counts for the first alone
  const doubt = head.join('\n')
  const first = parts.findIndex((p) => head.length > 0 && p[0] === head[0])
  if (head.length > 0 && findPaymentDoubts(doubt).length > 0) parts.forEach((p, i) => i !== first && p.unshift(doubt))
  return parts.map((p) => p.join('\n'))
}

const ID_HELD_WARNING = 'Disebut jaminan KTP atau kartu: itu bukan deposit uang.'
/** any word at all that money has been handed over: the least an unsplittable message must say */
const RECEIPT_WORD_RE = new RegExp(`\\b(?:lunas|cash|cas|tunai|kontan|transfer|trf|tfr|tf|qris)\\b|(?<![a-z])${PAID_WORD}(?![a-z])`)

/** a sum said to be for each room */
const EACH_RE = /\bmasing|\b(?:per|(?:se)?tiap|satu)\s*(?:kamar|kmr|orang)(?![a-z])|\bsekamar(?![a-z])|@/
const unplacedWarning = (sums: readonly number[]) => `Ada jumlah uang yang tidak jelas untuk kamar yang mana (${[...new Set(sums)].map(rupiah).join(', ')}): tidak ada pembayaran sewa yang disimpan. Isi sendiri.`
const sumsBesideDeposit = (scan: MoneyScan) => scan.figures.filter((f) => f.role !== 'deposit').map((f) => f.written)

interface GuardContext {
  /** the words about this check-in; all of the message when it could not be split */
  part: string
  split: boolean
  /** the same guest in the draft, already held to the rule */
  before: IntakeCheckIn | undefined
  /** the sum recorded for this check-in is written once and claimed for several */
  shared: boolean
  /** the message is about check-ins only, so a word that nothing was made of is about one of them */
  alone: boolean
  today: number | null
  /** rooms named beside the message's own ('sebelah kamar 200') */
  asides: readonly string[]
}

/** One check-in of an AI reading held to the money rule against the words about it. */
function guardCheckIn(e: IntakeCheckIn, { part, split: whole, before, shared, alone, today, asides }: GuardContext): { entry: IntakeCheckIn; added: string[]; settled: boolean } {
  const scan = scanMoney(part, today === null ? undefined : paidDayOf(part, today, e.start_date === null ? undefined : parseIso(e.start_date)))
  const doubts = doubtsOf(scan)
  let rent = e.rent_total
  // 'sebelah kamar 200' is no rent of 200.000
  const roomAsRent = rent !== null && asides.some((w) => rent === Number(/\d+/.exec(w)?.[0]) * 1_000) && !scan.figures.some((f) => f.value === rent || f.written === rent)
  if (roomAsRent) rent = null
  const money = settleMoney(scan, { period: e.period_type, quantity: e.quantity, rent, deposit: e.deposit })
  const notPaid = scan.unpaid || scan.partial || doubts.rent.length > 0
  // what the draft was told is unpaid, or paid in part, gives way to 'lunas' or 'sudah bayar' alone
  const saidUnpaid = before !== undefined && before.paid_amount !== null && !onlySilent(before) && !scan.paidOff && !scan.donePay
  const affirmsFull =
    !saidUnpaid &&
    (whole ? money.paid === null && (rent === null || money.rent === null || money.rent >= rent) : !notPaid && !shared && RECEIPT_WORD_RE.test(scan.signalText))
  /** the part the message itself states */
  let stated = 0
  if (whole && money.paid !== null) stated = money.paid
  else if (whole && money.rent !== null && rent !== null && money.rent < rent) stated = money.rent
  if (rent !== null && stated >= rent) stated = 0

  let paid = e.paid_amount
  const claimsFull = paid === null || (rent !== null && paid >= rent)
  const kept = before && !notPaid ? before.paid_amount : undefined
  const knownPaid = kept === null && before?.rent_total === rent && rent !== null
  /** the answer to what the draft still lacked: the price after 'lunas', or 'lunas' / 'cash' with the price */
  const completes =
    whole && before !== undefined && rent !== null && !notPaid && money.rent === rent && onlySilent(before) && (money.paid === null || (before.rent_total === null && (before.warnings ?? []).includes(PAID_NO_PRICE_WARNING)))
  if (completes && (claimsFull || paid === 0)) paid = null
  else if (claimsFull) {
    if (affirmsFull || knownPaid) paid = null
    else paid = kept !== undefined && kept !== null && kept > 0 ? kept : stated
  } else if (paid === 0) {
    if (kept !== undefined && kept !== null) paid = kept
  } else if (paid !== null && paid !== before?.paid_amount) {
    // a part the message does not state is not received
    if (whole && money.paid !== null) paid = Math.min(paid, money.paid)
    else if (shared) paid = 0
  }
  // no rent, so nothing is paid in full: the sum the message says was paid is the rent when nothing else could be, else a part
  if (rent === null && paid === null) {
    const said = whole && !notPaid && money.paid === null ? money.rent : null
    if (said !== null && scan.figures.length === 1 && scan.extras.length === 0 && !e.warnings?.length) rent = said
    else paid = said ?? 0
  }
  /** a rent the message has now settled: the lines that said it was not paid are spent */
  const settled = () => paid === null && e.paid_amount !== null

  // '300rb lunas' after 'dp 100rb': the rest or the whole? The rent and the DP of the draft stay.
  const paidOffSums = sumsBesideDeposit(scan)
  const withDp = before !== undefined && (before.paid_amount ?? 0) > 0 && scan.paidOff && actionOf(part) !== 'checkin' && paidOffSums.length > 0 && !paidOffSums.includes(before.rent_total ?? -1)
  if (withDp) {
    rent = before.rent_total
    paid = before.paid_amount
  }

  const added: string[] = []
  if (withDp) added.push(PAID_OFF_AFTER_DP_WARNING)
  if (roomAsRent) added.push(asideWarning(asides))
  const unused = [...scan.quoted, ...(alone && (before === undefined || speaksOfMoney(part)) ? unusedWords(part, scan, e.tenant_name) : [])]
  if (unused.length > 0) added.push(unusedWarning(unused))
  if (paid !== null && paid !== e.paid_amount) {
    const loose = whole ? [] : sumsBesideDeposit(scan)
    if (paid > 0) added.push(dpWarning(paid))
    else if (scan.unpaid) added.push(UNPAID_WARNING)
    else if (notPaid) added.push(PAID_UNCLEAR_WARNING)
    else if (loose.length > 0 && (rent === null || shared)) added.push(unplacedWarning(loose))
    else if (whole && money.depositOnly) added.push(DEPOSIT_ONLY_WARNING)
    else added.push(rent === null && RECEIPT_WORD_RE.test(scan.signalText) ? PAID_NO_PRICE_WARNING : NOT_AFFIRMED_WARNING)
  }
  if (paid !== null && paid > 0 && rent === null) added.push(RENT_BY_RATE_WARNING)
  if (paid !== null && doubts.rent.length > 0) added.push(doubtWarning(doubts.rent.map((d) => d.word)))

  const entry: IntakeCheckIn = { ...e, rent_total: rent, paid_amount: paid }
  const own = (e.warnings ?? []).filter((w) => !settled() || !aboutUnpaidRent(w))
  if (own.length > 0) entry.warnings = own
  else delete entry.warnings
  // an identity card held, and no money deposit named beside it: the model's deposit is the card's neighbour
  if (scan.idHeld && !scan.figures.some((f) => f.role === 'deposit') && (e.deposit ?? 0) > 0 && before?.deposit !== e.deposit) {
    entry.deposit = null
    delete entry.deposit_unpaid
    added.push(ID_HELD_WARNING)
  } else if ((e.deposit ?? 0) > 0) {
    const doubted = doubts.deposit || scan.depositUnpaid
    const known = before !== undefined && before.deposit === e.deposit && !before.deposit_unpaid && !doubted && !notPaid
    const said = new RegExp(`\\b${DEPOSIT_WORD}`).test(part) && !doubted && (!whole || (!money.depositUnpaid && money.deposit === e.deposit))
    if (e.deposit_unpaid || (paid !== null && !(whole && money.depositOnly)) || !(known || said)) {
      entry.deposit_unpaid = true
      added.push(DEPOSIT_UNPAID_WARNING)
    }
  }
  if (added.length > 0) entry.warnings = [...new Set([...own, ...added])]
  return { entry, added, settled: settled() }
}

/**
 * The server's reading held to the same money rule as the rules reader: a check-in is paid in full, and its deposit
 * received, only when its own words affirm it (or the draft already knew). Otherwise only a part the message states.
 */
export function guardPayments<T extends Pick<IntakeResult, 'entries' | 'unclear'>>(result: T, text: string, draft: IntakeEntry[] = [], todayIso?: string): T {
  const message = tidyMessage(text)
  const today = todayIso ? parseIso(todayIso) : null
  // a question about the draft changes nothing of its money
  const asks = draft.length > 0 && ASKS_RE.test(message) && actionOf(message) === null
  const checkIns = result.entries.filter((e): e is IntakeCheckIn => e.kind === 'checkin')
  const rooms = checkIns.flatMap((e) => (e.room !== null && mentionOf(message, e) ? [e.room] : []))
  // 'kamar 300' beside the room of the reading is a price here too
  const { text: all, rooms: asides } = rooms.length > 0 ? readAsides(message, rooms) : { text: message, rooms: [] }
  const alone = checkIns.length === result.entries.length
  const parts = messageParts(all, checkIns)
  // '550rb' written once for two rooms is not 550rb for each, unless the message says so
  const written = parts || EACH_RE.test(all) ? [] : sumsBesideDeposit(scanMoney(all))
  const sumOf = (e: IntakeCheckIn) => e.paid_amount || e.rent_total
  const isShared = (e: IntakeCheckIn) => {
    const times = written.filter((sum) => sum === sumOf(e)).length
    return times > 0 && checkIns.filter((other) => sumOf(other) === sumOf(e)).length > times
  }
  const added: string[] = []
  let settled = false
  const entries = result.entries.map((e) => {
    if (e.kind !== 'checkin') return e
    const before = draft.find((d): d is IntakeCheckIn => d.kind === 'checkin' && sameGuest(d, e))
    if (asks && before) {
      const { rent_total, paid_amount, deposit, deposit_unpaid, warnings } = before
      const { deposit_unpaid: _unpaid, warnings: _warnings, ...rest } = e
      return { ...rest, rent_total, paid_amount, deposit, ...(deposit_unpaid ? { deposit_unpaid } : {}), ...(warnings ? { warnings } : {}) }
    }
    const read = guardCheckIn(e, { part: parts ? parts[checkIns.indexOf(e)] : all, split: parts !== null, before, shared: isShared(e), alone, today, asides })
    added.push(...read.added)
    settled ||= read.settled && checkIns.length === 1
    return read.entry
  })
  return { ...result, entries, unclear: [...new Set([...result.unclear.filter((line) => !settled || !aboutUnpaidRent(line)), ...added])] }
}

/** a newly read event that says again what a draft entry says: it takes that entry's place */
function sameEvent(a: IntakeEntry, b: IntakeEntry): boolean {
  if (a.kind === 'expense') return b.kind === 'expense' && a.amount === b.amount && a.description === b.description && a.date === b.date
  return b.kind === a.kind && a.room !== null && a.room === b.room
}

/**
 * A modest reading without AI. It recognises one check-in, check-out or expense (several only when each is its own
 * paragraph); what it cannot place stays null with a line in `unclear`, and a message it does not recognise gives no
 * entry at all. With a `draft` (the chat's unsaved entries) the result is the state after this message: a short answer
 * (method, room, sum) is filled into the draft, a new event is added to it, anything else leaves it as it was.
 */
export function parseIntakeByRules(text: string, opts: { today: string; roomNames: string[]; draft?: IntakeEntry[] }): IntakeResult {
  const result = (entries: IntakeEntry[], unclear: string[], reply?: string): IntakeResult => {
    const out = { entries, unclear: [...new Set(unclear)], notes: '', engine: 'rules' as const }
    return { ...out, reply: reply ?? composeReply(out) }
  }
  const draft = (opts.draft ?? []).slice(0, MAX_INTAKE_ENTRIES)
  const all = tidyMessage(text)
  // 'kamar 15a 1 malam 250rb belum bayar' beside a draft of another room is a new guest, not an answer about that one
  const newGuest = () => eventOf(all, opts.roomNames) === 'checkin' && draft.every((e) => e.kind === 'expense' || (e.room !== null && e.room !== readRoom(all, opts.roomNames).room))
  if (draft.length > 0 && parseIso(opts.today) !== null && actionOf(all) === null && !newGuest()) {
    if (ASKS_RE.test(all)) return result(draft, draft.flatMap((e) => missingLines(e, 'Kamar tidak disebut')), QUESTION_REPLY)
    const payment = followUpPayment(draft, all, opts.roomNames)
    if (payment) return result(payment.entries, payment.unclear)
    const answer = readFollowUp(all, opts.roomNames, draft.some((e) => e.kind !== 'expense' && !e.room))
    if (answer) {
      const merged = applyFollowUp(draft, answer)
      return result(merged.entries, merged.unclear)
    }
  }
  const read = readMessage(all, opts.today, opts.roomNames)
  if (draft.length === 0) return result(read.entries, read.unclear)
  if (read.entries.length === 0) {
    // nothing new: the draft stays, and the answer says why
    const why = read.unclear[0] === NOT_RECOGNISED ? `Yang ini belum bisa saya baca tanpa AI, isi atau ubah di formulirnya. ${OFF_TOPIC_REPLY}` : read.unclear[0]
    return result(draft, read.unclear, why)
  }
  const entries = [...draft]
  const unclear = [...read.unclear]
  for (const entry of read.entries) {
    const at = entries.findIndex((e) => sameEvent(e, entry))
    if (at >= 0) entries[at] = keepUnpaid(entries[at], entry, scanMoney(all))
    else if (entries.length < MAX_INTAKE_ENTRIES) entries.push(entry)
    else unclear.push(`Hanya ${MAX_INTAKE_ENTRIES} kejadian yang bisa ditampung. Simpan dulu yang sudah ada.`)
  }
  return result(entries, unclear)
}

// ---------- the chat answer ----------

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des']
const shortDay = (iso: string) => `${Number(iso.slice(8, 10))} ${SHORT_MONTHS[Number(iso.slice(5, 7)) - 1]}`
const PERIOD_UNIT = { daily: 'malam', weekly: 'minggu', monthly: 'bulan' } as const
const METHOD_WORD = { cash: 'tunai', transfer: 'transfer' } as const

/** 'check-in kamar A3, Imran, masuk 28 Des, ...': one entry in a few words */
export function entrySummary(e: IntakeEntry): string {
  const parts: (string | false | null)[] =
    e.kind === 'checkin'
      ? [
          `check-in${e.room ? ` kamar ${e.room}` : ''}`,
          e.tenant_name,
          e.start_date && `masuk ${shortDay(e.start_date)}`,
          e.period_type && e.quantity !== null && `${e.quantity} ${PERIOD_UNIT[e.period_type]}`,
          e.rent_total !== null && `sewa ${rupiah(e.rent_total)}`,
          e.paid_amount !== null && (e.paid_amount > 0 ? `DP ${rupiah(e.paid_amount)}` : 'sewa belum dicatat dibayar'),
          ...e.extras.map((x) => `${x.name} ${rupiah(x.amount)}`),
          e.deposit !== null && (e.deposit === 0 ? 'tanpa deposit' : `deposit ${rupiah(e.deposit)}${e.deposit_unpaid ? ' (belum diterima)' : ''}`),
          e.method && METHOD_WORD[e.method],
        ]
      : e.kind === 'checkout'
        ? [
            `check-out${e.room ? ` kamar ${e.room}` : ''}`,
            e.tenant_name,
            e.date && shortDay(e.date),
            e.deposit_returned !== null && (e.deposit_returned ? 'deposit dikembalikan' : 'deposit belum dikembalikan'),
          ]
        : [
            `pengeluaran${e.amount !== null ? ` ${rupiah(e.amount)}` : ''}`,
            e.description,
            e.date && shortDay(e.date),
            e.method && METHOD_WORD[e.method],
          ]
  return parts.filter(Boolean).join(', ')
}

/** a check-in that says something about money received is one that will record a payment */
export const hasPayment = (e: IntakeEntry) => {
  if (e.kind !== 'checkin') return false
  if (e.paid_amount !== null) return e.paid_amount > 0 || takesDeposit(e)
  return (e.rent_total ?? 0) > 0 || takesDeposit(e) || e.method !== null
}

/** one question about the most important thing still missing: room, then dates, then the sum, then the payment method */
function question(entries: IntakeEntry[]): string {
  const of = (e: IntakeEntry) => (entries.length === 1 ? '' : e.kind === 'expense' ? ' untuk pengeluaran' : e.room ? ` untuk kamar ${e.room}` : '')
  const asks: ((e: IntakeEntry) => string | false)[] = [
    (e) => e.kind !== 'expense' && !e.room && `Kamar berapa${e.kind === 'checkin' ? ' yang check-in' : ' yang check-out'}?`,
    (e) => e.kind === 'checkin' && !e.start_date && `Tanggal berapa masuknya${of(e)}?`,
    (e) => e.kind === 'checkin' && (!e.period_type || e.quantity === null) && `Menginap berapa lama${of(e)}?`,
    (e) => e.kind === 'checkout' && !e.date && `Tanggal berapa keluarnya${of(e)}?`,
    (e) => e.kind === 'expense' && !e.date && `Tanggal berapa pengeluarannya?`,
    (e) => e.kind === 'checkin' && e.rent_total === null && `Berapa harga sewanya${of(e)}?`,
    (e) => e.kind === 'expense' && e.amount === null && `Berapa jumlah uangnya${of(e)}?`,
    // only a payment keeps the method (the expense form has no field for it)
    (e) => e.kind === 'checkin' && !e.method && mayPay(e) && `Bayarnya${of(e)} tunai atau transfer?`,
  ]
  for (const ask of asks) {
    for (const entry of entries) {
      const text = ask(entry)
      if (text) return text
    }
  }
  return ''
}

/** The chat answer for a reading: what was read, one question about what is missing, and the proof photo of a payment. */
export function composeReply(result: Pick<IntakeResult, 'entries' | 'unclear'>): string {
  const { entries, unclear } = result
  if (entries.length === 0) return unclear.length > 0 && unclear[0] !== NOT_RECOGNISED ? unclear[0].slice(0, MAX_REPLY_CHARS) : OFF_TOPIC_REPLY
  const ask = [
    question(entries),
    entries.some(hasPayment) ? 'Kirim juga foto bukti bayar: bukti transfer, atau foto uang dengan kertas bertulis CASH, nomor kamar, dan jumlahnya.' : '',
  ]
    .filter(Boolean)
    .join(' ')
  const tail = ask || 'Periksa isiannya, lalu simpan.'
  const read = `Terbaca: ${entries.map(entrySummary).join('; ')}.`
  // the question matters more than the recap: cut the recap when both do not fit
  const room = MAX_REPLY_CHARS - tail.length - 1
  return `${read.length > room ? `${read.slice(0, room - 1)}…` : read}\n${tail}`
}

// ---------- a server reply ----------

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** a chat answer keeps its line breaks */
function cleanReply(v: unknown): string {
  if (typeof v !== 'string') return ''
  return v
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[\n ]*/g, '\n')
    .trim()
    .slice(0, MAX_REPLY_CHARS)
    .trim()
}

function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null
  const t = v.replace(/\s+/g, ' ').trim().slice(0, max).trim()
  return t || null
}

/** non-negative whole rupiah, or null when it is not a number at all or is absurd */
function cleanAmount(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  const amount = Math.max(0, Math.round(v))
  return amount <= MAX_SUM ? amount : null
}

function cleanDate(v: unknown): string | null {
  return typeof v === 'string' && parseIso(v) !== null && v >= '2000-01-01' && v <= '2100-12-31' ? v : null
}

const cleanMethod = (v: unknown): IntakeMethod | null => (v === 'cash' || v === 'transfer' ? v : null)

/**
 * The server's `result` checked and tidied before it reaches a form: malformed entries are dropped, amounts become
 * non-negative safe whole numbers, dates must exist, the room must be one of the list, at most MAX_INTAKE_ENTRIES.
 */
export function normalizeIntakeResult(raw: unknown, opts: { roomNames: string[] }): Omit<IntakeResult, 'engine'> {
  const source = isRecord(raw) ? raw : {}
  const unclear: string[] = Array.isArray(source.unclear)
    ? source.unclear.map((u) => cleanText(u, 200)).filter((u): u is string => u !== null)
    : []
  const added: string[] = []

  const room = (v: unknown): string | null => {
    const written = cleanText(v, 40)
    if (!written) return null
    const match = matchRoomName(written, opts.roomNames)
    if (!match) added.push(`Kamar "${written}" tidak cocok dengan daftar kamar`)
    return match
  }

  const list: unknown[] = Array.isArray(source.entries) ? source.entries : []
  const entries: IntakeEntry[] = []
  let dropped = 0
  for (const e of list) {
    if (!isRecord(e) || (e.kind !== 'checkin' && e.kind !== 'checkout' && e.kind !== 'expense')) {
      dropped += 1
      continue
    }
    if (entries.length >= MAX_INTAKE_ENTRIES) {
      added.push(`Hanya ${MAX_INTAKE_ENTRIES} kejadian pertama yang diambil`)
      break
    }
    if (e.kind === 'checkin') {
      const quantity = typeof e.quantity === 'number' && Number.isInteger(e.quantity) && e.quantity >= 1 && e.quantity <= MAX_QUANTITY ? e.quantity : null
      const extras: IntakeExtra[] = []
      for (const x of Array.isArray(e.extras) ? e.extras : []) {
        if (!isRecord(x) || extras.length >= MAX_EXTRAS) continue
        const name = cleanText(x.name, MAX_NAME_CHARS)
        const amount = cleanAmount(x.amount)
        if (name && amount !== null) extras.push({ name, amount })
      }
      const warnings = (Array.isArray(e.warnings) ? e.warnings : [])
        .map((w) => cleanText(w, 200))
        .filter((w): w is string => w !== null)
        .slice(0, MAX_EXTRAS)
      entries.push({
        kind: 'checkin',
        room: room(e.room),
        tenant_name: cleanText(e.tenant_name, MAX_NAME_CHARS),
        start_date: cleanDate(e.start_date),
        period_type: e.period_type === 'daily' || e.period_type === 'weekly' || e.period_type === 'monthly' ? e.period_type : null,
        quantity,
        // a rent of 0 is a rent that was not stated
        rent_total: cleanAmount(e.rent_total) || null,
        // an absurd payment is no payment (null would mean: paid in full)
        paid_amount: typeof e.paid_amount === 'number' && e.paid_amount > MAX_SUM ? 0 : cleanAmount(e.paid_amount),
        deposit: cleanAmount(e.deposit),
        ...(e.deposit_unpaid === true ? { deposit_unpaid: true as const } : {}),
        method: cleanMethod(e.method),
        extras,
        ...(warnings.length > 0 ? { warnings } : {}),
      })
    } else if (e.kind === 'checkout') {
      entries.push({
        kind: 'checkout',
        room: room(e.room),
        tenant_name: cleanText(e.tenant_name, MAX_NAME_CHARS),
        date: cleanDate(e.date),
        deposit_returned: typeof e.deposit_returned === 'boolean' ? e.deposit_returned : null,
      })
    } else {
      entries.push({
        kind: 'expense',
        date: cleanDate(e.date),
        amount: cleanAmount(e.amount),
        description: cleanText(e.description, MAX_DESCRIPTION_CHARS),
        method: cleanMethod(e.method),
      })
    }
  }
  if (dropped > 0) added.push('Sebagian balasan server tidak dapat dibaca. Periksa lagi pesannya.')
  return {
    entries,
    // the app's own lines first: they survive the cap
    unclear: [...new Set([...added, ...unclear])].slice(0, MAX_UNCLEAR),
    notes: cleanText(source.notes, MAX_NOTES_CHARS) ?? '',
    reply: cleanReply(source.reply),
  }
}
