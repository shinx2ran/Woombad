// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ToastProvider } from '../../../components/ui'

const build = vi.fn()
vi.mock('../../../hooks/useOrg', () => ({ useOrg: () => ({ repo: {} }) }))
vi.mock('./photoBackup', async (orig) => ({ ...(await orig<typeof import('./photoBackup')>()), buildPhotoBackup: (...a: unknown[]) => build(...a) }))

import { PhotoBackupButton } from './PhotoBackupButton'

const renderButton = () =>
  render(
    <ToastProvider>
      <PhotoBackupButton />
    </ToastProvider>,
  )

describe('PhotoBackupButton', () => {
  afterEach(() => {
    cleanup()
    build.mockReset()
  })

  it('says so when there are no photos and starts no download', async () => {
    build.mockResolvedValue({ zip: null, total: 0, ok: 0, failed: 0 })
    const create = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create }))
    renderButton()
    fireEvent.click(screen.getByRole('button', { name: 'Unduh foto KTP & struk (ZIP)' }))
    expect(await screen.findByText('Belum ada foto untuk diunduh.')).toBeTruthy()
    expect(create).not.toHaveBeenCalled()
  })

  it('fetches with a timeout signal so a stalled photo becomes a failed one', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
    build.mockImplementation(async (_r, fetchFn: (u: string) => Promise<unknown>) => {
      await fetchFn('https://files.test/a.jpg')
      return { zip: null, total: 0, ok: 0, failed: 0 }
    })
    renderButton()
    fireEvent.click(screen.getByRole('button'))
    await screen.findByText('Belum ada foto untuk diunduh.')
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
    vi.unstubAllGlobals()
  })

  it('downloads the ZIP as woombad-foto-cadangan-online-<date>.zip and counts failures in the toast', async () => {
    build.mockResolvedValue({ zip: new Uint8Array([1, 2, 3]), total: 4, ok: 3, failed: 1 })
    const create = vi.fn(() => 'blob:x')
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }))
    const names: string[] = []
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download)
    })
    renderButton()
    fireEvent.click(screen.getByRole('button'))
    expect(await screen.findByText('3 foto diunduh, 1 gagal')).toBeTruthy()
    expect(create).toHaveBeenCalledTimes(1)
    expect(names).toHaveLength(1)
    expect(names[0]).toMatch(/^woombad-foto-cadangan-online-\d{4}-\d{2}-\d{2}\.zip$/)
    click.mockRestore()
  })

  it('shows the progress while photos are fetched', async () => {
    let report: (d: number, t: number) => void = () => {}
    build.mockImplementation((_r, _f, onProgress) => {
      report = onProgress
      return new Promise(() => {})
    })
    renderButton()
    fireEvent.click(screen.getByRole('button'))
    expect(await screen.findByText('Menyiapkan daftar foto…')).toBeTruthy()
    const { act } = await import('@testing-library/react')
    act(() => report(12, 40))
    expect(screen.getByText('Mengambil foto 12/40…')).toBeTruthy()
  })

  it('shows the error when the size limit is hit', async () => {
    build.mockRejectedValue(new Error('Foto terlalu banyak'))
    renderButton()
    fireEvent.click(screen.getByRole('button'))
    expect(await screen.findByText('Foto terlalu banyak')).toBeTruthy()
  })
})
