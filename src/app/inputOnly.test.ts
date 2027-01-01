import { describe, expect, it } from 'vitest'
import { INPUT_ONLY_HOME, isInputOnlyPath } from './inputOnly'

describe('isInputOnlyPath', () => {
  it('allows Catat, Sewa with everything below it, Daftar tunggu, Belum terkirim and Pengaturan', () => {
    expect(INPUT_ONLY_HOME).toBe('/catat')
    for (const path of ['/catat', '/catat/', '/sewa', '/sewa/', '/sewa/abc-123', '/belum-terkirim', '/pengaturan', '/pengaturan/', '/daftar-tunggu', '/daftar-tunggu/']) {
      expect(isInputOnlyPath(path), path).toBe(true)
    }
  })

  it('refuses every other page', () => {
    for (const path of ['/', '/dashboard', '/penyewa', '/penyewa/1', '/kos', '/kos/1', '/pengeluaran', '/laporan', '/laporan/historis', '/tanya', '/rencana', '/daftar-tunggu/1']) {
      expect(isInputOnlyPath(path), path).toBe(false)
    }
  })

  it('refuses the "Sewa baru" wizard: it saves money with no sentence and no "Tersimpan"; "Check-in" is on Catat (SPEC 7.38)', () => {
    expect(isInputOnlyPath('/sewa/baru')).toBe(false)
    expect(isInputOnlyPath('/sewa/baru/')).toBe(false)
  })

  it('does not take a longer name for an allowed page', () => {
    for (const path of ['/sewabaru', '/sewa-lama', '/catatan', '/pengaturan-lain', '/pengaturan/data', '/']) {
      expect(isInputOnlyPath(path), path).toBe(false)
    }
  })
})
