/**
 * Кэш исходных PBF-тайлов OpenFreeMap в IndexedDB.
 *
 * Позволяет не скачивать повторно уже посещённые тайлы (и быстрее возвращаться
 * к ним). Все операции безопасно деградируют, если IndexedDB недоступна
 * (приватный режим, ограничения браузера).
 */

const DB_NAME = 'moscow3d_tiles_v1';
const DB_VERSION = 1;
const STORE = 'tiles';
const MAX_ENTRIES = 600;

interface StoredTile {
  buf: ArrayBuffer;
  ts: number;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
let putCounter = 0;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined') {
    dbPromise = Promise.resolve(null);
    return dbPromise;
  }
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE);
          store.createIndex('ts', 'ts', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

export async function cacheGetTile(id: string): Promise<ArrayBuffer | null> {
  const db = await openDb();
  if (!db) return null;
  try {
    const tx = db.transaction(STORE, 'readonly');
    const store = tx.objectStore(STORE);
    const value = (await requestToPromise(store.get(id))) as StoredTile | undefined;
    if (value && value.buf instanceof ArrayBuffer && value.buf.byteLength > 0) return value.buf;
    return null;
  } catch {
    return null;
  }
}

export async function cachePutTile(id: string, buffer: ArrayBuffer): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put({ buf: buffer, ts: Date.now() } satisfies StoredTile, id);
    putCounter++;
    if (putCounter % 40 === 0) void pruneOld(db);
  } catch {
    // кэш не критичен
  }
}

async function pruneOld(db: IDBDatabase): Promise<void> {
  try {
    const count = await requestToPromise(db.transaction(STORE, 'readonly').objectStore(STORE).count());
    if (count == null || count <= MAX_ENTRIES) return;
    const toDelete = count - MAX_ENTRIES + 20;
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const index = store.index('ts');
    const req = index.openCursor();
    let removed = 0;
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor || removed >= toDelete) return;
      store.delete(cursor.primaryKey);
      removed++;
      cursor.continue();
    };
  } catch {
    // ignore
  }
}
