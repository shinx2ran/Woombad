import { describe, expect, it } from 'vitest'
import { effectiveEngine, orgScanEngine, planScan } from './engine'

// SPEC 7.19: the organisation's default reader, read tolerantly; Claude needs the network
describe('orgScanEngine', () => {
  it('reads the saved value, and Claude for anything else (an older server or backup has no column)', () => {
    expect(orgScanEngine('tesseract')).toBe('tesseract')
    expect(orgScanEngine('claude')).toBe('claude')
    expect(orgScanEngine(undefined)).toBe('claude')
    expect(orgScanEngine(null)).toBe('claude')
    expect(orgScanEngine('gemini')).toBe('claude')
  })
})

describe('effectiveEngine', () => {
  it('runs the chosen reader when online', () => {
    expect(effectiveEngine('claude', true)).toEqual({ engine: 'claude', fallback: null })
    expect(effectiveEngine('tesseract', true)).toEqual({ engine: 'tesseract', fallback: null })
  })

  it('offline, Claude falls back to the device and says why; the device reader is unaffected', () => {
    expect(effectiveEngine('claude', false)).toEqual({ engine: 'tesseract', fallback: 'offline' })
    expect(effectiveEngine('tesseract', false)).toEqual({ engine: 'tesseract', fallback: null })
  })
})

// a locked reader ("Hanya input"): Claude or nothing, whatever was picked or saved
describe('planScan', () => {
  const base = { chosen: null, orgDefault: 'claude', online: true, demo: false } as const

  it('locked: Claude without a switch, ignoring the organisation default and any pick', () => {
    for (const orgDefault of ['claude', 'tesseract'] as const) {
      for (const chosen of [null, 'claude', 'tesseract'] as const) {
        expect(planScan({ ...base, lock: 'claude', orgDefault, chosen })).toEqual({ status: 'read', engine: 'claude', fallback: null, switchable: false })
      }
    }
  })

  it('locked and offline: nothing is read, never the on-device reader', () => {
    expect(planScan({ ...base, lock: 'claude', orgDefault: 'tesseract', chosen: 'tesseract', online: false })).toEqual({ status: 'no_signal' })
    // Mode Demo's sample needs no network
    expect(planScan({ ...base, lock: 'claude', online: false, demo: true })).toMatchObject({ status: 'read', engine: 'claude' })
  })

  it('unlocked: the pick, else the organisation default, with the on-device fallback offline', () => {
    expect(planScan({ ...base, orgDefault: 'tesseract' })).toEqual({ status: 'read', engine: 'tesseract', fallback: null, switchable: true })
    expect(planScan({ ...base, orgDefault: 'tesseract', chosen: 'claude' })).toMatchObject({ engine: 'claude', switchable: true })
    expect(planScan({ ...base, online: false })).toEqual({ status: 'read', engine: 'tesseract', fallback: 'offline', switchable: true })
  })
})
