/**
 * Small async key-value store for the offline mirror (SPEC 7.35). IndexedDB holds structured-clone values, which
 * localStorage cannot (5 MB, strings only). No library: the app needs five calls.
 */
export interface KvStore {
  get<T>(key: string): Promise<T | undefined>
  set(key: string, value: unknown): Promise<void>
  del(key: string): Promise<void>
  clear(): Promise<void>
}

/** Tests, and the fallback when IndexedDB is missing or refuses to open (some private windows). */
export class MemoryKvStore implements KvStore {
  private readonly map = new Map<string, unknown>()

  async get<T>(key: string): Promise<T | undefined> {
    return this.map.has(key) ? (structuredClone(this.map.get(key)) as T) : undefined
  }
  async set(key: string, value: unknown): Promise<void> {
    this.map.set(key, structuredClone(value))
  }
  async del(key: string): Promise<void> {
    this.map.delete(key)
  }
  async clear(): Promise<void> {
    this.map.clear()
  }
}

const DB_NAME = 'woombad-offline'
const STORE = 'kv'

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'))
  })
}

/** Some Safari / blocked-storage cases never answer an open: after this the store gives up (FallbackKvStore: memory). */
export const OPEN_TIMEOUT_MS = 2000

export class IndexedDbKvStore implements KvStore {
  private db: Promise<IDBDatabase> | null = null
  private readonly factory: Pick<IDBFactory, 'open'> | undefined
  private readonly openTimeoutMs: number

  constructor(factory?: Pick<IDBFactory, 'open'>, openTimeoutMs: number = OPEN_TIMEOUT_MS) {
    this.factory = factory
    this.openTimeoutMs = openTimeoutMs
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        settled = true
        reject(new Error('IndexedDB open timed out'))
      }, this.openTimeoutMs)
      const req = (this.factory ?? indexedDB).open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE)
      }
      req.onsuccess = () => {
        clearTimeout(timer)
        // an open that answers after the timeout is of no use any more: do not leave the connection open
        if (settled) req.result.close()
        else resolve(req.result)
      }
      req.onerror = () => {
        clearTimeout(timer)
        reject(req.error ?? new Error('IndexedDB open failed'))
      }
      req.onblocked = () => {
        clearTimeout(timer)
        reject(new Error('IndexedDB open blocked'))
      }
    })
    // a failed open is tried again on the next call
    this.db.catch(() => {
      this.db = null
    })
    return this.db
  }

  private async run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open()
    const tx = db.transaction(STORE, mode)
    const result = request(fn(tx.objectStore(STORE)))
    // resolve a write only once the transaction committed
    if (mode === 'readwrite') {
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
      })
    }
    return result
  }

  async get<T>(key: string): Promise<T | undefined> {
    return (await this.run('readonly', (s) => s.get(key))) as T | undefined
  }
  async set(key: string, value: unknown): Promise<void> {
    await this.run('readwrite', (s) => s.put(value, key))
  }
  async del(key: string): Promise<void> {
    await this.run('readwrite', (s) => s.delete(key))
  }
  async clear(): Promise<void> {
    await this.run('readwrite', (s) => s.clear())
  }
}

/**
 * IndexedDB when the browser has it; the first failure switches this session to memory, so a broken database costs
 * the offline copy but never an online read.
 */
export class FallbackKvStore implements KvStore {
  private active: KvStore
  private readonly memory = new MemoryKvStore()

  constructor(primary: KvStore | null) {
    this.active = primary ?? this.memory
  }

  private async call<T>(fn: (store: KvStore) => Promise<T>): Promise<T> {
    try {
      return await fn(this.active)
    } catch (err) {
      if (this.active === this.memory) throw err
      this.active = this.memory
      return fn(this.memory)
    }
  }

  get<T>(key: string): Promise<T | undefined> {
    return this.call((s) => s.get<T>(key))
  }
  set(key: string, value: unknown): Promise<void> {
    return this.call((s) => s.set(key, value))
  }
  del(key: string): Promise<void> {
    return this.call((s) => s.del(key))
  }
  clear(): Promise<void> {
    return this.call((s) => s.clear())
  }
}

let shared: KvStore | null = null

/** The device's offline store (one per page). */
export function getKvStore(): KvStore {
  if (!shared) {
    let primary: KvStore | null = null
    try {
      if (typeof indexedDB !== 'undefined') primary = new IndexedDbKvStore()
    } catch {
      primary = null
    }
    shared = new FallbackKvStore(primary)
  }
  return shared
}

/** Test helper. */
export function setKvStoreForTests(store: KvStore | null): void {
  shared = store
}
