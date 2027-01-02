import { describe, expect, it } from 'vitest'
import { INPUT_ONLY_HOME, isInputOnlyPath } from './inputOnly'

describe('isInputOnlyPath', () => {
  it('allows Catat, one stay, Daftar tunggu, Belum terkirim and Pengaturan', () => {
    expect(INPUT_ONLY_HOME).toBe('/catat')
    for (const path of ['/catat', '/catat/', '/sewa/abc-123', '/sewa/abc-123/', '/sewa/3f2504e0-4f89-41d3-9a0c-0305e82c3301', '/sewa/baruna', '/belum-terkirim', '/pengaturan', '/pengaturan/', '/daftar-tunggu', '/daftar-tunggu/']) {
      expect(isInputOnlyPath(path), path).toBe(true)
    }
  })

  it('refuses every other page', () => {
    for (const path of ['/', '/dashboard', '/penyewa', '/penyewa/1', '/kos', '/kos/1', '/pengeluaran', '/laporan', '/laporan/historis', '/tanya', '/rencana', '/daftar-tunggu/1']) {
      expect(isInputOnlyPath(path), path).toBe(false)
    }
  })

  it('refuses the list of stays and everything below one stay, in any spelling (SPEC 7.38)', () => {
    for (const path of ['/sewa', '/sewa/', '/sewa//', '/Sewa', '/sewa/abc/rincian', '/sewa//abc', '/sewa/abc%2Fx']) expect(isInputOnlyPath(path), path).toBe(false)
  })

  it('refuses the "Sewa baru" wizard: it saves money with no sentence and no "Tersimpan"; "Check-in" is on Catat (SPEC 7.38)', () => {
    expect(isInputOnlyPath('/sewa/baru')).toBe(false)
    expect(isInputOnlyPath('/sewa/baru/')).toBe(false)
    // the router ignores case and decodes: these would open the wizard too
    for (const path of ['/sewa/BARU', '/sewa/Baru/', '/sewa/%62aru', '/sewa/bar%75']) expect(isInputOnlyPath(path), path).toBe(false)
  })

  it('does not take a longer name for an allowed page', () => {
    for (const path of ['/sewabaru', '/sewa-lama', '/catatan', '/pengaturan-lain', '/pengaturan/data', '/']) {
      expect(isInputOnlyPath(path), path).toBe(false)
    }
  })
})
