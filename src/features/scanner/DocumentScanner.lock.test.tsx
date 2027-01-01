// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ToastProvider } from '../../components/ui'
import { ScanRequestError } from '../expenses/scanNota'
import { DEMO_KTP_SCAN_RESULT, interpretClaudeScan } from './claudeScan'
import { NO_SIGNAL_MESSAGE, plainScanFailure } from './failure'
import { recognizeDocument, type DocumentScanResult } from './ocr'
import type { ScanEngineContext } from './useScanEngine'

// A locked reader (engineLock, always for a "Hanya input" member): Claude or nothing. The on-device reader's entry point
// is watched (`recognizeDocument`), and tesseract.js too in case another path ever loads it.
const tesseract = vi.hoisted(() => ({ loaded: 0 }))
vi.mock('tesseract.js', () => {
  tesseract.loaded += 1
  return { createWorker: vi.fn() }
})
vi.mock('./ocr', async (importOriginal) => ({ ...(await importOriginal<typeof import('./ocr')>()), recognizeDocument: vi.fn() }))
vi.mock('./claudeScan', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./claudeScan')>()
  return { ...actual, recognizeDocumentWithClaude: vi.fn() }
})
const engine: ScanEngineContext = {
  orgId: 'org-1',
  defaultEngine: 'tesseract',
  isLocalMode: false,
  showsCost: false,
  online: true,
  inputOnly: true,
  recordClaudeScan: vi.fn(async () => undefined),
}
vi.mock('./useScanEngine', () => ({ useScanEngine: () => engine }))

import { recognizeDocumentWithClaude } from './claudeScan'
import { DocumentScanner } from './DocumentScanner'
import { KtpScanButton } from './KtpScanButton'
import { ktpScanValues } from './ktpScanValues'

const claude = vi.mocked(recognizeDocumentWithClaude)
const onDevice = vi.mocked(recognizeDocument)
/** neither the on-device reader nor its library was touched */
const noOnDeviceReader = () => {
  expect(onDevice).not.toHaveBeenCalled()
  expect(tesseract.loaded).toBe(0)
}

function claudeResult(over: Partial<DocumentScanResult> = {}): DocumentScanResult {
  const read = interpretClaudeScan(DEMO_KTP_SCAN_RESULT)
  return { ...read, text: '', ocrConfidence: null, image: new Blob(['jpg'], { type: 'image/jpeg' }), engine: 'claude', cost: null, ...over }
}

const photo = () => new File(['x'], 'doc.jpg', { type: 'image/jpeg' })
const pickFile = () => fireEvent.change(screen.getByTestId('scanner-file-input'), { target: { files: [photo()] } })
const show = (ui: React.ReactNode) => render(<ToastProvider>{ui}</ToastProvider>)

beforeEach(() => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:preview'), revokeObjectURL: vi.fn() }))
})
afterEach(() => {
  cleanup()
  claude.mockReset()
  onDevice.mockReset()
  Object.assign(engine, { defaultEngine: 'tesseract', isLocalMode: false, online: true, inputOnly: true })
  vi.unstubAllGlobals()
})

describe('DocumentScanner with a locked reader', () => {
  it('has no reader switch, ignores the organisation default, reads with Claude and says "Pakai data ini"', async () => {
    claude.mockResolvedValue(claudeResult())
    const onApply = vi.fn()
    show(<DocumentScanner engineLock="claude" onApply={onApply} onCancel={() => undefined} />)
    expect(screen.queryByTestId('scanner-engine')).toBeNull()
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.getByRole('button', { name: 'Foto KTP' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Pilih dari galeri' })).toBeTruthy()
    pickFile()
    await waitFor(() => expect(screen.getByText('Periksa data KTP')).toBeTruthy())
    expect(claude).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Pakai data ini' }))
    expect(onApply.mock.calls[0][0]).toMatchObject({ nik: '3273012505900002', full_name: 'Budi Santoso' })
    noOnDeviceReader()
  })

  it('a "Hanya input" member is locked even when the caller passes nothing; others keep the switch', () => {
    const { unmount } = show(<DocumentScanner onApply={() => undefined} />)
    expect(screen.queryByTestId('scanner-engine')).toBeNull()
    unmount()
    engine.inputOnly = false
    show(<DocumentScanner onApply={() => undefined} />)
    expect(screen.getByTestId('scanner-engine')).toBeTruthy()
  })

  it('offline: says to type instead, with one button to close and nothing to pick a photo with', () => {
    engine.online = false
    const onCancel = vi.fn()
    show(<DocumentScanner engineLock="claude" autoStart onApply={() => undefined} onCancel={onCancel} />)
    expect(screen.getByTestId('scanner-no-signal').textContent).toContain(NO_SIGNAL_MESSAGE)
    expect(screen.queryByTestId('scanner-file-input')).toBeNull()
    expect(screen.queryByTestId('scanner-camera-input')).toBeNull()
    expect(screen.getAllByRole('button')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button'))
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(claude).not.toHaveBeenCalled()
    noOnDeviceReader()
  })

  it('a failed read says what to do; "Coba lagi" sends the same photo once more, then asks for a new one', async () => {
    claude.mockRejectedValue(new ScanRequestError('upstream', 'Tidak dapat memeriksa keanggotaan.'))
    const onCancel = vi.fn()
    show(<DocumentScanner engineLock="claude" onApply={() => undefined} onCancel={onCancel} />)
    pickFile()
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(plainScanFailure({ code: 'upstream' }).message))
    expect(screen.queryByText(/keanggotaan/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Isi dengan mengetik' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    await waitFor(() => expect(claude).toHaveBeenCalledTimes(2))
    expect(claude.mock.calls[1][0]).toBe(claude.mock.calls[0][0])
    await waitFor(() => expect(screen.getByRole('button', { name: 'Coba lagi' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    expect(screen.getByRole('button', { name: 'Foto KTP' })).toBeTruthy()
    expect(claude).toHaveBeenCalledTimes(2)
    noOnDeviceReader()
  })

  it('an unrecognised document is a failed read too', async () => {
    claude.mockResolvedValue(claudeResult({ kind: 'unknown', prefill: { id_type: 'ktp' } }))
    const onCancel = vi.fn()
    show(<DocumentScanner engineLock="claude" onApply={() => undefined} onCancel={onCancel} />)
    pickFile()
    await waitFor(() => expect(screen.getByTestId('scanner-failed')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Pakai data ini' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Isi dengan mengetik' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})

describe('KtpScanButton', () => {
  it('opens the scanner and hands back name, NIK and the tenant fields, leaving a typed name alone', async () => {
    claude.mockResolvedValue(claudeResult())
    const onResult = vi.fn()
    show(<KtpScanButton engineLock="claude" current={{ fullName: 'Budi S' }} onResult={onResult} />)
    expect(screen.queryByTestId('document-scanner')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Foto KTP' }))
    pickFile()
    await waitFor(() => expect(screen.getByText('Periksa data KTP')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Pakai data ini' }))
    const [values, image] = onResult.mock.calls[0]
    // the typed name differs: left unticked in the review, so '' (keep what is typed)
    expect(values).toMatchObject({ fullName: '', nik: '3273012505900002', prefill: { id_type: 'ktp', nik: '3273012505900002', birth_date: '1990-05-25' } })
    expect(values.prefill.full_name).toBeUndefined()
    expect(image).toBeInstanceOf(Blob)
    expect(screen.queryByTestId('document-scanner')).toBeNull()
  })

  it('drops a number that is not a NIK', () => {
    expect(ktpScanValues({ id_type: 'ktp', nik: '327301', full_name: 'A' })).toEqual({ fullName: 'A', nik: '', prefill: { id_type: 'ktp', full_name: 'A' } })
    expect(ktpScanValues({ id_type: 'passport', id_number: 'N1234567' })).toEqual({ fullName: '', nik: '', prefill: { id_type: 'passport', id_number: 'N1234567' } })
  })
})
