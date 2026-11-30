const DB_NAME = 'lumistack-cache';
const STORE_NAME = 'session-files';
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function cacheSessionFiles(mode: string, files: File[]): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(
      {
        updatedAt: Date.now(),
        files: files.map((f) => ({ name: f.name, type: f.type, blob: f as Blob })),
      },
      `last-${mode}`
    );
    await new Promise<void>((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  } catch {
    // Non-fatal: private browsing or quota exceeded
  }
}

export async function clearSessionCache(mode?: string): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    if (mode) tx.objectStore(STORE_NAME).delete(`last-${mode}`);
    else tx.objectStore(STORE_NAME).clear();
    db.close();
  } catch {
    // ignore
  }
}
