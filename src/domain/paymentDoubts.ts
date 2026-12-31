/**
 * The doubt markers of a payment (SPEC 7.36.3): words that mean money may not have been received in full. One list for
 * the rules reader and for the check of an AI reading (both in intake.ts). A message that carries one of them is never
 * taken as paid in full. The list will never be complete, which is why a payment also has to be affirmed (intake.ts);
 * add a marker here when a message slips through.
 *
 * The same words also speak of other things: the stay ('hari ini dan besok', 'nanti keluar tgl 31'), a card, a key, a
 * motorbike ('ktp belum difoto', 'titip motor'), the room ('kamar depan'). hideOffTopic takes those phrases out before the
 * markers are looked for, under one general condition: the rest of the clause holds no pay or money word (bayar, lunas,
 * tf, setor, kasih, uang, dp, a bank or wallet) other than those standing with a sum ('bayar 250rb cash'). So 'keluar
 * besok' is the stay, and 'keluar besok langsung bayar' stays a doubt.
 *
 * The patterns can be wrong all the same: a phrase taken for the stay may be about the money. That is why hiding is never
 * silent. Every hidden phrase that carried a doubt marker comes back in `quoted`, and intake.ts shows it in a warning; a
 * phrase without any marker (a plain range of days, masked so that its numbers are not read as sums) hides no doubt and
 * is not quoted. The person's own tick in the form (QuickCheckInModal) is the last guard.
 *
 * Patterns are for lower-case text. Pure data and functions.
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

const NOT_PAST = '(?!\\s+(?:tadi|kemarin|kemaren|kmrn)(?![a-z]))'

const marker = (kind: DoubtKind, source: string): DoubtMarker => ({ kind, pattern: new RegExp(source) })

export const PAYMENT_DOUBT_MARKERS: readonly DoubtMarker[] = [
  // ---- later ----
  marker('later', '\\b(?:nanti(?:nya)?|nnti|ntar|entar)(?![a-z])'),
  marker('later', '\\b(?:besok(?:nya)?|besuk|bsk|bsok|esok)(?![a-z])'),
  marker('later', '\\blusa(?![a-z])'),
  marker('later', '\\b(?:depan|dpn)(?![a-z])'),
  marker('later', '\\b(?:mau|akan|rencana(?:nya)?|janji(?:nya)?)\\s+(?:(?:di)?(?:bayar|byr|tf|trf|transfer|lunas)[a-z]*|cash|tunai|qris)(?![a-z])'),
  // being done, not done: 'lagi tf', 'transfer sedang diproses'
  marker('later', '\\b(?:lagi|sedang)\\s+(?:di)?(?:bayar|byr|tf|trf|transfer)[a-z]*|\\b(?:di)?proses(?![a-z])'),
  // 'tf sore ini'; 'sudah tf sore ini' has been done
  // 'tf siang tadi' is past
  marker('later', `(?<!(?:sudah|udah|udh|sdh|dah) )\\b${PAY}\\s+(?:sore|siang|malam|mlm|pagi)(?![a-z])${NOT_PAST}`),
  // 'bayar tanggal 5'; 'bayar dari tgl 28' is the stay's date
  marker('later', `\\b${PAY}[^\\n.,;]{0,20}?(?<!(?:dari|dr|mulai|masuk|keluar|pulang|sampai|sampe|sejak|untuk|utk|buat) )\\b(?:tgl|tanggal)\\b\\.?\\s*\\d{1,2}`),
  marker('later', `\\b${PAY}[^\\n.,;]{0,20}?(?:\\bhari\\s+(?:${DAY_NAME}|minggu)|\\b${DAY_NAME})`),
  marker('later', `\\b${PAY}\\s+minggu(?![a-z])`),
  marker('later', `\\b(?:${DAY_NAME}|hari\\s+minggu)\\s+baru\\s+${PAY}`),
  marker('later', '\\b(?:bayar|byr)(?:an)?nya\\s+(?:sore|malam|mlm|pagi|siang)(?![a-z])' + NOT_PAST),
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
  marker('short', '\\b(?:separo|separuh|setengah|stengah|sebagian|sbagian)(?:nya)?(?![a-z])(?!\\s+hari)'),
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
  // a promise, a leave to pay later, a last day for it
  marker('later', '\\b(?:ber|di)?janji[a-z]*|\\b(?:di)?i[zj]in(?:kan|in)?(?![a-z])|\\b(?:maksimal|maximal|maks|paling\\s+(?:lambat|telat)|batas(?:nya)?|tenggang|telat|terlambat)(?![a-z])'),
  // asked, not told: 'sudah lunas?', '400rb cash ya?'
  marker('unpaid', `(?:\\b(?:${PAY}|lunas|cash|tunai|qris)|(?<![\\d.,])\\d[\\d.,]*\\s*(?:rb|ribu|k|jt|juta)|(?<![\\d.,])\\d{1,3}(?:[.,]?\\d{3})+|(?<![\\d.,])\\d{3})(?![a-z0-9])[^\\n.,;?\\d]{0,40}\\?`),
  // money that went back; of a deposit it is what will happen at the end
  marker('unpaid', '(?<!\\b(?:deposit|deposito|depo|jaminan)(?:nya)? )\\b(?:refund|dikembalikan|dibalikin|balikin)(?![a-z])'),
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

// ---------- what is not about money ----------

const DONE = '(?:sudah|udah|udh|sdh|dah)'
const NOT_YET = '(?:belum|blm|belom|blom|blum|belun|blon|lom)'
const DAY_AHEAD = '(?:besok(?:nya)?|besuk|bsk|bsok|esok|lusa)'
const SOON = `(?:nanti(?:nya)?|nnti|ntar|entar|${DAY_AHEAD})`
const NEXT_PERIOD = '(?:(?:minggu|mgg|bulan|bln|tahun|thn)\\s+(?:depan|dpn))'
const DAY_PART = '(?:pagi|siang|sore|malam|mlm)'
const LENGTH = '(?:malam|mlm|hari|hr|minggu|mgg|bulan|bln)(?![a-z])'
const MONTH = '(?:jan|feb|mar|apr|mei|may|jun|jul|ag[ust]|aug|sep|okt|oct|nov|nop|des|dec)[a-z]*'
const ON_DAY = '(?:tgl|tanggal)\\.?\\s*\\d{1,2}(?!\\d)'
const UNTIL = '(?:sampai|sampe|smp|s\\/d|s\\.d\\.?|sd|hingga)'
const METHOD = '(?:cash|cas|tunai|kontan|qris)'
/** a sum that cannot be a day, a room or a number of nights */
const SUM = '(?:rp\\.?\\s*)?(?<![\\d.,])(?:\\d+(?:[.,]\\d+)*\\s*(?:rb|ribu|k|jt|juta)|\\d{1,3}(?:[.,]\\d{3})+|\\d{5,})(?![a-z0-9])'
const ROOM_CODE = '(?:\\d{1,3}\\s?[a-z]|[a-z]\\s?-?\\d{1,3})(?![a-z0-9])'
const ROOM_WORD = '(?:kamar|kmr|kamr|kmar|km|room)(?:nya)?(?![a-z])'
const LEAVES = '(?:keluar|pulang|check\\s?-?out|checkout|c\\/o)'
const ARRIVES = '(?:masuk|datang|tiba|check\\s?-?in|checkin|cekin|c\\/i|nginap|menginap)'
const STAYS_ON = '(?:balik|kembali|pindah|extend|perpanjang|lanjut|sambung)'
/** what a guest or bibi hands over that is not money. Not 'foto' alone: that may be the photo of the transfer. */
const THING = '(?:(?:foto(?:copy|kopi)?\\s+)?(?:ktp|kk|sim|stnk|paspor|passport|identitas)|kunci|motor|mobil|sepeda|helm|barang|koper|tas|handuk|sprei|seprai|remote?)(?:\\s?nya)?(?![a-z])'
const HANDLED = '(?:foto|kirim|kasih|serah|ambil|antar|bawa|kembali|scan|dapat|cek|isi|catat|titip|proses)(?:kan|in|i)?(?![a-z])'

const re = (source: string) => new RegExp(source)
const re2 = (source: string) => new RegExp(source, 'g')
const PAYS_BEFORE = re(`\\b${PAY}(?:\\s+(?:baru|juga|di|pada|pas|saat|waktu|kalau|kalo|klo))*\\s*$`)
/** 'lunas tf', 'sudah bayar': a payment that is done, so what follows is not when it will be made */
const PAID_BEFORE = re(`\\blunas\\s+(?:(?:via|pakai|pake|lewat)\\s+)?(?:tf|tfr|trf|transfer)\\s*$|\\b${DONE}\\s+(?:lunas\\s+)?${PAY}\\s*$`)
const SUM_BEFORE = re(`${SUM}\\s*$`)
/** '250rb cash nanti': cash later, or a guest who leaves later? */
const CASH_SUM_BEFORE = re(`${SUM}\\s+${METHOD}\\s*$`)
const PAID_SUM_BEFORE = re(`\\b${PAY}[^\\n.,;]{0,15}?${SUM}(?:\\s+${METHOD})?\\s*$`)
const MONEY_BEFORE = re(`\\b(?:uang|duit|dana|biaya|parkir|sewa|${PAY})(?:nya|an)?\\s*$`)
const CONDITION_BEFORE = /\b(?:pas|saat|waktu|ketika|kalau|kalo|klo|sebelum|setelah|habis|(?:di)?tunggu|nunggu|janji|tempo|batas|lambat|lama)\s*$/
const PAYS_NEXT = re(`^\\s*(?:(?:${DAY_PART}|baru|saya|sy|dia|mau|akan|juga|di)\\s+)*${PAY}`)
const PAYS_SUM_NEXT = re(`^\\s*(?:${DAY_PART}\\s+)?${PAY}(?:\\s+[a-z]+){0,2}\\s*[:=]?\\s*${SUM}`)
const SUM_NEXT = /^\s*[:=]?\s*(?:rp\.?\s*)?\d/
const MONEY_AFTER = re(`^[^\\n.,;]{0,30}?(?:\\b(?:${PAY}|lunas|uang|duit|sisa|kurang|dp)|${SUM})`)

// ---------- the pay and money words of a clause ----------

const BANK = '(?:bank|rekening|rek|atm|bca|bri|bni|bsi|btn|cimb|mandiri|permata|danamon|jago|seabank|qris|dana|gopay|ovo|shopeepay|linkaja)'
const PER_UNIT = '(?:\\s*\\/\\s*(?:malam|mlm|hari|hr|minggu|mgg|bulan|bln)(?![a-z])|\\s+(?:semalam|sehari|seminggu|sebulan)(?![a-z])|\\s*[x×]\\s*\\d{1,3}(?![a-z0-9]))'
const HOW = `(?:(?:(?:via|pakai|pake|lewat|secara)\\s+)?(?:cash|cas|tunai|kontan|qris|tf|tfr|trf|transfer)(?![a-z]))`
const ANY_SUM = `(?:${SUM}|(?:rp\\.?\\s*)?(?<![\\d.,a-z])\\d{2,4}(?![\\d.,]*\\d|[a-z]))`
const PAY_VERB = `(?:${PAY}|(?:di)?(?:setor|kasih|serah)(?:kan|in)?(?:nya)?(?![a-z])|(?:di)?terima(?![a-z]))`
const WITH_SUM_BEFORE = `(?:(?:${DONE}|lunas|${PAY_VERB}|${HOW}|sewa(?:nya)?|kamar(?:nya)?|harga(?:nya)?|total(?:nya)?|uang(?:nya)?|sebesar|sejumlah|semalam|semua(?:nya)?|penuh)(?![a-z])[\\s:=]*)`
const WITH_SUM_AFTER = `(?:\\s+(?:${DONE}\\s+(?:lunas\\s+)?${PAY_VERB}|(?:${DONE}\\s+)?lunas(?![a-z])|${PAY_VERB}\\s+(?=${HOW})|penuh(?![a-z])|${HOW}))`
/** a sum with the words that say how it was paid: 'sudah bayar sewa 250rb lunas cash' */
const PLACED = new RegExp(`${WITH_SUM_BEFORE}*${ANY_SUM}${PER_UNIT}?${WITH_SUM_AFTER}*`, 'g')
const THANKS = /\b(?:terima\s*kasih|makasih|trima\s*kasih)(?![a-z])/g
const MONEY_WORD = re(`(?<![a-z])(?:${PAY_VERB}|(?:di|me|pe)?lunas(?:i|an|in)?(?![a-z])|(?:uang|duit)(?:nya)?(?![a-z])|dp(?:nya)?(?![a-z])|${BANK}(?![a-z]))`)
/** the rest of the clause speaks of money: more than a sum and the words that stand with it */
const speaksOfPaying = (part: string) => MONEY_WORD.test(part.replace(THANKS, ' ').replace(PLACED, ' '))
const LAST_BREAK = /(?:[;\n]|[.,](?!\d))(?![\s\S]*(?:[;\n]|[.,](?!\d)))/
const clauseBefore = (text: string) => {
  const at = LAST_BREAK.exec(text)
  return at ? text.slice(at.index + 1) : text
}
const clauseAfter = (text: string) => text.split(/[;\n]|[.,](?!\d)/)[0]
/** money that is on its way: it 'comes in' tomorrow, as a guest does; cash does not */
const SENT = re(`(?<![a-z])(?:(?:di)?(?:tf|tfr|trf|transfer)[a-z]*|${BANK})(?![a-z])`)

const PAY_ALONE = re(`(?<![a-z])(?:(?:di|me|mem)?(?:bayar|byr)(?:kan|in)?(?:nya|an)?|(?:di|me)lunasi|pelunasan|(?:di|men|me|ny)?setor(?:kan|in|an)?|(?:di|nge)?kasih(?:kan|in)?|(?:di)?serah(?:kan|in)?|menyerahkan|di(?:tf|trf|transfer))(?:nya)?(?![a-z])`)
/**
 * A pay word that stands with no sum, no method and no 'sudah': nothing says that this payment has been made ('ktp
 * ditahan sampai dibayar', 'langsung bayar').
 */
export function findPayAlone(text: string): DoubtHit[] {
  const { text: read } = hideOffTopic(text, '')
  const rest = read
    .replace(THANKS, ' ')
    .replace(PLACED, ' ; ')
    .replace(re2(`\\b${DONE}\\s+(?:(?:lunas|semua|saya|sy|dia|tamunya)\\s+)*${PAY_VERB}`), ' ; ')
    .replace(re2(`\\b${PAY_VERB}\\s*[:=]?\\s*(?:(?:${DONE}|semua(?:nya)?)\\s+)*(?:${HOW}|lunas(?![a-z]))`), ' ; ')
    .replace(re2(`\\b${THING}\\s+(?:${DONE}\\s+)?(?:di)?(?:kasih|serah)(?:kan|in)?(?![a-z])|\\b(?:di)?(?:kasih|serah)(?:kan|in)?\\s+${THING}`), ' ; ')
  const found = PAY_ALONE.exec(rest)
  return found ? [{ kind: 'later', word: found[0] }] : []
}

/** the day word does not say when the money comes */
const apart = (before: string) => (!PAYS_BEFORE.test(before) || PAID_BEFORE.test(before)) && !CONDITION_BEFORE.test(before)

/** 0 = the message need not say anything more; 1 = its rent is called paid ('250rb sudah bayar'); 2 = 'lunas' */
type Settled = 0 | 1 | 2

interface OffTopic {
  pattern: RegExp
  /** how plainly the rent must be called paid before the phrase is let go */
  settled?: Settled
  /** the words around it do not make it speak of a payment */
  fits?: (before: string, after: string, phrase: string) => boolean
}

const offTopic = (source: string, fits?: OffTopic['fits'], settled: Settled = 0): OffTopic => ({ pattern: new RegExp(source, 'g'), fits, settled })

const OFF_TOPIC: readonly OffTopic[] = [
  // ---- the days of the stay ----
  // 'hari ini dan besok', '1 malam dan besok'. 'dan besok tf' without a sum, or a second sum, may be a payment to come
  offTopic(
    `(?:\\b(?:hari|hr|malam|mlm)\\s+ini|(?<=(?:\\d|\\bsatu)\\s*(?:malam|mlm|hari|hr)))\\s*(?:dan|&|\\+|sama|-|–)\\s*${DAY_AHEAD}(?:\\s+${DAY_PART})?(?![a-z])`,
    (before, after) => apart(before) && !PAID_SUM_BEFORE.test(before) && (!PAYS_NEXT.test(after) || (PAYS_SUM_NEXT.test(after) && !re(SUM).test(before))),
  ),
  // 'tgl 28 sampai 31'; 'tgl 5-1' is the 5th of January
  offTopic(
    `\\b(?:tgl|tanggal)\\.?\\s*\\d{1,2}(?:\\s*${MONTH}|\\/\\d{1,2})?\\s*(?:-|–|—|${UNTIL}|ke)\\s*(?:(?:tgl|tanggal)\\.?\\s*)?\\d{1,2}(?![\\d/]|[.,]\\d)(?:\\s*${MONTH})?(?!\\s*(?:rb|ribu|k|jt|juta)(?![a-z]))`,
    (before, after, phrase) => {
      const days = /(\d{1,2})\s*[-–—]\s*(\d{1,2})$/.exec(phrase)
      if (days && !phrase.includes('/')) {
        const [first, last] = [Number(days[1]), Number(days[2])]
        if (last <= first && !(first >= 25 && last <= 7)) return false
      }
      return apart(before) || SUM_NEXT.test(after)
    },
  ),
  offTopic(
    `(?<!nya )(?<![a-z])${UNTIL}\\s*(?:(?:hari|hr)\\s+)?(?:${DAY_AHEAD}|${NEXT_PERIOD}|${DAY_NAME}|minggu|${ON_DAY}(?:\\s*${MONTH})?)(?:\\s+${DAY_PART})?(?![a-z])`,
    // 'bayar sampai besok' without a sum may be how long the guest has to pay
    (before, after) => !CONDITION_BEFORE.test(before) && (apart(before) || SUM_NEXT.test(after)) && !/^\s*baru(?![a-z])/.test(after),
  ),
  offTopic(
    `\\b(?:${SOON}|${NEXT_PERIOD})(?:\\s+${DAY_PART})?\\s+(?:(?:dia|orangnya|tamunya|tamu|katanya|juga|mau|akan|rencana(?:nya)?)\\s+)*(?:${LEAVES}|datang|nginap|menginap|${STAYS_ON}|(?:mau|pengen|pingin|ingin)\\s+(?:(?:ke\\s?sini|datang|nginap|menginap|sewa|booking|pesan)\\s+)?lagi)(?:\\s+lagi)?(?:\\s+(?:jam\\s+\\d{1,2}(?!\\d)|${ON_DAY}))?(?![a-z])`,
    (before, after, phrase) =>
      apart(before) &&
      !MONEY_AFTER.test(after) &&
      !SUM_BEFORE.test(before) &&
      // '250rb cash nanti keluar': only a written day tells that the leaving is meant
      ((!PAID_SUM_BEFORE.test(before) && !CASH_SUM_BEFORE.test(before)) || new RegExp(`${ON_DAY}|mau\\s+lagi`).test(phrase)),
  ),
  offTopic(
    `\\b(?:${ARRIVES}|${LEAVES})(?:nya)?\\s+(?:${ROOM_WORD}\\s*)?(?:${ROOM_CODE}\\s+)?(?:(?:nanti|pada|di|hari|hr)\\s+)*(?:${SOON}|${DAY_NAME}|${ON_DAY})(?:\\s+${DAY_PART})?(?![a-z])`,
    // 'uang masuk besok', '250rb masuk besok': the money comes tomorrow
    // and so does a transfer ('400rb qris masuk besok'), but not cash
    (before, after, phrase) =>
      apart(before) && !MONEY_BEFORE.test(before) && !SUM_BEFORE.test(before) && !PAYS_NEXT.test(after) && !(/^masuk/.test(phrase) && SENT.test(clauseBefore(before))),
  ),
  // 'sudah tf 250rb besok masuk': the guest or the transfer? Only 'lunas' settles that; cash does not arrive later
  offTopic(
    `\\b${SOON}(?:\\s+${DAY_PART})?\\s+masuk(?![a-z])`,
    (before, after) => apart(before) && !MONEY_AFTER.test(after) && re(`\\d\\s*(?:rb|ribu|k|jt|juta)?\\s+${METHOD}\\s*[,;.\\n]\\s*$`).test(before) && !/\b(?:di)?(?:tf|tfr|trf|transfer|qris)/.test(before),
  ),
  offTopic(`\\b${SOON}(?:\\s+${DAY_PART})?\\s+masuk(?![a-z])`, (before, after) => apart(before) && !MONEY_AFTER.test(after) && !/\b(?:di)?(?:tf|tfr|trf|transfer|qris)/.test(before), 1),
  offTopic(`\\b${SOON}(?:\\s+${DAY_PART})?\\s+masuk(?![a-z])`, (before, after) => apart(before) && !MONEY_AFTER.test(after) && !SENT.test(before), 2),
  // 'besok sewa 600rb cash', 'besok 2 malam': the day the stay begins
  offTopic(
    `\\b${DAY_AHEAD}(?:\\s+${DAY_PART})?\\s+(?=(?:sewa|(?:\\d{1,2}|satu)\\s*${LENGTH}|${ROOM_WORD}))`,
    (before, after) => {
      if (!apart(before) || PAID_SUM_BEFORE.test(before) || re(`(?:${SUM}|${METHOD})\\s*$`).test(before)) return false
      const clause = after.split(/[\n;]|[.,](?!\d)/)[0]
      const pay = re(`\\b${PAY}`).exec(clause)
      const sum = re(SUM).exec(clause)
      return !pay || (sum !== null && sum.index < pay.index)
    },
  ),
  offTopic(`\\b(?:untuk|utk|buat)\\s+(?:(?:hari|hr)\\s+)?${DAY_AHEAD}(?![a-z])`, (before, after) => !MONEY_BEFORE.test(before) && !PAYS_NEXT.test(after)),
  // a longer stay to come; 'nanti ditambah' and a bare 'nanti tambah lagi' may be money, unless the rent is 'lunas'
  offTopic(
    `\\b(?:(?:${SOON}|mau|akan|mungkin|rencana(?:nya)?)\\s+)*(?:tambah|nambah|extend|perpanjang)\\s+(?:(?:\\d{1,2}|satu|dua|tiga|lagi)\\s*)?${LENGTH}(?:\\s+lagi(?![a-z]))?`,
    (before, after) => apart(before) && !SUM_BEFORE.test(before) && !PAID_SUM_BEFORE.test(before) && !MONEY_AFTER.test(after),
  ),
  offTopic(`\\b(?:(?:${SOON}|mau|akan|mungkin)\\s+)*(?:tambah|nambah)\\s+lagi(?![a-z])`, (before, after) => apart(before) && !MONEY_AFTER.test(after), 2),
  // ---- a card, a key, a motorbike ----
  offTopic(
    `\\b${THING}(?:\\s+(?:masih|juga|jg|asli|(?:dan|sama|&)\\s+${THING}))*\\s+(?:${NOT_YET}|${NEG}|${SOON}|(?:me)?nyusul|belakangan|pending|tunggu)(?![a-z])(?:\\s+(?:di)?(?:${HANDLED}|ada(?![a-z])))?`,
    (before, after, phrase) => !MONEY_BEFORE.test(before) && (re(`(?:${NOT_YET}|${NEG})\\s+(?:di)?${HANDLED}$`).test(phrase) ? !SUM_NEXT.test(after) : !MONEY_AFTER.test(after)),
  ),
  offTopic(
    `\\b(?:${NOT_YET}|${NEG}|${SOON}|tunggu|nunggu)(?:\\s+${DAY_PART})?(?:\\s+(?:baru|saya|sy|mau|akan|dia|masih|lagi))*\\s+(?:(?:di)?(?:${HANDLED}|ada)\\s+)?${THING}`,
    (before, after) => apart(before) && !MONEY_AFTER.test(after),
  ),
  // 'titip 100rb' and 'titip motor 10rb' are money
  offTopic(`\\b(?:di)?titip(?:kan|in)?\\s+${THING}(?:\\s+(?:dan|sama|&)\\s+${THING})*`, (_, after) => !SUM_NEXT.test(after)),
  offTopic(`\\b${THING}\\s+(?:(?:juga|mau|${DONE})\\s+)*(?:di)?titip(?:kan|in|an)?(?![a-z])`, (before, after) => !MONEY_BEFORE.test(before) && !SUM_NEXT.test(after)),
  // ---- the room, the guest, the receipt ----
  offTopic(`(?:\\b(?:${ROOM_WORD}|lantai|rumah|pintu)\\s*(?:(?:nomor|no)\\.?\\s*)?(?:${ROOM_CODE}|\\d{1,3}(?![a-z0-9]))?|(?<![a-z0-9])${ROOM_CODE})\\s*(?:(?:yang|yg|di|sebelah|bagian|paling)\\s+)*\\b(?:depan|dpn)(?![a-z])`),
  offTopic(
    `\\b(?:dulu|dlu)(?:nya)?\\s+(?:(?:juga|dia|memang|${DONE})\\s+)*(?:pernah|sering|tinggal|nginap|menginap|ngekos|langganan)(?![a-z])|\\b(?:pernah|sering)\\s+(?:nginap|menginap|tinggal)(?:\\s+(?:di|ke)\\s?sini)?\\s+(?:dulu|dlu)(?![a-z])`,
    (before, after) => apart(before) && !SUM_BEFORE.test(before) && !MONEY_AFTER.test(after),
  ),
  // 'akhirnya jadi masuk' = finally; 'di akhir', 'bayar akhirnya' = when the stay ends
  offTopic(
    `\\bakhirnya\\s+(?=(?:jadi|pilih|ambil|mau|masuk|nginap|menginap|check\\s?-?in|cekin|pindah|dapat|dia|tamu)(?![a-z]))`,
    (before, after) => apart(before) && !/\b(?:di|pada)\s*$/.test(before) && !re(`^\\s*(?:jadi|mau|dia|tamu)(?:nya)?\\s+${PAY}`).test(after),
  ),
  offTopic(`\\bbon(?:nya)?\\s+${DONE}\\s+(?:di)?(?:kasih|beri|kirim|tulis|buat|foto|ambil)(?:kan|in)?(?![a-z])|\\b${DONE}\\s+(?:di)?(?:kasih|beri|kirim|tulis|buat|foto)(?:kan|in)?\\s+bon(?:nya)?(?![a-z])`),
  offTopic(`\\b${DONE}\\s+(?:di)?proses(?![a-z])`, undefined, 1),
  offTopic(`\\b(?:orang|tamu)(?:nya)?\\s+(?:masih\\s+)?${NOT_YET}\\s+(?:datang|tiba|tidur|makan|${LEAVES})(?![a-z])`),
]

const CLAUSE_BREAK = /([;\n]|[.,](?!\d))/
/** a clause of its own about these is not about the rent. Not 'belum masuk': that may be the transfer. */
/** these say that something did not go through or is put off, whatever the clause is about */
const HARD_DOUBT = /\b(?:gagal|batal(?:kan)?|cancel|(?:me)?nyusul|janji[a-z]*|i[zj]in|maksimal|maks|tenggang|telat|terlambat)(?![a-z])/
/** a guest who has 'not yet' done something: only what offTopic names (datang, tidur) is not about the money */
const GUEST_NOT_YET = re(`\\b(?:tamu|orang)(?:nya)?(?![a-z])[^\\n]*\\b${NOT_YET}(?![a-z])`)
const TOPIC = re(`\\b(?:${THING}|tamu(?:nya)?|orangnya|${LEAVES}|nginap|menginap|jadi\\s+masuk|(?:kamar|kmr)(?:nya)?\\s+(?:[a-z]+\\s+){0,2}(?:di)?(?:bersih(?:kan|in)?|sapu|pel|rapi(?:kan|in)?|siap(?:kan|in)?|beres(?:kan|in)?))(?![a-z])`)
const MONEY_TALK = re(
  `\\b(?:${PAY}|[a-z]*lunas|uang[a-z]*|duit[a-z]*|dana[a-z]*|sewa[a-z]*|harga[a-z]*|total[a-z]*|depo[a-z]*|jaminan[a-z]*|dp[a-z]*|d\\.p|panj[ae]r[a-z]*|sisa[a-z]*|kurang[a-z]*|krg|baru|bon|[a-z]*utang|[a-z]*tunggak[a-z]*|[a-z]*cicil[a-z]*|[a-z]*angsur[a-z]*|tagih[a-z]*|bukti|struk|gajian|pas|saat|ketika|kalau|kalo|klo|${METHOD})(?![a-z])|\\d{3}|\\d\\s*(?:rb|ribu|k|jt|juta)(?![a-z])|${NOT_YET}\\s+masuk`,
)

/** what the message itself says of its rent, in one clause with a sum: 'lunas', 'sudah bayar', or neither */
function settledIn(text: string): Settled {
  let best: Settled = 0
  for (const clause of text.split(CLAUSE_BREAK)) {
    if (!/\d{3}|\d\s*(?:rb|ribu|k|jt|juta)(?![a-z])/.test(clause)) continue
    if (re(`(?<!(?:${NOT_YET}|${NEG}) )\\blunas(?![a-z])`).test(clause)) return 2
    if (re(`\\b${DONE}\\s+(?:di)?${PAY}`).test(clause)) best = 1
  }
  return best
}

export interface OffTopicRead {
  text: string
  hidden: string[]
  /** the hidden phrases that carried a doubt marker, as they stand in the message: they must be shown to the person */
  quoted: string[]
}

/** a doubt marker stands in the part of the text from `start` to `end`, or reaches into it */
export function doubtIn(text: string, start: number, end: number): boolean {
  return PAYMENT_DOUBT_MARKERS.some(({ pattern }) => {
    for (const m of text.matchAll(new RegExp(pattern.source, 'g'))) if (m.index < end && m.index + m[0].length > start) return true
    return false
  })
}

const FIRST_MARK = 0xe000
const MARKS = /[\ue000-\uf8ff]/g

/** the text without any character used as a mark below */
export const withoutMarks = (text: string) => text.replace(MARKS, ' ')

/** 'bayar 400rb tgl 31': the day a payment was made, when `paidDay` knows it as one that has come */
const PAY_DATE = re2(`\\b(?:pada\\s+|di\\s+)?(?:tgl|tanggal)\\.?\\s*\\d{1,2}(?:\\s*${MONTH}|\\/\\d{1,2})?(?![\\d/a-z])(?!\\s*(?:-|–|—|${UNTIL}|ke)\\s*(?:(?:tgl|tanggal)\\.?\\s*)?\\d)`)

/**
 * The text with every phrase that is not about money taken out: one mark stands in its place, `hidden` holds the phrases
 * so that showHidden can put them back (the dates of the stay are read there), and `quoted` those that carried a doubt.
 * `rentText` is the text the rent is looked up in, when that is not all of it (words about a paid deposit say nothing
 * about the rent). `paidDay` tells whether the day written beside a payment has come; such a day is read, not quoted.
 */
export function hideOffTopic(text: string, rentText: string = text, paidDay?: (written: string) => boolean): OffTopicRead {
  const settled = settledIn(rentText)
  const hidden: string[] = []
  const quoted: string[] = []
  const hide = (phrase: string, doubted: boolean) => {
    if (hidden.length >= 1_000) return phrase
    hidden.push(phrase)
    if (doubted) quoted.push(showHidden(phrase, hidden).replace(/\s+/g, ' ').trim())
    return ` ${String.fromCharCode(FIRST_MARK + hidden.length - 1)} `
  }
  let out = text
  if (paidDay) out = out.replace(PAY_DATE, (day: string, at: number, all: string) => (PAID_SUM_BEFORE.test(all.slice(Math.max(0, at - 200), at)) && paidDay(day) ? hide(day, false) : day))
  for (const { pattern, fits, settled: needed = 0 } of OFF_TOPIC) {
    if (settled < needed) continue
    out = out.replace(pattern, (phrase: string, ...args: unknown[]) => {
      const at = args.findIndex((a) => typeof a === 'number')
      const [offset, all] = [args[at] as number, args[at + 1] as string]
      const before = all.slice(Math.max(0, offset - 200), offset)
      const after = all.slice(offset + phrase.length)
      if (fits && !fits(before, after, phrase)) return phrase
      if (speaksOfPaying(clauseBefore(before)) || speaksOfPaying(clauseAfter(after))) return phrase
      return hide(phrase, doubtIn(all, offset, offset + phrase.length))
    })
  }
  if (settled > 0) {
    out = out
      .split(CLAUSE_BREAK)
      .map((clause) =>
        TOPIC.test(clause) && !MONEY_TALK.test(clause) && !speaksOfPaying(clause) && !HARD_DOUBT.test(clause) && !GUEST_NOT_YET.test(clause) ? hide(clause, doubtIn(clause, 0, clause.length)) : clause,
      )
      .join('')
  }
  return { text: out, hidden, quoted }
}

/** the hidden phrases put back (a hidden clause may hold marks itself) */
export function showHidden(text: string, hidden: readonly string[]): string {
  return text.replace(MARKS, (mark) => {
    const phrase = hidden[mark.charCodeAt(0) - FIRST_MARK]
    return phrase === undefined ? ' ' : showHidden(phrase, hidden)
  })
}

/** every marker the text carries (one hit per marker), leaving out the phrases that are not about money */
export function findPaymentDoubts(text: string): DoubtHit[] {
  const read = hideOffTopic(text, '').text
  return PAYMENT_DOUBT_MARKERS.flatMap(({ kind, pattern }) => {
    const found = pattern.exec(read)
    return found ? [{ kind, word: withoutMarks(found[0]).replace(/\s+/g, ' ').trim() }] : []
  })
}
