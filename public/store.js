// Minimal IndexedDB wrapper. Everything a mentor enters lives here first; the
// server is only ever a copy. Survives closing the browser / app.
const DB_NAME = 'hmis-mentorship';
let dbp;
function open() {
  dbp ||= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('visits')) db.createObjectStore('visits', { keyPath: 'id' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}
async function run(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
export const kvGet = (k) => run('kv', 'readonly', (s) => s.get(k));
export const kvSet = (k, v) => run('kv', 'readwrite', (s) => s.put(v, k));
export const kvDel = (k) => run('kv', 'readwrite', (s) => s.delete(k));
export const visitGet = (id) => run('visits', 'readonly', (s) => s.get(id));
export const visitPut = (v) => run('visits', 'readwrite', (s) => s.put(v));
export const visitDel = (id) => run('visits', 'readwrite', (s) => s.delete(id));
export const visitAll = () => run('visits', 'readonly', (s) => s.getAll());
export async function persistStorage() {
  try { if (navigator.storage?.persist) return await navigator.storage.persist(); } catch {}
  return false;
}

// Serialise read-modify-write of visit records between the editor's autosave and
// the background sync so neither overwrites the other's fields.
let chain = Promise.resolve();
export function withLock(fn) {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}
