/**
 * A rupiah amount in Indonesian words ("tujuh ratus lima puluh ribu rupiah"), shown under money fields so a zero too
 * many is heard, not only seen. Pure; whole rupiah (rounded).
 */
const ONES = ['', 'satu', 'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh', 'delapan', 'sembilan', 'sepuluh', 'sebelas']
const SCALES: readonly [number, string][] = [
  [1_000_000_000_000, 'triliun'],
  [1_000_000_000, 'miliar'],
  [1_000_000, 'juta'],
]

function words(n: number): string {
  if (n < 12) return ONES[n]
  if (n < 20) return `${ONES[n - 10]} belas`
  if (n < 100) return join(`${ONES[Math.floor(n / 10)]} puluh`, words(n % 10))
  if (n < 200) return join('seratus', words(n - 100))
  if (n < 1000) return join(`${ONES[Math.floor(n / 100)]} ratus`, words(n % 100))
  if (n < 2000) return join('seribu', words(n - 1000))
  if (n < 1_000_000) return join(`${words(Math.floor(n / 1000))} ribu`, words(n % 1000))
  const [size, name] = SCALES.find(([s]) => n >= s)!
  return join(`${words(Math.floor(n / size))} ${name}`, words(n % size))
}

const join = (head: string, tail: string) => (tail ? `${head} ${tail}` : head)

/** '' for a value that is no finite number. */
export function terbilangRupiah(n: number): string {
  if (!Number.isFinite(n)) return ''
  const value = Math.round(Math.abs(n))
  const text = value === 0 ? 'nol' : words(value)
  return `${n < 0 && value !== 0 ? 'minus ' : ''}${text} rupiah`
}
