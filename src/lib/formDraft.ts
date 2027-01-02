/**
 * SPEC 7.38: what a "Hanya input" member typed into a form but did not save yet, kept on the phone, because a phone
 * with little memory closes the app behind their back. Text only (no photos, no ticks), for one day, removed on save, on
 * "Buang isian" and on sign-out (it can hold a NIK).
 */
import { useCallback, useEffect, useRef, useState } from 'react'

const PREFIX = 'woombad.draft.'
export const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000

function read<T>(key: string, maxAge: number = DRAFT_MAX_AGE_MS): T | null {
  try {
    const stored = JSON.parse(localStorage.getItem(PREFIX + key) ?? 'null') as { at: number; values: T } | null
    return stored && Date.now() - stored.at < maxAge ? stored.values : null
  } catch {
    return null
  }
}

function write(key: string, values: string | null): void {
  try {
    if (values === null) localStorage.removeItem(PREFIX + key)
    else localStorage.setItem(PREFIX + key, `{"at":${Date.now()},"values":${values}}`)
  } catch {
    /* a full or closed storage only costs the draft */
  }
}

/** What is kept under `key`, or null: for a sheet that stays mounted while closed (useFormDraft reads once). */
export const readDraft = <T>(key: string, maxAge: number = DRAFT_MAX_AGE_MS): T | null => read<T>(key, maxAge)

/** What is kept under the keys that start with `prefix`: `id` is the rest of the key. */
export function listDrafts<T>(prefix: string, maxAge: number = DRAFT_MAX_AGE_MS): { id: string; values: T }[] {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(PREFIX + prefix))
      .sort()
      .flatMap((key) => {
        const values = read<T>(key.slice(PREFIX.length), maxAge)
        return values ? [{ id: key.slice(PREFIX.length + prefix.length), values }] : []
      })
  } catch {
    return []
  }
}

export function saveDraft(key: string, values: object): void {
  write(key, JSON.stringify(values))
}

export function removeDraft(key: string): void {
  write(key, null)
}

export function clearAllDrafts(): void {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) localStorage.removeItem(key)
  } catch {
    /* nothing to remove */
  }
}

/**
 * `key` null = this form keeps no draft. `restored`: what was there when the form opened. `finish()` removes it for good
 * (saved, or thrown away): nothing is stored for this form after that.
 */
export function useFormDraft<T>(key: string | null) {
  const [restored] = useState<T | null>(() => (key ? read<T>(key) : null))
  const done = useRef(false)
  /** what is typed now; null = nothing worth keeping */
  const keep = useCallback(
    (json: string | null) => {
      if (key && !done.current) write(key, json)
    },
    [key],
  )
  const finish = useCallback(() => {
    done.current = true
    if (key) write(key, null)
  }, [key])
  return { restored, keep, finish }
}

/** Stores the form's values as they change (`draft.keep` of useFormDraft). */
export function useKeepDraft(keep: (json: string | null) => void, values: object | null): void {
  const json = values === null ? null : JSON.stringify(values)
  useEffect(() => keep(json), [keep, json])
}
