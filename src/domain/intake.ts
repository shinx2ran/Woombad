/**
 * Pesan bibi -> isian form: what the housekeeper reports in WhatsApp (loose Indonesian / Pontianak Malay) turned into
 * entries a person checks before anything is saved. The contract is shared by the parse-intake Edge Function's reply
 * (checked here by normalizeIntakeResult) and by the on-device heuristic reader (parseIntakeByRules: Mode Demo, or the
 * server cannot be reached). Pure functions, no I/O.
 */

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
  /** what was received of the rent: null = as the rent (paid), 0 = nothing (or how much is not clear), else that part */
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

/** rupiah, or null when the number cannot be read safely. A bare number under 10.000 means thousands. */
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
  return Number.isSafeInteger(value) && value >= 0 ? value : null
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
// The rule (SPEC 7.36): a form is never pre-filled with a figure the message does not clearly state, and nothing the
// message calls partly paid or unpaid is pre-filled as paid. In doubt a figure is left out and a warning says why.

const NEG = '(?:tidak|tdk|gak|ga|gk|nggak|ngga|enggak|engga)'
const NOT_YET = '(?:belum|blm|belom|blom|blum)'
const DONE = '(?:sudah|udah|udh|sdh|dah)'
/** digits of a sum right after */
const AMOUNT_NEXT = '\\s*(?:(?:sebesar|sejumlah|sudah|udah|udh|sdh|=|:)\\s*)*(?:rp\\.?\\s*)?\\d'
const amountNext = (rest: string) => new RegExp(`^${AMOUNT_NEXT}`).test(rest)

// 'tanpa deposit', 'deposit tidak ada': there is none, and no number around it is one
const NO_DEPOSIT_RE = new RegExp(
  `\\b(?:tanpa|no|${NEG}\\s+(?:pakai|pake|ada))\\s+(?:uang\\s+)?${DEPOSIT_WORD}|\\b${DEPOSIT_WORD}\\s*[:=]?\\s*${NEG}\\s+(?:ada|pakai|pake)(?![a-z])`,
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

const UNPAID_WORDS =
  `\\b(?:${NOT_YET}|${NEG})\\s+(?:(?:di)?bayar(?:kan|in)?|(?:di)?byr)(?:nya)?(?![a-z])` +
  `|\\b(?:(?:di)?bayar|byr)(?:\\s?nya)?\\s+(?:nanti|besok|bsk|belakangan|menyusul|nyusul)(?![a-z])` +
  `|\\b(?:(?:nanti|besok|bsk)(?:\\s+baru)?|mau|akan)\\s+(?:di)?(?:bayar|byr)(?:nya)?(?![a-z])`
/** 'bayar 450rb besok' at the end of a line */
const PAY_LATER = '(?:rb|ribu|k|jt|juta|\\d{3})\\s+(?:nanti|besok|bsk)(?=\\s*(?:[.,!\\n]|$))'
const UNPAID_RE = new RegExp(`${UNPAID_WORDS}|${PAY_LATER}|\\b(?:hutang|utang|ngutang|ngebon)(?![a-z])`)
const PARTIAL_RE = new RegExp(
  `\\b(?:${NOT_YET}|${NEG})\\s+(?:lunas|penuh|semua(?:nya)?|full)\\b` +
    // the rest comes later
    `|\\b(?:kurangnya|(?:kurang|sisa)\\s+(?:nanti|besok|bsk|menyusul|nyusul|belakangan))(?![a-z])` +
    `|\\b(?:bayar|byr)\\s+dulu(?![a-z])|(?:\\d\\s*(?:rb|ribu|k|jt|juta)|\\d{3})\\s+dulu(?![a-z])` +
    `|\\b(?:dp(?:nya)?|uang muka|panjar|tanda jadi|cicil(?:an)?|nyicil|sebagian|separuh)(?![a-z])` +
    `|(?<!(?:jt|juta) )\\bsetengah\\b(?!\\s*(?:juta|jt|hari))` +
    `|\\b(?:kurang|sisa)(?:nya)?\\s*(?:(?:bayar|byr|lagi|uang)\\s*)?[:=]?\\s*(?:rp\\.?\\s*)?(?!0(?![.,]?\\d))\\d+(?!\\d*\\s*(?:hari|hr|malam|mlm|minggu|mgg|bulan|bln|jam|orang|org)(?![a-z]))` +
    // 'sewa belum', 'uangnya belum', and a 'belum' that ends the sentence
    `|\\b(?:sewa|uang|duit)(?:nya)?\\s+(?:masih\\s+)?${NOT_YET}(?![a-z])(?!\\s+(?:termasuk|trmsk|sama))|\\b${NOT_YET}(?=\\s*(?:[.,!\\n]|$))` +
    `|\\bmasih\\s+kurang\\b(?!\\s+lebih)|\\bkurang\\s+(?:bayar|byr)\\b|\\bkekurangan|\\bsisanya\\b` +
    `|(?<!(?:tamu|orang) )\\bbaru\\s+(?:di)?(?:bayar|byr)(?![a-z])` +
    `|(?:\\d\\s*(?:rb|ribu|k|jt|juta)|\\d{3}),?\\s*(?:lagi\\s+)?${NOT_YET}(?![a-z])(?!\\s+(?:termasuk|trmsk|sama|ada|deposit|jaminan))`,
)
const PAID_OFF_RE = new RegExp(`(?<!(?:${NOT_YET}|${NEG}) )\\blunas\\b`)

type MoneyRole = 'approx' | 'change' | 'either' | 'part' | 'deposit' | 'unpaid' | 'short' | 'dp' | 'total' | 'price' | 'paid'
/** the words that say what a sum is; earlier in the list wins when several stand together ('bayar dp', 'bayar sewa') */
const ROLE_WORDS: ReadonlyArray<readonly [MoneyRole, string]> = [
  ['approx', 'kurang\\s+lebih|sekitar|kira[\\s-]*kira'],
  ['change', '\\b(?:kembalian(?:nya)?|susuk)(?![a-z])'],
  ['deposit', `\\b${DEPOSIT_WORD}`],
  ['unpaid', UNPAID_WORDS],
  ['short', '\\b(?:kurang(?:nya)?|kekurangan(?:nya)?|sisa(?:nya)?|hutang|utang)(?![a-z])'],
  ['dp', '\\b(?:dp(?:nya)?|uang muka|panjar|tanda jadi|cicil(?:an)?|nyicil)(?![a-z])'],
  ['total', '\\b(?:total(?:nya|nye|ny)?|jumlah(?:nya)?)(?![a-z])'],
  ['price', '\\b(?:sewa(?:nya)?|harga(?:nya)?|tarif(?:nya)?|(?:kamar|kmr)(?:nya|nye|ny))(?![a-z])'],
  ['paid', '\\b(?:bayar(?:nya|an)?|byr|dibayar|membayar|dibyr|(?:di)?terima)(?![a-z])'],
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

const periodOfWord = (w: string): NonNullable<IntakeCheckIn['period_type']> =>
  /minggu|mgg/.test(w) ? 'weekly' : /bulan|bln/.test(w) ? 'monthly' : 'daily'
type Per = NonNullable<IntakeCheckIn['period_type']> | 'unit' | null

interface Figure {
  value: number
  role: MoneyRole | null
  /** stated per night / week / month ('unit': per the stay's own unit) */
  per: Per
  /** 'semalam 150rb', '150rb semalam': per night only beside a written number of nights */
  se: Per
  /** 'tf 500rb', '500rb cash': money handed over */
  viaMethod: boolean
  times: number | null
  start: number
  end: number
}

interface MoneyScan {
  text: string
  extras: IntakeExtra[]
  figures: Figure[]
  noDeposit: boolean
  depositUnpaid: boolean
  depositReceived: boolean
  /** where 'sudah termasuk deposit' stands, else null */
  inclusiveAt: number | null
  maybeInclusiveAt: number | null
  unpaid: boolean
  partial: boolean
  paidOff: boolean
  /** a sum that cannot be told apart, e.g. '1jt 200' */
  garbled: boolean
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

/** every sum of the message with what the words around it make of it; the extras are taken out first */
function scanMoney(message: string): MoneyScan {
  let text = message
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
  let last = 0
  for (const m of text.matchAll(new RegExp(FIGURE, 'g'))) {
    const [whole, timesBefore, num, unit, timesAfter, perWord, seWord] = m
    const start = m.index
    let end = start + whole.length
    const value = toRupiah(num, unit)
    if (value === null) continue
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
    if (bare && !perWord) {
      // a number that is a length, a head count, a room, a time or a part of a date is no sum
      if (num.length <= 2 && /^\s*(?:kamar|kmr|unit)(?![a-z])/.test(rest)) continue
      if (/\b(?:jam|pukul|lantai|lt|umur|hp|wa|nik|ktp|plat)\.?\s*$/.test(segment)) continue
      if (/^\s*(?:malam|mlm|minggu|mgg|bulan|bln|org|orang)(?![a-z])/.test(rest)) continue
      if (/^\s*(?:hari|hr)(?![a-z])/.test(rest) && (num.length <= 2 || !/^\s*(?:hari|hr)\s+ini(?![a-z])/.test(rest))) continue
      if (/\b(?:kamar|kmr|kamr|kmar|km|room|nomor|no|tgl|tanggal)\.?\s*$/.test(segment)) continue
      if (/\d\s*[-/]\s*$/.test(segment) || /^\s*[-/]\s*\d/.test(rest) || new RegExp(`^\\s*${MONTH}`).test(rest)) continue
    }
    let role = roleBefore(segment)
    // '200rb dari 500rb'
    if (!role && figures.length > 0 && /\bdari\s*$/.test(segment)) role = 'total'
    // 'sisa 0' owes nothing
    if (value === 0 && (role === 'short' || role === 'unpaid')) continue
    const viaMethod = /\b(?:cash|cas|tunai|kontan|transfer|trf|tfr|tf|qris|kasih)\s*[:=]?\s*$/.test(segment) || /^\s*(?:cash|cas|tunai|kontan|transfer|trf|tfr|tf|qris)(?![a-z])/.test(rest)
    // a bare number counts only beside a word that says what it is
    if (bare && !role && !perWord && !timesBefore && !/(?:cash|tunai|transfer|tf)\s*$/.test(segment)) continue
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
    figures.push({ value, role, per, se, viaMethod, times: timesBefore || timesAfter ? Number(timesBefore || timesAfter) : null, start, end })
    last = end
  }

  return {
    text,
    extras,
    figures,
    noDeposit,
    depositUnpaid,
    depositReceived,
    inclusiveAt,
    maybeInclusiveAt: maybe ? maybe.index : null,
    unpaid: UNPAID_RE.test(text),
    partial: PARTIAL_RE.test(text),
    paidOff: PAID_OFF_RE.test(text),
    garbled,
  }
}

/** the message without the sums and their '/malam', so those are not read as the length of the stay */
function withoutSums(scan: MoneyScan): string {
  let out = scan.text
  for (const f of [...scan.figures].reverse()) {
    const keep = f.se ? (/(?:semalam|sehari|seminggu|sebulan)$/.exec(out.slice(f.start, f.end))?.[0] ?? '') : ''
    out = `${out.slice(0, f.start)} ; ${keep} ${out.slice(f.end)}`
  }
  return out
}

const PARTIAL_LINE = 'Ada DP atau kekurangan bayar'
export const UNPAID_WARNING = 'Disebut belum dibayar: tidak ada pembayaran sewa yang disimpan. Uang yang sudah diterima dicatat di halaman sewa.'
export const PAID_UNCLEAR_WARNING = `${PARTIAL_LINE}, tetapi jumlah yang sudah diterima tidak jelas: tidak ada pembayaran sewa yang disimpan. Catat di halaman sewa sesudah check-in.`
export const DEPOSIT_UNPAID_WARNING = 'Deposit dicatat belum diterima. Centang “Deposit sudah diterima” bila uangnya sudah ada.'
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
  warnings: string[]
}

/** what the scanned sums make of the rent, what was received of it, and the deposit */
function settleMoney(scan: MoneyScan, stay: Stay): Money {
  const warnings: string[] = []
  const warn = (line: string) => void (warnings.includes(line) || warnings.push(line))
  const extraSum = scan.extras.reduce((s, e) => s + e.amount, 0)
  if (scan.garbled) warn('Jumlah uang ditulis tidak jelas. Isi sendiri.')

  // ---- every sum for the whole stay ----
  const broken = new Set<MoneyRole | null>()
  const figures = scan.figures.map((f) => ({ ...f }))
  for (const f of figures) {
    const per = f.per ?? (f.se && stay.quantity !== null ? f.se : null)
    if (per) {
      const unit = per === 'unit' ? (stay.period ?? 'daily') : per
      const word = PERIOD_UNIT[unit]
      if ((stay.period && unit !== stay.period) || (f.times !== null && stay.quantity !== null && f.times !== stay.quantity)) {
        warn(`Harga ${rupiah(f.value)} per ${word} tidak cocok dengan lama menginap. Isi sendiri.`)
        broken.add('price')
      } else if (stay.quantity === null && f.times === null) {
        warn(`Harga ${rupiah(f.value)} per ${word}, tetapi jumlah ${word} tidak disebut.`)
        broken.add('price')
      } else f.value *= f.times ?? stay.quantity!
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
  }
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
  if (figures.some((f) => f.role === 'change')) {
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
  // 'sewa 700rb, tf 500rb' / '500rb cash kurang 200rb': the sum handed over beside the price is what was paid
  if (loose.length === 1 && loose[0].viaMethod && (said || partialSaid) && !unpaidSaid && of('paid').length === 0 && of('dp').length === 0 && !broken.has(null)) {
    paid = loose[0].value
    loose = []
  }
  if (loose.length > 0) {
    if (!said && loose.length === 1 && (!partialSaid || unpaidSaid) && !broken.has('price') && !broken.has(null)) price = loose[0].value
    else {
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
  const paidTwice = of('paid').length > 1 || of('dp').length > 1 || (dp !== null && paid !== null)
  if (dp !== null && paid !== null) warn('Ada DP dan jumlah bayar. Isi jumlah yang diterima sendiri.')
  const got = paidTwice ? null : (dp ?? paid)
  const owes = short ?? (got !== null ? owedUnpaid : null)
  if (rent === null && !rentBroken && got === null && owedUnpaid !== null && short === null) rent = owedUnpaid
  const partial = partialSaid || paidTwice
  const depositTalk = !scan.noDeposit && (of('deposit').length > 0 || scan.depositUnpaid || held > 0)
  const fits = (sum: number, base: number) => [base, base + extraSum, base + held, base + extraSum + held].includes(sum)

  if (rent === null && total !== null && totalHasDeposit && got === null) warn('Total disebut, tetapi tidak jelas apakah sudah termasuk deposit')

  let received: number | null = null
  if (either) received = 0
  else if (!partial) {
    if (got !== null) {
      if (rent === null && !rentBroken) {
        rent = got
        if (total !== null && !fits(total, got)) {
          warn('Total tidak cocok dengan rincian harga.')
          rent = null
        }
      } else if (rent !== null && got < rent) received = got
      else if (rent !== null && !fits(got, rent)) warn('Jumlah yang dibayar berbeda dengan harga sewa. Periksa.')
    }
  } else if (got !== null) {
    received = got
    if (owes !== null) {
      if (rent === null && !rentBroken && total === null && !depositTalk && extraSum === 0) rent = got + owes
      else if (rent === null || !fits(got + owes, rent)) warn('DP dan kekurangannya tidak cocok dengan harga sewa. Periksa harga sewa penuh.')
    }
  } else if (!unpaidSaid && !paidTwice && rent !== null && owes !== null && owes < rent && !depositTalk && extraSum === 0) received = rent - owes
  else received = 0

  if (received !== null && received > 0 && rent !== null && received >= rent) {
    warn('Pesan menyebut belum lunas, tetapi jumlah yang dibayar tidak lebih kecil dari sewa.')
    received = 0
  }
  if (received !== null && !either) {
    if (partial && scan.paidOff) warn('Pesan menyebut lunas dan juga DP atau kekurangan: periksa berapa yang sudah diterima.')
    warn(received > 0 ? dpWarning(received) : unpaidSaid && got === null && !paidTwice ? UNPAID_WARNING : PAID_UNCLEAR_WARNING)
  }

  // ---- was the deposit handed over? ----
  const depositKeyword = depositFigure !== null && /(?:kurang|sisa|belum|blm)\s*(?:bayar\s*)?(?:uang\s*)?(?:deposit|depo|jaminan)/.test(scan.text)
  const depositUnpaid = held > 0 && (scan.depositUnpaid || depositKeyword || (received !== null && !inclusive && !scan.depositReceived))
  if (depositUnpaid) warn(DEPOSIT_UNPAID_WARNING)
  if (scan.depositUnpaid && deposit === null) warn('Deposit disebut belum diterima dan jumlahnya tidak disebut.')

  return { rent, paid: received, deposit, depositUnpaid, warnings }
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

const ROOM_AFTER_PREFIX_RE =
  /\b(?:kamar|kmr|kamr|kmar|km|room)(?![a-z])\s*(?:(?:nomor|no)(?![a-z])\.?\s*)?((?:\d{1,3}\s?[a-z]|[a-z]{1,2}[\s.-]?\d{1,3}|\d{1,3})(?![a-z0-9])(?![.,]\d)(?!\s*(?:hari|hr|malam|mlm|minggu|mgg|bulan|bln|rb|ribu|jt|juta|k|org|orang)(?![a-z])))/g
const BARE_ROOM_RE = /(?<![a-z0-9.,])(\d{1,3}[a-z]|[a-z]-?\d{1,3})(?![a-z0-9])/g

interface RoomRead {
  room: string | null
  /** how the room was written, when it is not one of the list */
  unknown: string | null
  several: boolean
}

function readRoom(t: string, roomNames: string[]): RoomRead {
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

interface BlockRead {
  entry: IntakeEntry | null
  unclear: string[]
}

function readCheckIn(t: string, today: number, roomNames: string[]): BlockRead {
  const room = readRoom(t, roomNames)
  if (room.several) return severalRooms()
  const unclear: string[] = []
  const scan = scanMoney(t)
  const rest = withoutSums(scan)

  const dates = readDates(rest, today)
  const nights = dates.start !== null && dates.end !== null ? Math.round((dates.end - dates.start) / DAY_MS) : null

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
  else if (/\bharian\b/.test(rest)) [period, quantity] = ['daily', nights]
  else if (nights !== null && nights <= 27) [period, quantity] = ['daily', nights]
  if (period === 'daily' && quantity !== null && nights !== null && nights !== quantity) {
    unclear.push(`Tanggal (${nights} malam) tidak cocok dengan lama menginap (${quantity} hari)`)
  }
  // 'harga 150rb/malam' alone says the kind of stay, not how long
  if (!period) {
    const per = scan.figures.find((f) => f.per && f.per !== 'unit')?.per
    if (per && per !== 'unit') period = per
  }
  const money = settleMoney(scan, { period, quantity })

  const entry: IntakeCheckIn = {
    kind: 'checkin',
    room: room.room,
    tenant_name: readName(t),
    start_date: dates.start === null ? null : isoOf(dates.start),
    period_type: period,
    quantity,
    rent_total: money.rent,
    paid_amount: money.paid,
    deposit: money.deposit,
    ...(money.depositUnpaid ? { deposit_unpaid: true as const } : {}),
    method: readMethod(t),
    extras: scan.extras,
    ...(money.warnings.length > 0 ? { warnings: money.warnings } : {}),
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
    .replace(/\s+/g, (run) => (!run.includes('\n') ? ' ' : run.indexOf('\n') === run.lastIndexOf('\n') ? '\n' : '\n\n'))
    .toLowerCase()

/** the events of one message */
function readMessage(all: string, todayIso: string, roomNames: string[]): { entries: IntakeEntry[]; unclear: string[] } {
  const today = parseIso(todayIso)
  if (today === null || !all.trim()) return { entries: [], unclear: [NOT_RECOGNISED] }

  const paragraphs = all.split(/\n\s*\n/).filter((p) => p.trim())
  const blocks = paragraphs.length > 1 && paragraphs.every((p) => actionOf(p) !== null) ? paragraphs : [all]

  const entries: IntakeEntry[] = []
  const unclear: string[] = []
  for (const block of blocks.slice(0, MAX_INTAKE_ENTRIES)) {
    const action = actionOf(block)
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

interface FollowUp {
  method: IntakeMethod | null
  room: string | null
  amount: number | null
  deposit: number | null
  /** the sum was called a payment ('bayar 100rb') */
  paid?: boolean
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
  return method || room || amount !== null || deposit !== null ? { method, room, amount, deposit, paid } : null
}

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
  if (answer.amount !== null) {
    const entry = entries.find(sumLacking)
    const checkIns = entries.filter((e): e is IntakeCheckIn => e.kind === 'checkin')
    const [only] = checkIns
    if (entry?.kind === 'checkin') entry.rent_total = answer.amount
    else if (entry?.kind === 'expense') entry.amount = answer.amount
    // 'bayar 500rb' against a rent of 700rb: part of it was paid
    else if (answer.paid && checkIns.length === 1 && only.paid_amount === null && only.rent_total !== null && answer.amount < only.rent_total) {
      only.paid_amount = answer.amount
      if ((only.deposit ?? 0) > 0) only.deposit_unpaid = true
      only.warnings = [...new Set([...(only.warnings ?? []), dpWarning(answer.amount), ...(only.deposit_unpaid ? [DEPOSIT_UNPAID_WARNING] : [])])]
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
  const rentPart = scan.unpaid || scan.partial
  if (!rentPart && !scan.depositUnpaid && !scan.noDeposit) return null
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
      e.warnings = [...new Set([...(e.warnings ?? []), PAID_UNCLEAR_WARNING])]
    }
  } else {
    const [e] = targets
    const money = settleMoney(scan, { period: e.period_type, quantity: e.quantity, rent: e.rent_total, deposit: e.deposit })
    e.room ??= room
    e.method ??= readMethod(all)
    e.rent_total ??= money.rent
    if (rentPart) e.paid_amount = money.paid ?? 0
    if (scan.noDeposit || e.deposit === null) e.deposit = money.deposit
    if ((e.deposit ?? 0) > 0 && (scan.depositUnpaid || (rentPart && !scan.depositReceived))) e.deposit_unpaid = true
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

/** a check-in said again without a word about payment keeps what the draft knew was not paid */
function keepUnpaid(before: IntakeEntry | undefined, after: IntakeEntry): IntakeEntry {
  if (before?.kind !== 'checkin' || after.kind !== 'checkin' || !sameGuest(before, after)) return after
  if (after.paid_amount !== null || (before.paid_amount === null && !before.deposit_unpaid)) return after
  const warnings = [...new Set([...(before.warnings ?? []), ...(after.warnings ?? [])])]
  return {
    ...after,
    paid_amount: before.paid_amount,
    ...(before.deposit_unpaid && (after.deposit ?? 0) > 0 ? { deposit_unpaid: true as const } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  }
}

/**
 * The server's reading held to the same money rule as the rules reader: a message that says something is partly paid or
 * unpaid never leaves every check-in paid in full, and what the draft knew was unpaid stays so until a message says
 * 'lunas'.
 */
export function guardPayments<T extends Pick<IntakeResult, 'entries' | 'unclear'>>(result: T, text: string, draft: IntakeEntry[] = []): T {
  const scan = scanMoney(tidyMessage(text))
  let entries = scan.paidOff ? result.entries : result.entries.map((e) => keepUnpaid(draft.find((d) => sameGuest(d, e)), e))
  const added: string[] = []
  const checkIns = entries.filter((e): e is IntakeCheckIn => e.kind === 'checkin')
  const rentPart = scan.unpaid || scan.partial
  const ignored = rentPart && checkIns.every((e) => e.paid_amount === null)
  const depositMissed = scan.depositUnpaid && checkIns.length === 1 && (checkIns[0].deposit ?? 0) > 0 && !checkIns[0].deposit_unpaid
  if (ignored || depositMissed) {
    entries = entries.map((e) => {
      if (e.kind !== 'checkin') return e
      const lines = [...(ignored ? [PAID_UNCLEAR_WARNING] : []), ...((e.deposit ?? 0) > 0 ? [DEPOSIT_UNPAID_WARNING] : [])]
      added.push(...lines)
      return {
        ...e,
        ...(ignored ? { paid_amount: 0 } : {}),
        ...((e.deposit ?? 0) > 0 ? { deposit_unpaid: true as const } : {}),
        ...(lines.length > 0 ? { warnings: [...new Set([...(e.warnings ?? []), ...lines])] } : {}),
      }
    })
  }
  return { ...result, entries, unclear: [...new Set([...result.unclear, ...added])] }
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
  if (draft.length > 0 && parseIso(opts.today) !== null && actionOf(all) === null) {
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
    if (at >= 0) entries[at] = scanMoney(all).paidOff ? entry : keepUnpaid(entries[at], entry)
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

/** non-negative safe whole rupiah, or null when it is not a number at all */
function cleanAmount(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.round(v)))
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
        rent_total: cleanAmount(e.rent_total),
        paid_amount: cleanAmount(e.paid_amount),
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
