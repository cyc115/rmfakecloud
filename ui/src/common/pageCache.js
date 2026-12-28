// What this browser keeps of the library, so a notebook opened before shows at once (and without a
// connection): IndexedDB, one store of {k, v, at}. Keys:
//   tree                 the file list's last answer
//   view:<doc>:<n>       page n's strokes, as GET edit/docs/<doc>/pages/<n> last answered
//   img:<doc>:<n>        {blob, pages}: page n as the plain reader last drew it, and the page count
// It is only ever a first look: the server is asked every time and its answer replaces the copy.
// Every call is safe where IndexedDB is missing or blocked: reads give null, writes do nothing.
const DB = "rmfc-pages", STORE = "kv";
// the oldest copies go beyond this many (a page's strokes or picture are ~20-200 KB)
export const MAX_ENTRIES = 400;

let opening = null;
function open() {
  opening ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "k" }).createIndex("at", "at");
    r.onsuccess = () => {
      r.result.onclose = () => { opening = null; };  // iOS drops connections of an app in the background
      resolve(r.result);
    };
    r.onerror = () => reject(r.error);
  }).catch((e) => { opening = null; throw e; });
  return opening;
}

async function run(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    let t;
    try { t = db.transaction(STORE, mode); } catch (e) { opening = null; reject(e); return; }
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req && req.result);
    t.onerror = t.onabort = () => reject(t.error);
  });
}

export const viewKey = (doc, n) => `view:${doc}:${n}`;
export const imgKey = (doc, n) => `img:${doc}:${n}`;

export async function cacheGet(k) {
  try { return (await run("readonly", (s) => s.get(k)))?.v ?? null; } catch { return null; }
}

let puts = 0;
export async function cachePut(k, v) {
  try {
    await run("readwrite", (s) => s.put({ k, v, at: Date.now() }));
    if (++puts % 25 === 1) await prune();
  } catch { /* full or blocked: the next open asks the server, as before */ }
}

async function prune() {
  let extra = (await run("readonly", (s) => s.count())) - MAX_ENTRIES;
  if (extra <= 0) return;
  await run("readwrite", (s) => {
    s.index("at").openCursor().onsuccess = (e) => {
      const c = e.target.result;
      if (!c || extra-- <= 0) return;
      c.delete(); c.continue();
    };
  });
}

// forget a document's pages (they were renumbered), or everything (sign-out)
export async function cacheForget(doc) {
  try {
    await run("readwrite", (s) => {
      if (doc === undefined) { s.clear(); return; }
      for (const p of [`view:${doc}:`, `img:${doc}:`]) s.delete(IDBKeyRange.bound(p, p + "\uffff"));
    });
  } catch { /* nothing kept */ }
}
