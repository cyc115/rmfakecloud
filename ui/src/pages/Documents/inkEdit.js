// rm Edit, the viewer's edit mode: the pieces that need no DOM (tested with node --test).

// Where rm Edit may write; rm-pages (edit.py) has the same rule and is the one that decides.
export const EDIT_FOLDERS = ["Notebooks / inbox", "Notebooks / Work"];
export const SCRATCH_PREFIX = "AI ";
// how long after the pen lifts the page saves itself
export const AUTOSAVE_MS = 1000;
// after a failed save, the next try
export const RETRY_MS = 4000;

const ROOT_IDS = new Set(["root", "trash", "__REACT_ARBORIST_INTERNAL_ROOT__"]);

// "Notebooks / inbox" style folder path of a tree node (pseudoTree / react-arborist), "" at the top
export function folderPath(node) {
  const names = [];
  for (let p = node && node.parent; p && !ROOT_IDS.has(p.id); p = p.parent) {
    names.unshift((p.data && p.data.name) || "");
  }
  return names.join(" / ");
}

// PDFs: rm-pages says which ones may be written on (apiservice.editAccess). Its last yes is kept per
// document, so such a PDF opens on the right screen at once; no is not kept.
const pdfKey = (id) => `rmEdit.pdf.v1:${id}`;
export function readPdfAccess(id, storage = globalThis.localStorage) {
  try { return storage?.getItem(pdfKey(id)) === "1"; } catch { return false; }
}
export function writePdfAccess(id, yes, storage = globalThis.localStorage) {
  try { if (yes) storage?.setItem(pdfKey(id), "1"); else storage?.removeItem(pdfKey(id)); } catch { /* blocked: asked each time */ }
}

// whether to offer the pen: Mike's inbox and Work notebooks (or a document in a folder of that
// name) and scratch notebooks named "AI ..."; not PDFs (above) or ebooks
export function canEdit(node) {
  const d = node && node.data;
  if (!d || d.isFolder || d.type !== "notebook") return false;
  const path = folderPath(node);
  const full = path ? `${path} / ${d.name}` : d.name;
  return EDIT_FOLDERS.includes(full) || EDIT_FOLDERS.includes(path) || (d.name || "").startsWith(SCRATCH_PREFIX);
}

// the address with ?edit=1 set or removed (other parameters kept)
export function withEditParam(search, on) {
  const q = new URLSearchParams(search);
  if (on) q.set("edit", "1"); else q.delete("edit");
  const s = q.toString();
  return s ? `?${s}` : "";
}

export function editParam(search) {
  return new URLSearchParams(search).get("edit") === "1";
}

// The undo stack after a save that sent the first `sent` entries' changes: the unsaved entries among
// them become one {kind: "saved", editId}; earlier saves and changes made while it was in flight stay.
export function afterSave(stack, sent, editId) {
  const head = stack.slice(0, sent).filter((h) => h.kind === "saved");
  return [...head, { kind: "saved", editId }, ...stack.slice(sent)];
}

// Saves `delay` ms after the last change, one save at a time; a change during a save saves again after it.
// save() resolves true when the page is saved, false when it failed (the saver retries after retryMs).
export class Saver {
  constructor({ save, delay = AUTOSAVE_MS, retryMs = RETRY_MS, timers = globalThis, onIdle = null }) {
    this.save = save;
    this.onIdle = onIdle;
    this.delay = delay;
    this.retryMs = retryMs;
    this.timers = timers;
    this.timer = null;
    this.running = null;
    this.again = false;
  }

  // a change: save after the delay (restarts the wait)
  poke(delay = this.delay) {
    this.cancel();
    this.timer = this.timers.setTimeout(() => { this.timer = null; this.flush(); }, delay);
  }

  cancel() {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }

  // save now (waits for a save in flight, then saves what came after it); true when all is saved
  async flush() {
    this.cancel();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      let ok = true;
      do {
        this.again = false;
        ok = await this.save();
      } while (ok && this.again);
      return ok;
    })();
    try {
      const ok = await this.running;
      if (!ok) this.poke(this.retryMs);
      return ok;
    } finally {
      this.running = null;
      if (this.onIdle) this.onIdle();
    }
  }

  get busy() {
    return this.running !== null;
  }
}

// shiftPages renumbers a page number -> anything map, in place, after page k was added (by 1) or removed
// (by -1): what belonged to the removed page goes, an added page has nothing yet
export function shiftPages(map, k, by) {
  const old = [...map];
  map.clear();
  for (const [m, v] of old) {
    if (by < 0 && m === k) continue;
    map.set(m >= k ? m + by : m, v);
  }
}
