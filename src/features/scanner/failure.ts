/**
 * What the person with a locked reader (DocumentScanner `engineLock`) is told when a Claude read fails: one sentence
 * that says what to do. The function's own wording speaks to the owner (credit, keys, "Di HP"), so it is not shown.
 * Pure.
 */
export interface ScanFailure {
  message: string
  /** true: "Coba lagi" goes back to the photo buttons; false: it sends the same photo again */
  retake: boolean
}

export const NO_SIGNAL_MESSAGE = 'Tidak ada sinyal. Foto KTP hanya bisa dibaca saat ada sinyal. Isi nama dan NIK dengan mengetik.'

const LOST_SIGNAL: ScanFailure = { message: 'Sinyal terputus. Pindah ke tempat yang sinyalnya kuat, lalu tekan Coba lagi.', retake: false }
const BAD_PHOTO: ScanFailure = { message: 'Foto ini tidak bisa dibaca. Tekan Coba lagi, lalu foto ulang KTP-nya di tempat yang terang.', retake: true }
const SIGN_IN: ScanFailure = { message: 'Anda perlu masuk lagi. Tekan Isi dengan mengetik, lalu beri tahu pemilik.', retake: false }
const UNAVAILABLE: ScanFailure = { message: 'Baca KTP sedang tidak bisa dipakai. Tekan Isi dengan mengetik, lalu beri tahu pemilik.', retake: false }
const TRY_AGAIN: ScanFailure = { message: 'KTP belum terbaca. Tunggu sebentar, lalu tekan Coba lagi.', retake: false }

const BY_CODE: Record<string, ScanFailure> = {
  offline: LOST_SIGNAL,
  format: BAD_PHOTO,
  too_large: BAD_PHOTO,
  bad_request: BAD_PHOTO,
  refused: BAD_PHOTO,
  unreadable: BAD_PHOTO,
  unauthorized: SIGN_IN,
  forbidden: UNAVAILABLE,
  not_configured: UNAVAILABLE,
  not_deployed: UNAVAILABLE,
}

/** `err` as thrown by the Claude reader (ScanRequestError carries a `code`; anything else is "try again"). */
export function plainScanFailure(err: unknown): ScanFailure {
  const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : ''
  return Object.hasOwn(BY_CODE, code) ? BY_CODE[code] : TRY_AGAIN
}
