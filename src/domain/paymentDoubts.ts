/**
 * The doubt markers of a payment (SPEC 7.36.3): words that mean money may not have been received in full. One list for
 * the rules reader and for the check of an AI reading (both in intake.ts). A message that carries one of them is never
 * taken as paid in full. The list will never be complete, which is why a payment also has to be affirmed (intake.ts);
 * add a marker here when a message slips through. Patterns are for lower-case text. Pure data and functions.
 */

/** later = promised or deferred; short = not all of it; unpaid = not paid; dp = a down payment */
export type DoubtKind = 'later' | 'short' | 'unpaid' | 'dp'

export interface DoubtMarker {
  kind: DoubtKind
  pattern: RegExp
}

export interface DoubtHit {
  kind: DoubtKind
  /** as it stands in the message */
  word: string
}

const PAY = '(?:di|me|men|mem|nge)?(?:bayar|byr|tf|tfr|trf|transfer)(?:kan|in)?(?:nya|an)?(?![a-z])'
const DAY_NAME = "(?:senin|selasa|rabu|kamis|jum'?at|sabtu|ahad)(?![a-z])"
const NOT_ZERO = '(?!\\s*[:=]?\\s*(?:rp\\.?\\s*)?0(?![.,]?\\d))'
const NEG = '(?:tidak|tdk|gak|ga|gk|nggak|ngga|enggak|engga)'

const marker = (kind: DoubtKind, source: string): DoubtMarker => ({ kind, pattern: new RegExp(source) })

export const PAYMENT_DOUBT_MARKERS: readonly DoubtMarker[] = [
  // ---- later ----
  marker('later', '\\b(?:nanti(?:nya)?|nnti|ntar|entar)(?![a-z])'),
  marker('later', '\\b(?:besok(?:nya)?|besuk|bsk|bsok|esok)(?![a-z])'),
  marker('later', '\\blusa(?![a-z])'),
  marker('later', '\\b(?:depan|dpn)(?![a-z])'),
  marker('later', '\\b(?:mau|akan|rencana(?:nya)?|janji(?:nya)?)\\s+(?:(?:di)?(?:bayar|byr|tf|trf|transfer|lunas)[a-z]*)'),
  // being done, not done: 'lagi tf', 'transfer sedang diproses'
  marker('later', '\\b(?:lagi|sedang)\\s+(?:di)?(?:bayar|byr|tf|trf|transfer)[a-z]*|\\b(?:di)?proses(?![a-z])'),
  // 'tf sore ini'; 'sudah tf sore ini' has been done
  marker('later', `(?<!(?:sudah|udah|udh|sdh|dah) )\\b${PAY}\\s+(?:sore|siang|malam|mlm|pagi)(?![a-z])`),
  // 'bayar tanggal 5'; 'bayar dari tgl 28' is the stay's date
  marker('later', `\\b${PAY}[^\\n.,;]{0,20}?(?<!(?:dari|dr|mulai|masuk|sejak|untuk|utk|buat) )\\b(?:tgl|tanggal)\\b\\.?\\s*\\d{1,2}`),
  marker('later', `\\b${PAY}[^\\n.,;]{0,20}?(?:\\bhari\\s+(?:${DAY_NAME}|minggu)|\\b${DAY_NAME})`),
  marker('later', `\\b${PAY}\\s+minggu(?![a-z])`),
  marker('later', `\\b(?:${DAY_NAME}|hari\\s+minggu)\\s+baru\\s+${PAY}`),
  marker('later', '\\b(?:bayar|byr)(?:an)?nya\\s+(?:sore|malam|mlm|pagi|siang)(?![a-z])'),
  marker('later', '\\b(?:pas|saat|waktu|ketika|kalau|kalo|klo)\\s+(?:(?:mau|sudah|udah)\\s+)?(?:keluar|pulang|sampai|datang|tiba|check\\s?-?out|checkout|c\\/o)(?![a-z])'),
  marker('later', '\\bakhir(?:nya)?(?![a-z])'),
  marker('later', '\\bgajian(?![a-z])'),
  marker('later', '\\b(?:me)?nyusul(?![a-z])'),
  marker('later', '\\b(?:dulu|dlu)(?![a-z])'),
  marker('later', '\\b(?:tunggu|nunggu|menunggu)(?![a-z])'),
  marker('later', '\\b(?:(?:di)?tunda|tempo|belakangan)(?![a-z])'),
  // ---- not all of it ----
  marker('short', `\\b(?:kurang(?:nya)?|krg|kekurangan(?:nya)?)(?![a-z])(?!\\s+lebih)${NOT_ZERO}`),
  marker('short', `\\bsisa(?:nya)?(?![a-z])${NOT_ZERO}`),
  // 'baru 300', 'baru bayar 500rb'; 'tamu baru' is a new guest
  marker(
    'short',
    '(?<!(?:tamu|orang) )\\bbaru\\s+(?:(?:di)?(?:bayar|byr)(?![a-z])|(?:(?:di)?(?:tf|trf|transfer|kasih|masuk)\\s+)?(?:rp\\.?\\s*)?\\d+(?![\\d])(?!\\s*(?:hari|hr|malam|mlm|minggu|mgg|bulan|bln|org|orang)(?![a-z])))',
  ),
  marker('short', '\\b(?:separo|separuh|setengah|stengah|sebagian|sbagian)(?![a-z])(?!\\s+hari)'),
  marker('short', '\\d+(?:[.,]\\d+)?\\s*(?:%|persen)|\\bpersen(?![a-z])'),
  // 'bayar 2x', 'dibayar 2 kali'; '3 x 150rb' is a price
  marker('short', `\\b${PAY}[^\\n.;]{0,25}?(?<![a-z\\d.,])(?:\\d{1,2}|dua|tiga|empat)\\s*(?:x|×|kali)(?![a-z0-9])(?!\\s*(?:rp\\.?\\s*)?@?\\s*\\d)`),
  marker('short', '[a-z]*cicil[a-z]*'),
  marker('short', '[a-z]*angsur[a-z]*'),
  marker('short', '\\b(?:di)?(?:tambah|nambah)[a-z]*\\s+lagi(?![a-z])'),
  marker('short', '\\b(?:minus|kecuali)(?![a-z])'),
  // a sum written in words, which the reader does not place
  marker('short', '\\b(?:(?:satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan)\\s*(?:ratus|ribu|juta)|seratus|goceng|ceban|gocap|cepek|gopek)(?![a-z])'),
  // ---- not paid ----
  marker('unpaid', '\\b(?:belum|belom|blom|blum|blm|belun|blon|lom)(?![a-z])|\\b(?:belum|belom|blm|belun|lom)(?=bayar|byr|dibayar|lunas|tf|transfer)[a-z]*'),
  marker('unpaid', `\\b${NEG}\\s+(?:(?:ada\\s+)?(?:di)?(?:bayar|byr|tf|transfer)[a-z]*|lunas)(?![a-z])`),
  marker('unpaid', '\\b[a-z]*nunggak[a-z]*|\\b[a-z]*tunggak[a-z]*'),
  marker('unpaid', '\\b(?:nge|kas)?bon(?![a-z])'),
  marker('unpaid', '\\bpending(?![a-z])'),
  marker('unpaid', '\\b(?:ber|ng|nge)?h?utang[a-z]*'),
  marker('unpaid', '\\b(?:gagal|batal(?:kan)?|cancel|ditolak)(?![a-z])'),
  marker('unpaid', `\\b${NEG}\\s+jadi(?![a-z])`),
  marker('unpaid', '\\b(?:di)?tagih(?:an)?(?![a-z])'),
  // asked for, not done: 'harus bayar', 'wajib tf', 'bisa bayar cash?'
  marker('unpaid', `\\b(?:harus|wajib|perlu|minta|mohon|tolong|bisa|boleh|silakan|silahkan|jangan\\s+lupa)\\s+(?:di)?${PAY}`),
  // ---- a down payment ----
  marker('dp', '\\bdp(?:nya)?(?![a-z])|\\bd\\.p(?![a-z])'),
  marker('dp', '\\bpanj[ae]r[a-z]*'),
  marker('dp', '\\buang\\s*muka(?:nya)?(?![a-z])'),
  marker('dp', '\\b(?:di)?titip[a-z]*'),
  marker('dp', '\\buang\\s+masuk(?:nya)?(?![a-z])'),
  marker('dp', '\\btanda\\s+jadi(?![a-z])'),
]

/** every marker the text carries (one hit per marker) */
export function findPaymentDoubts(text: string): DoubtHit[] {
  return PAYMENT_DOUBT_MARKERS.flatMap(({ kind, pattern }) => {
    const found = pattern.exec(text)
    return found ? [{ kind, word: found[0].trim() }] : []
  })
}
