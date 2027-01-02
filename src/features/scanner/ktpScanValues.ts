import type { ScanPrefill } from './types'

/** What a scan gave a short form: '' = not read, or left unticked in the review (keep what is typed). */
export interface KtpScanValues {
  fullName: string
  /** the KTP number; '' for a passport or another document */
  nik: string
  /** the accepted tenant fields (`ScanPrefill`: id_type, full_name, nik, birth_date, address, ...), ready for JSON */
  prefill: Record<string, string>
}

/** A NIK that is not 16 digits is dropped: it is not saved anywhere (waitlist.nik and the tenant form refuse it). */
export function ktpScanValues(prefill: ScanPrefill): KtpScanValues {
  const nik = prefill.id_type === 'ktp' && /^\d{16}$/.test(prefill.nik ?? '') ? (prefill.nik as string) : ''
  const plain = Object.fromEntries(Object.entries({ ...prefill, nik }).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== ''))
  return { fullName: prefill.full_name ?? '', nik, prefill: plain }
}
