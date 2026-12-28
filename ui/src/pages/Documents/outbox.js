// Ink the server does not have yet. Every change in rm Edit goes to localStorage at once and leaves it
// when the server confirmed the save, so a page turn, a closed tab or a lost connection never waits for
// the network or loses a stroke. The editor saves the page it shows; sendAll() sends what other pages
// left behind, as soon as there is a connection (startOutbox).
//
// One entry per page: {added: [{p, st}], erased: [id], texts: [{s, x, y}], doc, n, pageId, error}.
// Keyed by page id once known, because page numbers move when pages are added or removed elsewhere;
// `error`: the server refused it for good; it stays, shows when the page is opened, and is not sent again.
//
// A save whose answer got lost may have reached the server. So nothing is sent before the page as it is
// now was read and strokes it already has were dropped (unsaved), and the server takes a save only on
// top of exactly that page (base_hash, else 409).
import { cachePut, viewKey } from "../../common/pageCache.js";

const PREFIX = "rmEdit.kept.v1:";
export const CHANGED = "rmfc-outbox";  // window event: entries came or went
const RETRY_MS = 15000;

const store = () => globalThis.localStorage;
export const keptKey = (doc, n, pageId) => `${PREFIX}${doc}:${pageId ? "@" + pageId : n}`;
const isEmpty = (e) => !e || !(e.added.length || e.erased.length || e.texts.length);
const tell = () => { if (globalThis.dispatchEvent && globalThis.Event) globalThis.dispatchEvent(new Event(CHANGED)); };

export function readKept(key) {
  try {
    const e = JSON.parse(store().getItem(key) || "null");
    if (!e || !Array.isArray(e.added)) return null;
    const [doc, at] = key.slice(PREFIX.length).split(":");
    return { doc, n: Number(at) || 1, ...e, erased: e.erased || [], texts: e.texts || [] };
  } catch { return null; }
}

// true when the entry is safely in storage (an empty one is removed)
export function writeKept(key, entry) {
  try {
    const had = store().getItem(key) !== null;
    if (isEmpty(entry)) { if (had) { store().removeItem(key); tell(); } return true; }
    store().setItem(key, JSON.stringify(entry));
    if (!had) tell();
    return true;
  } catch { return false; }  // private mode or full
}

export function listKept() {
  const out = [];
  try {
    for (let i = 0; i < store().length; i++) {
      const key = store().key(i);
      if (!key.startsWith(PREFIX)) continue;
      const entry = readKept(key);
      if (!isEmpty(entry)) out.push({ key, entry });
    }
  } catch { /* blocked: nothing kept */ }
  return out;
}

// is `p` ([x, y, pressure, ...] as sent) the stroke `s` of a page view
export function sameStroke(p, s) {
  const segs = s.seg || [], first = segs[0] && segs[0].p, last = segs.length ? segs[segs.length - 1].p : null;
  if (!first || !last || first.length < 2 || p.length < 3) return false;
  // each segment but the first starts with the point the one before ended on
  const points = segs.reduce((t, g) => t + g.p.length / 2, 0) - (segs.length - 1);
  const near = (a, b) => Math.abs(a - b) < 0.05;
  if (p.length === 3) return points === 2 && near(first[0], p[0]) && near(first[1], p[1]);  // a dot is kept as two points
  return points === p.length / 3 && near(first[0], p[0]) && near(first[1], p[1])
    && near(last[last.length - 2], p[p.length - 3]) && near(last[last.length - 1], p[p.length - 2]);
}

// what of the entry the page does not have: strokes not on it, erasures of strokes still there
export function unsaved(entry, view) {
  const ids = new Set(view.strokes.map((s) => s.id));
  return { ...entry, added: entry.added.filter((a) => !view.strokes.some((s) => sameStroke(a.p, s))),
    erased: entry.erased.filter((id) => ids.has(id)) };
}

// the entry at key without what was just sent (more may have been written on the page meanwhile)
export function dropSent(key, sent) {
  const now = readKept(key);
  if (!now) return;
  const added = new Set(sent.added.map((a) => JSON.stringify(a.p))), erased = new Set(sent.erased);
  const texts = new Set(sent.texts.map((t) => JSON.stringify(t)));
  writeKept(key, { ...now, added: now.added.filter((a) => !added.has(JSON.stringify(a.p))),
    erased: now.erased.filter((id) => !erased.has(id)), texts: now.texts.filter((t) => !texts.has(JSON.stringify(t))) });
}

// as much of `c` as one save may carry (rm-pages edit.py: MAX_ADD 500, MAX_ERASE 2000, MAX_TEXTS 20)
export const oneSave = (c) => ({ added: c.added.slice(0, 400), erased: [...c.erased].slice(0, 2000), texts: c.texts.slice(0, 20) });

// the JSON body of a save
export const saveBody = (hash, { added, erased, texts }) =>
  ({ base_hash: hash, add: added.map((a) => ({ p: a.p, ...(a.st || {}) })), erase: [...erased], texts });

// the page on screen: the editor saves that one itself
let onScreen = null;
export function holdPage(doc, n, pageId) { onScreen = doc ? { doc, n, pageId } : null; }
const isOnScreen = (e) => !!onScreen && onScreen.doc === e.doc
  && (e.pageId && onScreen.pageId ? e.pageId === onScreen.pageId : e.n === onScreen.n);

const REFUSED = [400, 403, 413];
const MISSES = 20;  // while the tablet syncs a page can be gone for a second: only this many looks in a row say it is
async function call(url, opts = {}) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 30000);
  try {
    const r = await fetch(url, { cache: "no-store", signal: ac.signal, ...opts });
    return { status: r.status, j: await r.json().catch(() => ({})) };
  } finally { clearTimeout(t); }
}

// send one entry; throws without a connection. An entry that could not go yet simply stays.
async function send(api, key) {
  const entry = readKept(key);
  const doc = encodeURIComponent(entry.doc);
  const url = (n) => `${api}/edit/docs/${doc}/pages/${n}`;
  const refuse = (error) => writeKept(key, { ...readKept(key), error });
  let n = entry.n, { status, j: view } = await call(url(n));
  if (entry.pageId && (status === 404 || (status === 200 && view.page_id !== entry.pageId))) {
    const t = await call(`${api}/documents/${doc}/tags`);  // the pages moved: where is it now
    if (t.status !== 200) return;
    n = t.j.pages.findIndex((p) => p.id === entry.pageId) + 1;
    if (!n) {
      const misses = (entry.misses || 0) + 1;
      writeKept(key, { ...readKept(key), misses, ...(misses >= MISSES ? { error: "the page was removed" } : {}) });
      return;
    }
    ({ status, j: view } = await call(url(n)));
    if (status === 200 && view.page_id !== entry.pageId) return;
  }
  if (status !== 200) { if (REFUSED.includes(status)) refuse(view.error || "HTTP " + status); return; }
  if (!view.editable) { refuse(view.hint || "this page is read-only"); return; }
  const todo = unsaved(entry, view);
  // what the page already has is done: a save whose answer never came
  dropSent(key, { added: entry.added.filter((a) => !todo.added.includes(a)), erased: entry.erased.filter((id) => !todo.erased.includes(id)), texts: [] });
  while (!isEmpty(todo)) {
    if (isOnScreen(entry)) return;  // opened while this was asking: the editor sends it
    const sent = oneSave(todo);
    const r = await call(url(n), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(saveBody(view.hash, sent)) });
    if (r.status !== 200) { if (REFUSED.includes(r.status)) refuse(r.j.error || "HTTP " + r.status); return; }
    dropSent(key, sent);
    view.hash = r.j.hash;
    for (const k of ["added", "erased", "texts"]) todo[k] = todo[k].slice(sent[k].length);
  }
  const after = await call(url(n));
  if (after.status === 200) await cachePut(viewKey(entry.doc, n), after.j);
}

let sending = null;
// send everything that waits, one page at a time
export function sendAll(api) {
  sending ??= (async () => {
    for (const { key, entry } of listKept()) {
      if (!entry.error && !isOnScreen(entry)) await send(api, key);
    }
  })().catch(() => { /* no connection: tried again later */ }).finally(() => { sending = null; });
  return sending;
}

// keep sending while the app is open: now, when the connection or the app comes back, and every 15 s
export function startOutbox(api) {
  const go = () => { if (document.visibilityState !== "hidden" && listKept().length) sendAll(api); };
  const timer = setInterval(go, RETRY_MS);
  window.addEventListener("online", go);
  document.addEventListener("visibilitychange", go);
  go();
  return () => {
    clearInterval(timer);
    window.removeEventListener("online", go);
    document.removeEventListener("visibilitychange", go);
  };
}
