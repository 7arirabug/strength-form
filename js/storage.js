// Local session storage adapted from Bar Path (MIT).
const DB_NAME = 'barline-squat', DB_VERSION = 1;
let dbp = null;

function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('lifts')) d.createObjectStore('lifts', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.onblocked = () => rej(new Error('Close other tabs of this app and reload.'));
  });
  return dbp;
}

const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

async function run(stores, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(stores, mode);
    let out;
    Promise.resolve(fn(t)).then(v => { out = v; }, rej);
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('Storage was refused. The device may be out of space.'));
  });
}

const range = id => IDBKeyRange.bound(`${id}:`, `${id}:￿`);

/* blobs: { key: Blob } to write, { key: null } to delete. */
export function saveLift(rec, blobs = {}) {
  return run(['lifts', 'blobs'], 'readwrite', t => {
    t.objectStore('lifts').put(rec);
    const b = t.objectStore('blobs');
    for (const [k, v] of Object.entries(blobs)) v ? b.put(v, `${rec.id}:${k}`) : b.delete(`${rec.id}:${k}`);
  });
}

export function listLifts() {
  return run(['lifts'], 'readonly', t => req(t.objectStore('lifts').getAll()))
    .then(all => all.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.createdAt.localeCompare(a.createdAt)));
}

export const getLift = id => run(['lifts'], 'readonly', t => req(t.objectStore('lifts').get(id)));
export const getBlob = (id, k) => run(['blobs'], 'readonly', t => req(t.objectStore('blobs').get(`${id}:${k}`)));

export function deleteLift(id) {
  return run(['lifts', 'blobs'], 'readwrite', t => {
    t.objectStore('lifts').delete(id);
    t.objectStore('blobs').delete(range(id));
  });
}

