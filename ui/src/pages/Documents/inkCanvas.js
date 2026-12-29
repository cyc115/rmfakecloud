// The reader and rm Edit in one screen (mockup docs/design/unified-viewer/mockup-v2, Mike 2026-12-27):
// no Read/Write switch, ☚ (read) is just the first tool. The page shows at once from the document's
// PDF (pdf.js, as the reader always did); on the notebooks Mike may write in, the page's strokes load
// in the background (~0.3 s after landing on it, at once when a pen is picked) and replace the image in
// place. A pen works before they land: new strokes wait in the browser and save once they arrive.
// Then it writes Mike's Pencil / finger / mouse strokes, erasures, typed ink and task marks back. No
// Save button: the page saves itself about a second after the pen lifts (inkEdit.Saver); undo after a
// save puts back the page as it was before that save (rm-pages keeps the bytes each save replaced).
// Pages (mockup 2026-12-22): add a blank page after/before one, remove one (the tablet's own
// "deleted" mark, ink kept: a 10 s Undo toast, then the Removed pages panel restores it).
//
// Nothing waits for the network (2026-12-28): a page seen before shows from this browser's own copy
// (pageCache) and can be written on at once, while the server is asked for the page as it is now
// (`fresh`). A save always waits for that answer. What is not saved yet is also in localStorage
// (outbox), so turning the page, leaving or a lost connection keeps it, and it is sent later.
//
// PDFs rm-pages lets Mike write on (opts.pdfDoc) open here too: the PDF page stays under the live ink. The
// document's own PDF already holds the ink it was rendered with, so a written page gets its background
// without strokes (pages/{n}/base.pdf). No ruled lines, no page adds or removes, no ☑.
//
// Page coordinates: x -702..702, y 0..1872 (the tablet's screen units); on a PDF 227/72 units per point, x
// from the middle of the page as shown, y from its top. The strokes come from
// GET {api}/edit/docs/{doc}/pages/{n} drawn as rmc draws them; rm-pages turns the edits into ink.
import { Saver, afterSave, shiftPages } from "./inkEdit";
import { swipeStep } from "./scrub";
import { MIN_ROOM, NOTE_PITCH, PLAIN_PITCH, TEXT_MAX, onLine, ruledLines, textRows, textWidth, textXh } from "./handText";
import { entryOf, pick as pickWords, pieces, startAt } from "./snapText";
import { cacheForget, cacheGet, cachePut, viewKey } from "../../common/pageCache";
import { dropSent, holdPage, keptKey, listKept, oneSave, readKept, saveBody, sendAll, unsaved, writeKept } from "./outbox";

// the bar's icons, drawn here: as characters each device picks its own font (tofu boxes, or colour emoji on an iPad)
const icon = (d) => '<svg class="ie-svg" viewBox="0 0 24 24" aria-hidden="true">' + d + "</svg>";
const IC = {
  side: icon('<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M9.5 4.5v15"/>'),
  read: icon('<path d="M8 12.5V5.2a1.6 1.6 0 0 1 3.2 0V11m0-.5a1.6 1.6 0 0 1 3.2 0v1m0-.3a1.6 1.6 0 0 1 3.2 0v1m0-.2a1.5 1.5 0 0 1 3 0V16c0 3-2.2 5-5.2 5h-1.8c-2 0-3.3-.8-4.5-2.4L4.4 13.6a1.6 1.6 0 0 1 2.5-1.9L8 13"/>'),
  pen: icon('<path d="M4 20l1.2-4.8L16.2 4.2a2 2 0 0 1 2.8 0l.8.8a2 2 0 0 1 0 2.8L8.8 18.8z"/><path d="M14 6.5l3.5 3.5"/>'),
  hl: icon('<path d="M9 14.5L17 4.5l3.5 3L12.5 17H9z"/><path d="M9 14.5L6.5 18.5h4L12.5 17"/>'),
  erase: icon('<path d="M8.5 19.5L3.8 14.8a1.8 1.8 0 0 1 0-2.5l8-8a1.8 1.8 0 0 1 2.5 0l5 5a1.8 1.8 0 0 1 0 2.5l-7.7 7.7z"/><path d="M8 8.2l7.5 7.5M8.5 19.5H20"/>'),
  check: icon('<rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M8 12.2l3 3 5.2-6"/>'),
  undo: icon('<path d="M8.5 5L4 9.5 8.5 14"/><path d="M4 9.5h10a5 5 0 0 1 0 10h-3.5"/>'),
  redo: icon('<path d="M15.5 5L20 9.5 15.5 14"/><path d="M20 9.5H10a5 5 0 0 0 0 10h3.5"/>'),
};

const PW = 1404, PH = 1872, OX = 702, PAGE = { x: -OX, y: 0, w: PW, h: PH }, AIR = 18.8, RULE = 52, ERASE_R = 12, BOX = 30, PDF_UNITS = 227 / 72;
const READ_ONLY = "Read-only: you can write only in Notebooks / inbox and Notebooks / Work.";
// rm-pages edits a page's ink file; a page never written on has none yet
const EMPTY_PAGE = "This page is still empty on the tablet and can't be written on here yet. Add a page with ⋯ and write there.";
const LOAD_TIMEOUT_MS = 20000;  // a page GET that has not answered by then failed (network), with Retry
const INK_DELAY_MS = 300;       // turning pages in read: the page's strokes are asked for this long after landing on it
const AHEAD_MS = 400;           // the pages next to this one are fetched this long after it landed
const AGAIN_MS = 15000;         // a saved copy on screen and no answer: asked again this often

// document id -> its thumbnails' address suffix once its pages were added or removed: kept for the tab, as the
// browser holds a thumbnail for a minute and page numbers no longer mean the same pages
const lastRev = new Map();

const HTML = `
  <header>
    <div class="ie-left">
      <button data-r="side" class="ie-flat" title="Show or hide the pages" aria-label="Pages sidebar" aria-pressed="false">${IC.side}</button>
      <button data-r="done" class="ie-flat" title="Back to the folder" aria-label="Back">‹</button>
      <button data-r="back" aria-label="Previous page">‹</button>
      <div class="ie-title"><b><span data-r="title"></span><span data-r="saved" aria-live="polite"><i class="ie-dot"></i><span class="ie-st"></span></span></b><small data-r="sub"></small></div>
      <button data-r="fwd" aria-label="Next page">›</button>
    </div>
    <div class="ie-group" data-r="toolsHome">
      <div data-r="tools" role="toolbar" aria-label="Tools">
        <div class="ie-well">
          <button data-r="toolRead" class="ie-t" title="Read: turn pages, no ink (Esc)" aria-label="Read" aria-pressed="false"><span class="ie-ic">${IC.read}</span></button>
          <button data-r="toolPen" class="ie-t" title="Pen (P · 1 2 3 pick a pen)" aria-label="Pen" aria-pressed="false"><span class="ie-ic">${IC.pen}</span><i class="ie-sw"></i></button>
          <button data-r="hl" class="ie-t" title="Highlighter (H)" aria-label="Highlighter" aria-pressed="false"><span class="ie-ic">${IC.hl}</span><i class="ie-sw"></i></button>
          <button data-r="toolErase" class="ie-t" title="Eraser (E · hold E to erase, let go for the pen)" aria-label="Eraser" aria-pressed="false"><span class="ie-ic">${IC.erase}</span></button>
          <button data-r="toolText" class="ie-t" title="Type to ink (T)" aria-label="Type to ink" aria-pressed="false"><span class="ie-ic ie-tx">T</span></button>
          <button data-r="check" class="ie-t" title="Task marks: tap a box to X it, swipe across a task to strike it" aria-label="Task marks" aria-pressed="false"><span class="ie-ic">${IC.check}</span></button>
        </div>
      </div>
    </div>
    <div class="ie-right">
      <span data-r="tagsSlot" class="ie-tagslot"></span>
      <button data-r="pageBtn" class="ie-flat" aria-haspopup="menu" title="Pages, zoom, download" aria-label="More">⋯</button>
      <div class="ie-group" data-r="nav">
        <button data-r="prev" class="ie-flat" title="Previous page (←)" aria-label="Previous page">‹</button>
        <span data-r="pageNo">–</span>
        <button data-r="next" class="ie-flat" title="Next page (→)" aria-label="Next page">›</button>
      </div>
    </div>
  </header>
  <div data-r="banner"></div>
  <div class="ie-body">
    <nav data-r="strip" aria-label="Pages"></nav>
    <div class="ie-main">
      <div data-r="wrap"><div data-r="page">
        <canvas data-r="base"></canvas><canvas data-r="live"></canvas>
        <textarea data-r="textBox" rows="1" placeholder="Type here" aria-label="Text to write"></textarea>
      </div></div>
      <div data-r="hist" class="ie-pill" role="group" aria-label="Undo and redo">
        <button data-r="undo" class="ie-flat" title="Undo (⌘Z · two-finger tap)" aria-label="Undo" disabled>${IC.undo}</button>
        <button data-r="redo" class="ie-flat" title="Redo (⌘⇧Z · three-finger tap)" aria-label="Redo" disabled>${IC.redo}</button>
      </div>
    </div>
  </div>
  <div data-r="status"><span data-r="msg">Loading…</span><span data-r="synced"></span></div>
  <div data-r="toast">Pencil writes · a finger turns pages and scrolls · two fingers zoom</div>
  <div data-r="ptoast" role="status"><span data-r="ptoastMsg"></span><button data-r="ptoastUndo">Undo</button></div>
  <div data-r="selbar" role="status" hidden><span data-r="selMsg"></span><button data-r="selRemove" class="ie-danger-txt">Remove</button><button data-r="selClear">Cancel</button></div>
  <div data-r="opts" class="ie-pill" role="toolbar" aria-label="Pen options" hidden>
    <div class="ie-kinds" data-r="optsKinds"></div><span class="ie-psep" data-r="optsSep1"></span>
    <div class="ie-ths" data-r="optsSizes"></div><span class="ie-psep" data-r="optsSep2"></span>
    <div class="ie-sws" data-r="optsColours"></div><button class="ie-snap" data-r="optsSnap" hidden>Snap to text</button></div>
  <div data-r="scrim" hidden></div>
  <div data-r="menu" role="menu" hidden></div>
  <div data-r="dialog" role="dialog" aria-modal="true" hidden><b data-r="dlgTitle"></b><p data-r="dlgText"></p>
    <div class="ie-row"><button data-r="dlgCancel">Cancel</button><button data-r="dlgOk" class="danger">Remove</button></div></div>
  <div data-r="removed" role="dialog" aria-label="Removed pages" hidden><div class="ie-row"><b data-r="removedTitle">Removed pages</b>
    <button data-r="removedClose">Close</button></div><div data-r="removedList"></div></div>
  <div data-r="history" role="dialog" aria-label="Version history" hidden><div class="ie-row"><b data-r="histTitle">Version history</b>
    <button data-r="histClose">Close</button></div><div class="ie-hist"><div data-r="histList" role="listbox" aria-label="Versions"></div>
    <div class="ie-shot"><div data-r="histShot"><img data-r="histImg" alt=""><span data-r="histMsg"></span></div>
    <button data-r="histRestore">Restore this version</button></div></div></div>`;

// mountInkEditor(root, opts) -> {close, leave, flush, go(n), slots: {tags}}
// opts: docId, page, api (base URL of the edit routes, "/ui/api"), thumb(k, w) (a page image for the
// filmstrip), unified (the one-screen reader: ‹ goes back to the folder, ⋯ always there; else the
// phone's full-screen editor with Done), pen (open with a pen picked, ?edit=1), title, path,
// pdfDoc (the document is a PDF: see above), loadBase(n, hash) (a promise of the pdf.js document of page n
// without its strokes),
// pdf(again) (a promise of the document's pdf.js PDFDocumentProxy, again: past the browser's copy: the page image shown
// until the strokes land; not asked for while pages show from their saved copy),
// onTool(reading) (the tool changed between reading and writing), onPage(n, auto) (auto: not a page Mike turned), onClose(changed), onBack(), onInfo({pages}),
// onSaved(), onDownload("pdf" | "rmdoc"); onPanel(open): a panel opened (Back should close it: closePanel()) or
// closed, resolves once the address says so.
export function mountInkEditor(root, opts) {
  const { docId, api, thumb, onPage, onClose } = opts;
  const unified = !!opts.unified, isPdf = !!opts.pdfDoc;
  let n = Math.max(1, opts.page || 1);
  root.classList.add("ink-ed");
  root.classList.toggle("unified", unified);
  root.innerHTML = HTML;
  const $ = (r) => root.querySelector(`[data-r="${r}"]`);
  const base = $("base"), live = $("live"), pageEl = $("page"), wrap = $("wrap"), textBox = $("textBox");
  const bctx = base.getContext("2d"), lctx = live.getContext("2d", { desynchronized: true });
  const off = [];  // listeners on window/document, removed on close
  const listen = (t, ev, fn, o) => { t.addEventListener(ev, fn, o); off.push(() => t.removeEventListener(ev, fn, o)); };

  let view = null, mode = "";
  // pens (mockup 2026-12-22, Mike: "looks good"): three pen slots + highlighter, kept per browser.
  // A slot's c (colour name) null = Mike's own pen colour; s = fine | normal | bold. The toolbar has
  // one pen; the options pill under the bar picks the slot, its size and its colour (mockup v2).
  const PREFS = "rmEdit.pens.v1";
  const prefs = (() => {
    const d = { slots: [{ c: null, s: "normal" }, { c: "blue", s: "normal" }, { c: "red", s: "normal" }], hl: { s: "normal" }, tool: "pen1", pen: "pen1" };
    try { const j = JSON.parse(localStorage.getItem(PREFS) || "null"); if (j && Array.isArray(j.slots) && j.slots.length === 3) return { ...d, ...j }; } catch (e) { /* defaults */ }
    return d;
  })();
  const savePrefs = () => { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch (e) { /* private mode */ } };
  const DRAW = { pen1: 0, pen2: 1, pen3: 2, hl: "hl" };
  const isDraw = (t) => Object.prototype.hasOwnProperty.call(DRAW, t);
  const isPen = (t) => t === "pen1" || t === "pen2" || t === "pen3";
  const lastPen = () => (isPen(prefs.pen) ? prefs.pen : "pen1");
  // the tool the phone's editor opens with: the last one used
  const writeTool = () => (isDraw(prefs.tool) || ["erase", "text", "check"].includes(prefs.tool) ? prefs.tool : lastPen());
  let tool = !unified ? writeTool() : opts.pen ? lastPen() : "read";
  let zoom = 1, scale = 1, dpr = 1;
  // what the canvas covers, page coords: the tablet's page, grown to hold ink past its edges (a page
  // scrolled down on the tablet is longer), as the PDF's page is
  let box = PAGE, pdfBox = null;
  let redoStack = [];           // what undo took back: local changes, or {kind: "resave", sent} of an undone save
  let penSeen = false;          // a Pencil was used: one finger scrolls instead of drawing
  let penAt = 0;                // when the Pencil last touched: a palm right after it is not a gesture
  let added = [];               // [{p: [x,y,pr,...], seg}] strokes not saved yet, page coords
  let erased = new Set();       // ids of server strokes erased, not saved yet
  let texts = [];               // [{s, x, y, pitch?, right?}] not saved yet
  let undoStack = [];           // local changes, and {kind: "saved", editId} for each save
  let cur = null, closed = false, changed = false, undoing = false;
  let state = "idle";           // saved status: idle | dirty | saving | saved | error
  let lastError = "", offline = false;  // offline: the last save failed for want of a connection
  let pagesRev = lastRev.get(docId) || 0;  // changed by every page add/remove/restore: a page number's thumbnail address is new
  let pageBusy = false;
  let pagesOk = unified && !isPdf;        // pages can be added/removed: what the last page view said (the reader mounts this only on writable notebooks)
  let sel = new Set(), anchor = 0; // thumbnails picked with shift-/⌘-click (Mac filmstrip)
  // the page before its ink lands: the PDF page image, or its strokes as last seen (seen, pageCache)
  // pdfAt: after pages were added or removed, page n -> its number in the PDF at hand (0: not in it), until
  // the PDF fetched again after that (nextPdf) lands; null: the same numbers
  let pdfP = null, pdfAt = null, nextPdf = null, pdfOld = false;  // pdfOld: the browser's own copy of the PDF is out of date
  let pageCount = 0, bgImg = null, bgTok = 0;
  const seen = new Map();       // n -> the page's view as last shown, saved or fetched ahead in this visit
  const ahead = new Set();      // pages fetched ahead (asked once)
  let fresh = false;            // view is the server's answer of this visit to the page, not a saved copy
  let restored = new Set();     // outbox keys already put back on this page
  let gone = 0;                 // how often in a row the server said there is no such page
  let asks = 0, asking = null;  // the newest page GET: an older one's answer is dropped
  let stored = true;            // what is not saved yet is safely in localStorage
  // PDFs: n -> {hash, doc}: the page without its strokes, as of hash (doc null: the document's own PDF is
  // clean, the page has no ink); bgClean: the image on screen came from there
  const bases = new Map();
  let bgClean = false, sized = !isPdf;  // sized: the page's size is known, so a point on screen is a point on the page
  const pdfIds = new Map();     // n -> ids of the strokes the page image shows (a page with typed text keeps its image)
  let inkTimer = 0, aheadTimer = 0, againTimer = 0, loadingN = 0, penInfo = null;
  let failedLoad = false;       // the page's ink did not load (Retry, or a saved copy shows); new strokes still wait
  let sideOn = typeof prefs.side === "boolean" ? prefs.side : (root.clientWidth || window.innerWidth) >= 900;

  const url = (k = n) => `${api}/edit/docs/${encodeURIComponent(docId)}/pages/${k}`;
  const setStatus = (s) => { $("msg").textContent = s; };
  // not saved yet; on a page that turned out read-only nothing waits (note says so)
  const changes = () => (view && !view.editable ? 0 : added.length + erased.size + texts.length);
  const count = () => (view ? view.page_count : pageCount);

  function showSaved() {
    const el = $("saved");
    const c = changes();
    const s = view && !view.editable ? "" : state === "error" && !(offline && stored) ? "Not saved" : c && (offline || (failedLoad && view)) && stored ? "Kept on this device"
      : state === "saving" ? "Saving…" : c ? (view ? "Editing" : "Waiting for the page ink") : view && !fresh && failedLoad ? "Saved copy" : state === "saved" ? "Saved ✓" : "";
    el.querySelector(".ie-st").textContent = s;
    el.className = s === "Not saved" ? "err" : state === "saved" && !c ? "ok" : s ? "busy" : view && view.editable ? "ok" : "";
    el.title = s === "Not saved" ? "Not saved: " + lastError : s === "Kept on this device" ? "No connection home. It is sent as soon as there is one."
      : s === "Saved copy" ? "No connection home. This is the page as this device last had it." : s ? s + " · saves by itself a moment after you lift the pen" : "";
  }
  function refreshButtons() {
    $("hist").hidden = tool === "read" && !undoStack.length && !redoStack.length;
    $("undo").disabled = undoStack.length === 0 || saver.busy || undoing;
    $("redo").disabled = redoStack.length === 0 || saver.busy || undoing;
    const c = count();
    for (const r of ["prev", "back"]) $(r).disabled = n <= 1;
    for (const r of ["next", "fwd"]) $(r).disabled = !c || n >= c;
    // the eraser and ☑ work on the page's strokes: greyed until they land
    for (const r of ["toolErase", "check"]) {
      $(r).disabled = !view;
      $(r).title = view ? $(r).dataset.title || $(r).title : "Loading the page ink…";
    }
    showSaved();
  }
  for (const r of ["toolErase", "check"]) $(r).dataset.title = $(r).title;
  function idleStatus() {
    if (state === "error") {
      setStatus(offline && stored ? "No connection home. Your strokes are kept on this device and sent when it is back." : "Could not save: " + lastError + " Trying again…");
      return;
    }
    const mac = mode === "mac" ? " · ⌘Z undo · Esc read" : "";
    if (!view) {
      if (failedLoad) setStatus("Page " + n + " ink did not load." + (changes() ? " Your new strokes are kept." : ""));
      else setStatus(tool === "read" ? "Reading · loading the ink for this page…" : "Writing · new strokes save once the page ink arrives");
      return;
    }
    if (!fresh) { setStatus(failedLoad ? "No connection home. This is the page as this device last had it; you can write on it." : "Saved copy · looking for changes…"); return; }
    const k = view.strokes.length + " strokes";
    if (!view.editable) setStatus(k + " · read-only");
    else if (tool === "read") setStatus("Reading · " + k + " · pick a pen to write");
    else setStatus(k + " · saves by itself" + mac);
  }
  // What is not saved yet is in localStorage at every moment, under the page's id once it is known
  // (else its number); what the outbox has for this page is put back on it.
  const myKey = () => keptKey(docId, n, view && view.page_id);
  function keep() {
    stored = writeKept(myKey(), { added: added.map((a) => ({ p: a.p, st: a.st })), erased: [...erased], texts,
      doc: docId, n, pageId: view ? view.page_id : null });
    if (stored && view) writeKept(keptKey(docId, n), { added: [], erased: [], texts: [] });
    return stored;
  }
  function putBack(key) {
    if (restored.has(key)) return;
    restored.add(key);
    const k = readKept(key);
    if (!k) return;
    const list = k.added.map((a) => ({ p: a.p, st: a.st || {}, seg: penSeg(xy(a.p), a.st || {}) }));
    added.push(...list);
    texts.push(...k.texts);
    for (const id of k.erased) erased.add(id);
    if (list.length) undoStack.push({ kind: "add", list });
    if (k.erased.length) undoStack.push({ kind: "erase", items: k.erased.map((id) => ({ id })) });
    for (const t of k.texts) undoStack.push({ kind: "text", t });
    if (changes()) state = "dirty";
  }
  function touched() {  // a change: save once the pen rests
    keep();
    state = "dirty"; saver.poke(); refreshButtons(); idleStatus();
  }
  // title, path, page N of M: from the page view, or before it lands from the document and the PDF
  let toldPages = 0;
  function heads() {
    const c = count();
    $("title").textContent = view ? view.title : opts.title || "";
    const path = view ? view.path : opts.path || "";
    $("sub").textContent = [mode === "phone" ? path.split(" / ").pop() : path, c ? "page " + n + " of " + c : ""].filter(Boolean).join(" · ");
    $("pageNo").textContent = c ? n + "/" + c : String(n);
    $("pageBtn").hidden = !(unified || canPages());
    if (c && c !== toldPages) { toldPages = c; if (opts.onInfo) opts.onInfo({ pages: c }); }
  }

  // --- layout -------------------------------------------------------------------------------
  function pickMode() {
    const w = root.clientWidth || window.innerWidth, coarse = window.matchMedia("(pointer: coarse)").matches;
    // a phone, also on its side (useIsMobile.PHONE_QUERY)
    const m = w < 600 || (coarse && window.innerHeight < 500) ? "phone" : coarse ? "ipad" : "mac";
    if (m !== mode) {
      hideMenu();
      root.classList.remove("mac", "ipad", "phone");
      root.classList.add(m);
      mode = m;
      // the tools live in the header on mac/ipad, in the bottom dock (grid row 4) on the phone
      if (m === "phone") root.appendChild($("tools")); else $("toolsHome").appendChild($("tools"));
      applySide();
    }
  }
  // ▯: the filmstrip beside the page, or the page alone at full width (remembered)
  function applySide() {
    root.classList.toggle("side", sideOn && mode !== "phone");
    $("side").classList.toggle("on", sideOn); $("side").setAttribute("aria-pressed", String(sideOn));
  }
  function layout() {
    pickMode();
    const pad = mode === "phone" ? 20 : 36;
    const avail = Math.max(200, wrap.clientWidth - pad);
    // mac: the page at reading size (≤ 760 px wide, the whole page in view), zoomed = as wide as the
    // window allows; iPad/phone: the width of the screen, zoomed by pinch (the wrap scrolls)
    const long = isPdf ? 1 : box.w / PW;  // wider than the tablet's page: the whole width in view
    const r = box.w / box.h;  // PDF: a landscape page may take the width a portrait one leaves free
    const fit = isPdf ? Math.min(avail, 760 * Math.max(1, r), Math.max(420, (wrap.clientHeight - 36) * r)) : Math.min(avail / long, 760, Math.max(420, (wrap.clientHeight - 36) * PW / PH));
    const w = Math.round(mode === "mac" ? (zoom > 1 ? (isPdf ? Math.max(avail, fit * 1.6) : avail) : fit * long) : mode === "ipad" ? Math.max(200, wrap.clientWidth - 16) * zoom : avail * zoom);
    scale = w / box.w;
    // iOS draws nothing on a canvas over 16.7 million pixels (a zoomed iPad page): stay under it
    dpr = Math.min(window.devicePixelRatio || 1, 3, Math.sqrt(16e6 / (w * box.h * scale)));
    const resized = Math.round(w * dpr) !== base.width || Math.round(box.h * scale * dpr) !== base.height;
    pageEl.style.width = w + "px";
    pageEl.style.height = Math.round(box.h * scale) + "px";
    for (const c of [base, live]) { c.width = Math.round(w * dpr); c.height = Math.round(box.h * scale * dpr); }
    redraw();
    if (resized && needsImage()) drawBg(n);  // the PDF image again at the new size (sharp)
    placeOpts(); placeText();
    pillRoom(false);
  }
  // The pills float over the page's top. Where the page fills the window they would cover its first
  // lines: while the options pill shows, the page area gets that much more to scroll up to, and the
  // page itself stays where it is (nothing moves under the pen).
  let padTop = 0;
  function pillRoom(hold) {
    if (mode === "phone") { wrap.style.paddingTop = ""; return; }
    const least = mode === "ipad" ? 12 : 18, most = 60;
    const free = Math.max(least, Math.min(most, wrap.clientHeight - pageEl.offsetHeight - 18));
    const top = $("opts").hidden ? free : most, d = top - padTop;
    padTop = top;
    wrap.style.paddingTop = top + "px";
    if (hold && d) wrap.scrollTop += d;
  }
  // the page's extent from its strokes, the way rm-pages grows the PDF page (render.extend_box)
  function extent(v) {
    if (v.geom) return { x: -v.geom.w / 2, y: 0, w: v.geom.w, h: v.geom.h };
    if (isPdf && v.pdf_page !== null && pdfBox) return pdfBox;
    let x0 = -OX, y0 = 0, x1 = OX, y1 = PH;
    for (const s of v.strokes) {
      if (s.tmp) continue;
      const [bx, by, bw, bh] = s.box, h = Math.max(0, ...s.seg.map((g) => g.w)) / 2;
      x0 = Math.min(x0, bx - h); y0 = Math.min(y0, by - h); x1 = Math.max(x1, bx + bw + h); y1 = Math.max(y1, by + bh + h);
    }
    if (x0 < -OX - 1) x0 -= AIR; else x0 = -OX;
    if (y0 < -1) y0 -= AIR; else y0 = 0;
    if (x1 > OX + 1) x1 += AIR; else x1 = OX;
    if (y1 > PH + 1) y1 += AIR; else y1 = PH;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  // cover b; within a line or so of what the PDF page covers, exactly that (the ink lands without a shift)
  function setBox(b) {
    if (pdfBox && Math.abs(b.w - pdfBox.w) < RULE && Math.abs(b.h - pdfBox.h) < RULE) b = { x: Math.abs(b.x - pdfBox.x) < RULE ? pdfBox.x : b.x, y: Math.abs(b.y - pdfBox.y) < RULE ? pdfBox.y : b.y, w: pdfBox.w, h: pdfBox.h };
    if (b.x === box.x && b.y === box.y && b.w === box.w && b.h === box.h) return false;
    box = b;
    layout();
    return true;
  }
  function toPage(ev) {
    const r = live.getBoundingClientRect();
    return [(ev.clientX - r.left) / scale + box.x, (ev.clientY - r.top) / scale + box.y];
  }
  // a PDF page has no margin around it: a pen dragged past its edge writes along the edge
  const onSheet = ([x, y]) => (isPdf ? [Math.max(box.x, Math.min(box.x + box.w, x)), Math.max(0, Math.min(box.h, y))] : [x, y]);
  function setT(ctx) { ctx.setTransform(scale * dpr, 0, 0, scale * dpr, -box.x * scale * dpr, -box.y * scale * dpr); }

  // --- drawing ------------------------------------------------------------------------------
  function drawSeg(ctx, s) {
    const p = s.p; if (p.length < 2) return;
    if (s.k === "rect") {  // highlighted words: a flat band, the letters stay dark under it
      ctx.globalAlpha = s.o; ctx.fillStyle = s.c; ctx.globalCompositeOperation = "multiply";
      ctx.fillRect(p[0], p[1] - s.w / 2, p[2] - p[0], s.w);
      ctx.globalCompositeOperation = "source-over";
      return;
    }
    ctx.globalAlpha = s.o; ctx.strokeStyle = s.c; ctx.lineWidth = Math.max(s.w, 0.8);
    ctx.beginPath(); ctx.moveTo(p[0], p[1]);
    if (p.length === 2) ctx.lineTo(p[0] + 0.01, p[1]);
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
    ctx.stroke();
  }
  // the style a new stroke gets from the tool: {t, c, s} as rm-pages takes it (keys left out = Mike's pen)
  function curStyle() {
    if (tool === "hl") return { t: "highlighter", ...(prefs.hl.s !== "normal" ? { s: prefs.hl.s } : {}) };
    if (!isDraw(tool)) return {};
    const sl = prefs.slots[DRAW[tool]];
    return { ...(sl.c ? { c: sl.c } : {}), ...(sl.s !== "normal" ? { s: sl.s } : {}) };
  }
  const CSS = { black: "rgb(0,0,0)", gray: "rgb(144,144,144)", blue: "rgb(78,105,201)", red: "rgb(179,62,57)", green: "rgb(0,255,0)" };
  function looks(st) {  // {c, w, o} of a stroke in style st, as rm-pages will write it
    const v = view || penInfo;  // before this page's ink lands: Mike's pen as the last page had it
    const pen = (v && v.pen) || { c: "rgb(0,0,0)", w: 3.6, o: 1 };
    const sty = (v && v.styles) || {};
    if (st && st.g) { const h = sty.text || { c: "rgb(255,237,117)", o: 0.45 }; return { c: h.c, o: h.o, w: st.g.r[3], k: "rect" }; }
    const f = (st && st.s && sty.sizes && sty.sizes[st.s]) || ({ fine: 0.6, bold: 1.6 }[st && st.s] || 1);
    if (st && st.t === "highlighter") {
      const h = sty.highlighter || { c: "rgb(251,247,25)", w: 15, o: 0.3 };
      return { c: h.c, w: h.w * f, o: Math.max(h.o, 0.35) };
    }
    const c = st && st.c ? ((sty.colours && sty.colours[st.c]) || CSS[st.c]) : pen.c;
    return { c, w: pen.w * f, o: pen.o };
  }
  function penSeg(pts, st) { return { ...looks(st), p: pts }; }
  const xy = (p) => { const o = []; for (let i = 0; i < p.length; i += 3) o.push(p[i], p[i + 1]); return o; };
  const baselineFor = (y) => isPdf ? y : Math.ceil((y - RULE / 2) / RULE - 1e-6) * RULE;  // rm-pages edit.rebuild's rule
  function rules() {  // the notebooks' "Lines small" rules, faint
    bctx.globalAlpha = 1; bctx.strokeStyle = "#e4e4e4"; bctx.lineWidth = 1 / scale;
    for (let y = Math.ceil((box.y + 1) / RULE) * RULE; y < box.y + box.h; y += RULE) { bctx.beginPath(); bctx.moveTo(box.x, y); bctx.lineTo(box.x + box.w, y); bctx.stroke(); }
  }
  function redraw() {
    for (const c of [bctx, lctx]) { c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, base.width, base.height); setT(c); c.lineCap = "round"; c.lineJoin = "round"; }
    // the tablet's typed text is in the page image only, not among the strokes: while that image is
    // right (no stroke of it erased), it stays and what is new goes on top
    const bgIds = pdfIds.get(n) || new Set();
    const over = view && view.typed && bgImg && !erased.size && view.strokes.length >= bgIds.size
      && [...bgIds].every((id) => view.strokes.some((s) => s.id === id));
    const v = view;
    // on a PDF the image always stays; strokes it already holds are not drawn twice
    const held = isPdf ? (bgImg && !bgClean ? bgIds : new Set()) : over ? bgIds : null;
    if ((!v || over || isPdf) && bgImg) {  // the PDF page until the strokes land, at the same place and size
      bctx.setTransform(1, 0, 0, 1, 0, 0); bctx.globalAlpha = 1;
      bctx.drawImage(bgImg, 0, 0, base.width, base.height); setT(bctx);
    }
    if (!isPdf && (!v || v.pdf_page === null)) rules();
    if (v) {
      for (const s of v.strokes) {
        if (held && held.has(s.id) && !erased.has(s.id)) continue;
        if (!erased.has(s.id)) { for (const g of s.seg) drawSeg(bctx, g); continue; }
        // erased, not saved yet: faint, in a dashed red outline
        for (const g of s.seg) drawSeg(bctx, { ...g, o: 0.18 });
        const [bx, by, bw, bh] = s.box;
        bctx.globalAlpha = 1; bctx.strokeStyle = "#ef4444"; bctx.lineWidth = 1.5 / scale; bctx.setLineDash([5 / scale, 4 / scale]);
        bctx.strokeRect(bx - 4, by - 4, bw + 8, bh + 8); bctx.setLineDash([]);
      }
    }
    for (const a of added) drawSeg(bctx, a.seg);
    bctx.globalAlpha = 1; bctx.fillStyle = "#1d4ed8";
    for (const t of [...((v && v.sentTexts) || []), ...texts]) drawText(bctx, t);
    bctx.globalAlpha = 1;
    // the stroke being written stays on screen when the ink lands under it
    if (cur && cur.p.length && isDraw(tool)) { if (cur.snap) drawSnap(); else drawSeg(lctx, penSeg(xy(cur.p), cur.st)); }
  }

  // --- the highlighter on a PDF's text (snapText.js) ----------------------------------------
  const texted = new Map();  // page id -> its lines ([] = none), or the promise of them
  const snapping = () => isPdf && prefs.hl.snap !== false;
  function wantText() {  // the page's words, once the highlighter may need them; without them it draws freehand
    if (closed || tool !== "hl" || !snapping() || !view || !view.editable || texted.has(view.page_id)) return;
    const id = view.page_id;
    texted.set(id, getJSON(url() + "/text").then(({ r, j }) => {
      if (r.ok && j.page_id === id && Array.isArray(j.lines)) texted.set(id, j.lines.filter((l) => l.w.length)); else texted.delete(id);
    }).catch(() => { texted.delete(id); }));
  }
  function snap(x, y) {  // where the stroke has come to; true while it is on the text
    if (cur.snap === undefined && tool === "hl" && snapping() && view) {
      const lines = texted.get(view.page_id);
      if (!Array.isArray(lines)) return false;  // on its way: it may still come before the pen lifts
      const at = startAt(lines, cur.x0, cur.y0);
      cur.snap = at === null ? null : { lines, at };
    }
    if (!cur.snap) return false;
    cur.snap.to = [x, y];
    return true;
  }
  const snapped = (rects) => pieces(pickWords(cur.snap.lines, cur.snap.at, [cur.x0, cur.y0], cur.snap.to), rects).map((g) => { const e = entryOf(g); return { ...e, seg: penSeg(xy(e.p), e.st) }; });
  function drawSnap() {
    lctx.save(); lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.clearRect(0, 0, live.width, live.height); lctx.restore();
    for (const a of snapped()) drawSeg(lctx, a.seg);
  }
  // the words highlighted already, saved or not
  const bands = () => [...view.strokes.filter((s) => !erased.has(s.id)).flatMap((s) => s.seg), ...added.map((a) => a.seg)]
    .filter((g) => g.k === "rect").map((g) => [g.p[0], g.p[1] - g.w / 2, g.p[2] - g.p[0], g.w]);

  // the page image from the PDF (pdf.js), drawn once at the canvas's size; a newer call wins
  const needsImage = () => isPdf || !view || !!view.typed;
  async function drawBg(k) {
    if (!opts.pdf) return;
    const tok = ++bgTok;
    const p = pdfP ??= opts.pdf(pdfOld);
    try {
      const b = bases.get(k);
      if (b && b.doc) {
        const doc = await b.doc.catch(() => null);
        if (tok !== bgTok || closed) return;
        if (doc) { await drawPage(doc, 1, k, tok, true); return; }
        bases.delete(k);  // not to be had: asked again on the next visit; until then the document's own PDF
      }
      const doc = await p;
      if (tok !== bgTok || closed) return;
      const pdfNo = (m) => (pdfAt ? pdfAt[m - 1] || 0 : m >= 1 && m <= doc.numPages ? m : 0);
      if (!pageCount) { pageCount = doc.numPages; heads(); refreshButtons(); strip(); if (n > pageCount) { go(pageCount, true); return; } }
      if (k !== n || !needsImage() || !pdfNo(k)) return;
      await drawPage(doc, pdfNo(k), k, tok, !!b && !b.doc);
      if (tok !== bgTok || closed) return;
      // the neighbours' data ahead of time (range requests), so paging stays instant
      for (const m of [pdfNo(k + 1), pdfNo(k - 1)]) if (m) doc.getPage(m).catch(() => {});
    } catch (e) {  // no image: the ruled page until the strokes land; asked for again by the next page that needs it
      if (p && pdfP === p) { pdfP = null; pdfAt = null; }
    }
  }
  // page `at` of doc on screen, as page k
  async function drawPage(doc, at, k, tok, clean) {
    const pg = await doc.getPage(at);
    if (tok !== bgTok || k !== n || !needsImage() || closed) return;
    const at1 = pg.getViewport({ scale: 1 });
    // one PDF point = one page unit; a longer page grew downwards (its ink says so if not)
    if (isPdf) {
      // a page inserted into the PDF is a notebook page: in the document's own PDF it comes in the
      // tablet's units (blank, 1404 pt wide) or smaller (written on). A PDF made for the tablet may have
      // that size too, so its size on the page is known only once rm-pages says it (geom)
      sized = !!(view && view.geom) || Math.abs(at1.width - PW) > 1;
      const u = Math.abs(at1.width - PW * 72 / 226) < 0.5 ? 226 / 72 : PDF_UNITS;
      pdfBox = { x: -at1.width * u / 2, y: 0, w: at1.width * u, h: at1.height * u };
      if (!(view && view.geom) && setBox(pdfBox)) { drawBg(k); return; }
      // an inserted page grown to one side only: its own image (base.pdf) comes right after, at this shape
      if (view && view.geom && !clean && Math.abs(at1.width / at1.height - box.w / box.h) > 0.02) return;
    } else if (at1.width >= PW - 1) {
      pdfBox = { x: at1.width > PW + 2 ? -at1.width / 2 : -OX, y: 0, w: at1.width, h: at1.height };
      if (setBox(pdfBox)) { drawBg(k); return; }  // again, at the new size
    }
    const W = base.width, H = base.height;
    const vp0 = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: W / vp0.width });
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const cx = c.getContext("2d"); cx.fillStyle = "#fff"; cx.fillRect(0, 0, W, H);
    await pg.render({ canvasContext: cx, viewport: vp }).promise;
    if (tok !== bgTok || k !== n || !needsImage() || closed) return;
    bgImg = c; bgClean = clean; redraw();
  }
  // a written PDF page landed: its background without strokes, asked for once per state of the page (our own
  // saves and undos leave it as it is: rebase)
  function wantBase() {
    if (!isPdf || !view.geom || !opts.loadBase) return;
    const b = bases.get(n);
    if (b && b.hash === view.hash) return;
    bases.set(n, { hash: view.hash, doc: view.hash ? opts.loadBase(n, view.hash) : null });
    drawBg(n);
  }
  const rebase = (k, from, to) => { const b = bases.get(k); if (b && to && b.hash === from) b.hash = to; };

  // --- input: Pencil / finger / mouse -------------------------------------------------------
  const touches = new Map();  // pointerId -> [clientX, clientY] of fingers in a gesture
  let gesture = null;         // two-finger pinch/pan, or a one-finger pan once a Pencil was seen
  // a quick tap with two fingers undoes, with three redoes (GoodNotes / Procreate habit)
  let tap = null;  // {t0, max, moved, from: pointerId -> [x, y]}
  live.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType === "touch" && ((cur && !cur.touch) || Date.now() - penAt < 300)) return;  // the palm of the writing hand
    // a finger: a gesture (scroll, pinch, swipe a page, two/three-finger tap) on the iPad, when reading,
    // or as the second finger of a pinch; on the phone it writes
    if (ev.pointerType === "touch" && (mode === "ipad" || tool === "read" || penSeen || touches.size > 0 || (cur && cur.touch))) {
      if (!tap || (touches.size === 0 && !(cur && cur.touch))) tap = { t0: cur && cur.touch ? cur.t0 : Date.now(), max: 0, moved: false, from: new Map(), last: null };
      if (cur && cur.touch) { touches.set(cur.id, cur.at); tap.from.set(cur.id, cur.at0); cur = null; redraw(); }  // 2nd finger: a gesture, not a stroke
      touches.set(ev.pointerId, [ev.clientX, ev.clientY]);
      tap.from.set(ev.pointerId, [ev.clientX, ev.clientY]);
      tap.max = Math.max(tap.max, touches.size);
      startGesture();
      return;
    }
    if (ev.pointerType === "pen") {
      penSeen = true; penAt = Date.now();
      touches.clear(); gesture = null; tap = null;  // a palm that landed first is no gesture
      // the Pencil on the page writes, also when reading: with the last pen or highlighter, never the eraser
      if (tool === "read") setTool(isDraw(prefs.tool) ? prefs.tool : lastPen());
    } else if (ev.pointerType === "mouse" && ev.button !== 0) return;
    if (tool === "read") return;  // a mouse reading: nothing to draw
    ev.preventDefault();
    if (!sized) { setStatus("The page is still loading."); return; }
    if (!view) {
      // the strokes are not here yet: the pen and T write now (kept, saved once they land);
      // the eraser and ☑ need the strokes
      if (!isDraw(tool) && tool !== "text") { setStatus("The page ink is still loading: the eraser and ☑ work once it lands."); return; }
    } else if (!view.editable) { setStatus(note() || READ_ONLY); return; }
    if (undoing) return;
    try { live.setPointerCapture(ev.pointerId); } catch (e) { /* a pointer the browser no longer tracks */ }
    saver.cancel();  // no save while the pen is down
    const [x, y] = onSheet(toPage(ev));
    if (tool === "text") { textTap(x, y); return; }
    cur = { id: ev.pointerId, p: [], erasedNow: [], touch: ev.pointerType === "touch", x0: x, y0: y, at: [ev.clientX, ev.clientY],
            at0: [ev.clientX, ev.clientY], t0: Date.now(), st: curStyle() };
    addPoint(ev);
  });
  live.addEventListener("pointermove", (ev) => {
    if (touches.has(ev.pointerId)) {
      touches.set(ev.pointerId, [ev.clientX, ev.clientY]);
      const f = tap && tap.from.get(ev.pointerId);
      if (f && Math.hypot(ev.clientX - f[0], ev.clientY - f[1]) > 12) tap.moved = true;
      if (gesture) moveGesture();
      return;
    }
    if (!cur || ev.pointerId !== cur.id) return;
    ev.preventDefault();
    if (ev.pointerType === "pen") penAt = Date.now();
    cur.at = [ev.clientX, ev.clientY];
    const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [];
    for (const e of (evs.length ? evs : [ev])) addPoint(e);
  });
  function addPoint(e) {
    const [x, y] = onSheet(toPage(e));
    if (tool === "erase") { eraseAt(x, y); return; }
    const pr = e.pointerType === "pen" ? (e.pressure || 0.5) : 0.6;
    const p = cur.p, k = p.length;
    if (k >= 3 && Math.hypot(x - p[k - 3], y - p[k - 2]) < 0.8) return;
    p.push(Math.round(x * 100) / 100, Math.round(y * 100) / 100, Math.round(pr * 1000) / 1000);
    if (!isDraw(tool)) return;
    if (snap(x, y)) { drawSnap(); return; }
    // incremental: only the newest segment goes on the live canvas
    const pen = penSeg([], cur.st); lctx.globalAlpha = pen.o; lctx.strokeStyle = pen.c; lctx.lineWidth = pen.w;
    lctx.beginPath(); lctx.moveTo(k >= 3 ? p[k - 3] : x, k >= 3 ? p[k - 2] : y); lctx.lineTo(x + (k ? 0 : 0.01), y); lctx.stroke();
  }
  function endPointer(ev) {
    if (touches.has(ev.pointerId)) {
      const end = touches.get(ev.pointerId), from = tap && tap.from.get(ev.pointerId);
      touches.delete(ev.pointerId);
      if (touches.size === 0) {
        gesture = null;
        const quick = tap && Date.now() - tap.t0 < 400;
        if (tap && !tap.moved && quick) {
          if (tap.max === 2) undo(); else if (tap.max === 3) redo();
          else if (mode === "ipad" && (tool === "read" || root.classList.contains("bare"))) toggleBars();  // a tap shows/hides the bars
          else if (mode === "ipad" && tool === "text" && (!view || view.editable)) textTap(...onSheet(toPage(ev)));
          else if (mode === "ipad" && tool === "check") fingerMark(from, end);
        } else if (tap && tap.moved && tap.max === 1 && mode === "ipad" && tool === "check" && from && end && swipeStep(end[0] - from[0], end[1] - from[1], 1)) {
          fingerMark(from, end);  // sideways with ☑ picked: strike the task, not a page turn
        } else if (tap && tap.moved && tap.max === 1 && zoom === 1 && from && end) {
          // one finger, clearly sideways: the next / previous page
          const step = swipeStep(end[0] - from[0], end[1] - from[1], 1);
          if (step) go(n + step);
        }
        tap = null;
      } else startGesture();
      return;
    }
    if (!cur || ev.pointerId !== cur.id) return;
    if (ev.pointerType === "pen") penAt = Date.now();
    let did = false;
    if (isDraw(tool) && cur.snap) { const list = snapped(bands()); if (list.length) { pushAdd(list); did = true; } }
    else if (isDraw(tool) && cur.p.length) { pushAdd([{ p: cur.p, st: cur.st, seg: penSeg(xy(cur.p), cur.st) }]); did = true; }
    else if (tool === "erase" && cur.erasedNow.length) { undoStack.push({ kind: "erase", items: cur.erasedNow }); redoStack = []; did = true; }
    else if (tool === "check") did = taskMark(cur);
    cur = null;
    redraw();
    if (did) touched(); else if (changes()) saver.poke();
  }
  live.addEventListener("pointerup", endPointer);
  live.addEventListener("pointercancel", endPointer);
  // no mouse events after a touch: they would take the focus off the text field a tap just opened
  live.addEventListener("touchend", (ev) => { if (ev.cancelable) ev.preventDefault(); }, { passive: false });
  // ☑ with a finger on the iPad, from one screen point to another (the same one: a tap)
  function fingerMark(from, end) {
    if (!view || !view.editable || !from) return;
    const [x0, y0] = toPage({ clientX: from[0], clientY: from[1] }), [x1, y1] = toPage({ clientX: end[0], clientY: end[1] });
    if (taskMark({ p: [x0, y0, 0.6, x1, y1, 0.6], x0, y0 })) { redraw(); touched(); }
  }
  function pushAdd(list) { added.push(...list); undoStack.push({ kind: "add", list }); redoStack = []; }

  function startGesture() {
    const pts = [...touches.values()];
    if (pts.length >= 2) {
      const [a, b] = pts;
      gesture = { d0: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, z0: zoom, cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2,
                  sx: wrap.scrollLeft, sy: wrap.scrollTop };
    } else if (pts.length === 1) {
      gesture = { pan: true, cx: pts[0][0], cy: pts[0][1], sx: wrap.scrollLeft, sy: wrap.scrollTop };
    }
  }
  let zoomFrame = 0;
  function moveGesture() {
    const pts = [...touches.values()];
    if (!pts.length) return;
    if (gesture.pan || pts.length < 2) {
      wrap.scrollLeft = gesture.sx - (pts[0][0] - gesture.cx); wrap.scrollTop = gesture.sy - (pts[0][1] - gesture.cy); return;
    }
    const [a, b] = pts, cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2;
    const z = Math.max(1, Math.min(3, gesture.z0 * Math.hypot(a[0] - b[0], a[1] - b[1]) / gesture.d0));
    wrap.scrollLeft = gesture.sx - (cx - gesture.cx); wrap.scrollTop = gesture.sy - (cy - gesture.cy);
    if (Math.abs(z - zoom) > 0.04 && !zoomFrame) {
      zoomFrame = requestAnimationFrame(() => {
        zoomFrame = 0; const f = z / zoom; zoom = z; layout();
        wrap.scrollLeft = (wrap.scrollLeft + cx) * f - cx; wrap.scrollTop = (wrap.scrollTop + cy) * f - cy;
        if (gesture) Object.assign(gesture, { sx: wrap.scrollLeft, sy: wrap.scrollTop, cx, cy });
      });
    }
  }

  function nearSeg(seg, x, y, r) {
    const p = seg.p, rr = (r + seg.w / 2) ** 2;
    for (let i = 0; i + 1 < p.length; i += 2) {
      const ax = p[i], ay = p[i + 1], bx = p[i + 2] ?? ax, by = p[i + 3] ?? ay;
      const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L)) : 0;
      if ((ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2 <= rr) return true;
    }
    return false;
  }
  function eraseAt(x, y) {
    const r = ERASE_R / zoom * (mode === "phone" ? 1.5 : 1) * (isPdf ? box.w / PW : 1);  // the same size on screen
    let hit = false;
    for (const s of view.strokes) {
      if (s.tmp || erased.has(s.id)) continue;  // just saved, its id is on the way
      const [bx, by, bw, bh] = s.box;
      if (x < bx - r || x > bx + bw + r || y < by - r || y > by + bh + r) continue;
      if (s.seg.some((g) => nearSeg(g, x, y, r))) { erased.add(s.id); cur.erasedNow.push({ id: s.id }); hit = true; }
    }
    for (let i = added.length - 1; i >= 0; i--) {
      if (nearSeg(added[i].seg, x, y, r)) { cur.erasedNow.push({ a: added[i] }); added.splice(i, 1); hit = true; }
    }
    if (hit) redraw();
  }

  // ☑ task marks: a tap puts an X where it landed (on a box), a sideways swipe strikes the line through.
  function taskMark(c) {
    const p = c.p, k = p.length;
    if (!k) return false;
    const x1 = p[k - 3], pr = 0.6;
    if (Math.abs(x1 - c.x0) > 40) {  // strike: one straight, slightly wavy line at the swipe's mean height
      let sy = 0; for (let i = 1; i < k; i += 3) sy += p[i];
      const y = sy / (k / 3), xa = Math.min(c.x0, x1), xb = Math.max(c.x0, x1), pts = [];
      for (let x = xa; x <= xb; x += 6) pts.push(Math.round(x * 100) / 100, Math.round((y + Math.sin(x / 40) * 1.5) * 100) / 100, pr);
      pushAdd([{ p: pts, st: {}, seg: penSeg(xy(pts), {}) }]);
    } else {                          // X: two diagonals over a BOX-sized square centred on the tap
      const h = BOX / 2, d1 = [], d2 = [];
      for (let i = 0; i <= 8; i++) { const f = i / 8 * 2 * h - h; d1.push(c.x0 + f, c.y0 + f, pr); d2.push(c.x0 + f, c.y0 - f, pr); }
      pushAdd([{ p: d1, st: {}, seg: penSeg(xy(d1), {}) }, { p: d2, st: {}, seg: penSeg(xy(d2), {}) }]);
    }
    return true;
  }

  // --- type to ink --------------------------------------------------------------------------
  // T: a tap opens a box on the page's own lines (a notebook's rules, or lines printed on the PDF); it wraps
  // where the lines end, else before the page's edge. Enter is a new line; a tap outside, Esc or ⌘Enter is done.
  const HAND = "'Bradley Hand', 'Segoe Print', 'Comic Sans MS', cursive";
  const edge = () => (isPdf ? box.x + box.w - 20 : 650);  // where rm-pages wraps without `right`
  let glyph = null;  // the browser's hand font per px of its size: {xh, up, down}
  function hand() {
    if (glyph) return glyph;
    bctx.save(); bctx.font = "100px " + HAND;
    const m = bctx.measureText("x");
    bctx.restore();
    glyph = { xh: (m.actualBoundingBoxAscent || 45) / 100, up: (m.fontBoundingBoxAscent || 90) / 100, down: (m.fontBoundingBoxDescent || 30) / 100 };
    return glyph;
  }
  // where a text tapped at (x, y) goes: {x, y, right, pitch}; y is what rm-pages gets
  function textSpot(x, y) {
    if (!isPdf) return { x: Math.min(x, edge() - MIN_ROOM * textXh(NOTE_PITCH)), y, right: edge(), pitch: NOTE_PITCH };
    let pitch = PLAIN_PITCH, right = edge();
    if (bgImg) {
      const k = bgImg.width / box.w, c = bgImg.getContext("2d", { willReadFrequently: true });
      const read = (a, b, w, h) => c.getImageData(a, b, w, h).data;
      for (const dx of [0, 40, -40]) {  // a tap just beside a line's end still means that line
        const l = ruledLines(read, bgImg.width, bgImg.height, (x + dx - box.x) * k, k), at = l && onLine(l, (y - box.y) * k);
        if (!l || at === null) continue;
        const x0 = l.x0 / k + box.x + 6;
        pitch = l.pitch / k; right = Math.min(right, l.x1 / k + box.x);
        y = at / k + box.y - 3;  // just above the line
        x = Math.max(x0, x);
        if (right - x < MIN_ROOM * textXh(pitch)) x = x0;
        break;
      }
    }
    return { x: Math.max(box.x + 4, Math.min(x, right - MIN_ROOM * textXh(pitch))), y, right, pitch };
  }
  const roomy = (t) => ({ pitch: t.pitch || NOTE_PITCH, right: t.right || edge() });
  // a text not on the page as ink yet, laid out as rm-pages will
  function drawText(c, t) {
    const { pitch, right } = roomy(t), xh = textXh(pitch), y = baselineFor(t.y);
    c.font = (xh / hand().xh).toFixed(2) + "px " + HAND;
    textRows(t.s, xh, right - t.x).forEach((r, i) => {
      const w = r.s && c.measureText(r.s).width; if (!w) return;
      c.save(); c.translate(t.x + r.dx, y + i * pitch); c.scale(textWidth(r.s, xh) / w, 1); c.fillText(r.s, 0, 0); c.restore();
    });
  }
  let textAt = null;
  function openText(x, y) {
    textAt = textSpot(x, y);
    textBox.maxLength = TEXT_MAX;
    textBox.style.display = "block"; textBox.value = "";
    placeText();
    textBox.focus({ preventScroll: true });
    setStatus("Enter: new line · tap outside" + (mode === "mac" ? " or Esc" : "") + ": done");
  }
  // the box at its place and size on screen: each row as high as the page's, its letters on the line
  function placeText() {
    if (!textAt) return;
    const { x, y, right, pitch } = textAt, xh = textXh(pitch), g = hand(), size = xh / g.xh, st = textBox.style;
    const px = (v) => (v * scale).toFixed(2) + "px";
    st.fontSize = px(size); st.lineHeight = px(pitch);
    // letters as far apart as the ink's, so that a row holds as many words
    const s = textBox.value || "the quick brown fox";
    bctx.save(); bctx.font = "100px " + HAND;
    const flat = s.replace(/\s+/g, " ");
    st.letterSpacing = px((textWidth(flat, xh) - bctx.measureText(flat).width / 100 * size) / flat.length);
    bctx.restore();
    st.left = px(x - box.x); st.width = px(right - x);
    st.top = px(baselineFor(y) - (pitch + (g.up - g.down) * size) / 2 - box.y);
    st.height = px(pitch); st.height = Math.max(pitch * scale, textBox.scrollHeight).toFixed(2) + "px";
  }
  textBox.addEventListener("input", () => {
    placeText();
    const { x, y, right, pitch } = textAt || {};
    if (textAt && y + (textRows(textBox.value, textXh(pitch), right - x).length - 1) * pitch > box.y + box.h) setStatus("The text runs past the end of the page.");
  });
  // with a text open a tap elsewhere finishes it; an empty box moves there
  function textTap(x, y) {
    const had = textAt && textBox.value.trim();
    if (textAt) commitText();
    if (!had) openText(x, y);
  }
  function commitText() {
    const s = textBox.value.replace(/\s+$/, ""), at = textAt;
    textAt = null;  // first: hiding the box blurs it, which lands here again
    textBox.style.display = "none";
    if (s.trim() && at) {
      const t = { s, x: at.x, y: at.y, ...(isPdf ? { pitch: Math.round(at.pitch * 100) / 100, right: Math.round(at.right * 100) / 100 } : {}) };
      texts.push(t); undoStack.push({ kind: "text", t }); redoStack = []; redraw(); touched();
    } else { redraw(); if (changes()) saver.poke(); else idleStatus(); }
  }
  textBox.addEventListener("keydown", (ev) => {
    if (ev.isComposing) return;  // Enter picks a word of a Chinese keyboard
    if (ev.key === "Escape" || (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey))) { ev.preventDefault(); ev.stopPropagation(); commitText(); }
  });
  textBox.addEventListener("blur", () => { if (textAt) commitText(); });

  // --- undo, tools, nav ---------------------------------------------------------------------
  async function undo() {
    if (saver.busy || undoing) return;
    const h = undoStack[undoStack.length - 1]; if (!h) return;
    if (h.restored) return undoRestore(h);
    if (h.kind !== "saved") {
      undoStack.pop();
      redoStack.push(h);
      if (h.kind === "add") for (const a of h.list) { const i = added.indexOf(a); if (i >= 0) added.splice(i, 1); }
      if (h.kind === "text") texts.splice(texts.indexOf(h.t), 1);
      if (h.kind === "erase") for (const it of h.items) { if (it.id) erased.delete(it.id); else added.push(it.a); }
      redraw();
      if (changes()) touched(); else { keep(); saver.cancel(); state = undoStack.length ? "saved" : "idle"; refreshButtons(); idleStatus(); }
      return;
    }
    // a saved edit: ask rm-pages to put back the page as it was before it
    undoing = true; refreshButtons(); setStatus("Undoing…");
    try {
      const r = await fetch(url() + "/undo", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ edit_id: h.editId }) });
      const j = await r.json().catch(() => ({}));
      undoStack.pop();
      if (r.ok) rebase(n, view && view.hash, j.hash);
      if (r.ok) { changed = true; if (h.sent) redoStack.push({ kind: "resave", sent: h.sent }); await load(true); state = "saved"; setStatus("Undone."); }
      else if (r.status === 409) { await load(true); setStatus("Can't undo that: the page changed on the tablet since."); }
      else setStatus("Undo failed: " + (j.error || "HTTP " + r.status));
    } catch (e) { setStatus("Undo failed: " + e.message); }
    undoing = false; refreshButtons();
  }
  // redo: a local change goes back on the page; an undone save is sent again (its strokes, erasures, text)
  function redo() {
    if (saver.busy || undoing) return;
    const h = redoStack.pop(); if (!h) return;
    if (h.kind === "resave") {
      const list = h.sent.added.map((a) => ({ ...a }));
      added.push(...list); for (const id of h.sent.erased) erased.add(id); texts.push(...h.sent.texts.map((t) => ({ ...t })));
      undoStack.push({ kind: "add", list });
    } else {
      if (h.kind === "add") added.push(...h.list);
      if (h.kind === "text") texts.push(h.t);
      if (h.kind === "erase") for (const it of h.items) { if (it.id) erased.add(it.id); else { const i = added.indexOf(it.a); if (i >= 0) added.splice(i, 1); } }
      undoStack.push(h);
    }
    redraw(); touched();
  }
  const TOOLS = [["toolRead", "read"], ["toolPen", "pen"], ["hl", "hl"], ["toolErase", "erase"], ["toolText", "text"], ["check", "check"]];
  let opened = null;  // the tool whose options pill is showing
  function setTool(t, keep) {
    const was = tool;
    tool = t;
    for (const [r, name] of TOOLS) {
      const on = name === t || (name === "pen" && isPen(t));
      $(r).classList.toggle("on", on); $(r).setAttribute("aria-pressed", String(on));
    }
    if (!keep && t !== "read") { prefs.tool = t; if (isPen(t)) prefs.pen = t; savePrefs(); }
    root.classList.toggle("reading", t === "read");
    if (t !== "text" && textAt) commitText();
    if (opts.onTool && (was === "read") !== (t === "read")) opts.onTool(t === "read");
    if (view && !failedLoad && state !== "error") banner(note());
    if (isDraw(t)) showOpts(t); else hideOpts();
    swatches();
    if (t !== "read" && was === "read" && $("toast")) $("toast").style.opacity = "0";
    // a pen before the reading prefetch: fetch the strokes now
    if (t !== "read" && !view && !failedLoad && !loadingN && inkTimer) { clearTimeout(inkTimer); inkTimer = 0; load(); }
    wantText();
    refreshButtons(); placeOpts(); idleStatus();
  }
  // the pen and highlighter buttons show their colour and width
  function swatches() {
    const pen = isPen(tool) ? tool : lastPen(), sl = prefs.slots[DRAW[pen]];
    for (const [r, st, h] of [["toolPen", { c: sl.c, s: sl.s }, { fine: 2, normal: 3, bold: 5 }[sl.s] || 3], ["hl", { t: "highlighter", s: prefs.hl.s }, 4]]) {
      const sw = $(r).querySelector(".ie-sw");
      sw.style.background = looks(st).c; sw.style.height = h + "px";
    }
  }
  // the options pill (mockup v2, Goodnotes style): under the bar while a pen or the highlighter is
  // picked: which of the three pens, its size, its colour (pens); the highlighter's size
  function hideOpts() { if ($("opts").hidden) return; $("opts").hidden = true; opened = null; pillRoom(true); }
  function showOpts(t) {
    if (root.classList.contains("bare")) return;  // the page alone: a tap brings the bars back
    const hl = t === "hl", sl = hl ? prefs.hl : prefs.slots[DRAW[t]];
    opened = t;
    const ks = $("optsKinds"); ks.textContent = "";
    for (const k of hl ? [] : ["pen1", "pen2", "pen3"]) {
      const b = document.createElement("button"); b.className = "ie-k" + (k === t ? " on" : ""); b.dataset.kind = k;
      const i = DRAW[k], ps = prefs.slots[i];
      b.title = "Pen " + (i + 1) + (i === 0 ? " · your tablet pen" : "") + " (" + (i + 1) + ")"; b.setAttribute("aria-label", "Pen " + (i + 1));
      b.innerHTML = '<span class="ie-ic">' + IC.pen + "</span><i></i>";
      b.querySelector("i").style.background = looks({ c: ps.c, s: ps.s }).c;
      b.onclick = () => setTool(k);
      ks.append(b);
    }
    ks.hidden = $("optsSep1").hidden = hl;
    const zs = $("optsSizes"); zs.textContent = "";
    for (const z of ["fine", "normal", "bold"]) {
      const b = document.createElement("button"); b.className = "ie-th" + (sl.s === z ? " on" : ""); b.dataset.size = z;
      b.title = z === "normal" ? (hl ? "normal" : "your pen's width") : z; b.setAttribute("aria-label", "Size " + z);
      const i = document.createElement("i"); const d = { fine: 5, normal: 9, bold: 13 }[z] + "px"; i.style.width = i.style.height = d; b.append(i);
      b.onclick = () => { sl.s = z; savePrefs(); swatches(); showOpts(t); };
      zs.append(b);
    }
    const cs = $("optsColours"); cs.textContent = "";
    cs.hidden = hl; $("optsSep2").hidden = hl && !isPdf;
    const sn = $("optsSnap"), on = snapping();
    sn.hidden = !hl || !isPdf; sn.classList.toggle("on", on); sn.setAttribute("aria-pressed", String(on));
    sn.title = on ? "The highlighter follows the printed words" : "The highlighter draws freehand";
    sn.onclick = () => { prefs.hl.snap = !on; savePrefs(); wantText(); showOpts(t); };
    if (!hl) {
      // pen 1's black is your own tablet pen (same tool and width as the tablet strokes)
      for (const c of [DRAW[t] === 0 ? null : "black", "gray", "blue", "red", "green"]) {
        const b = document.createElement("button"); b.className = "ie-s" + (sl.c === c ? " on" : ""); b.dataset.colour = c || "mine";
        b.title = c ? c : "your tablet pen"; b.setAttribute("aria-label", "Colour " + b.title);
        const i = document.createElement("i"); i.style.background = looks(c ? { c } : {}).c; b.append(i);
        b.onclick = () => { sl.c = c; savePrefs(); swatches(); showOpts(t); };
        cs.append(b);
      }
    }
    if ($("opts").hidden) { $("opts").hidden = false; pillRoom(true); }
    placeOpts();
  }
  function placeOpts() {
    const box = $("opts");
    if (box.hidden) return;
    if (mode === "phone") { box.style.left = box.style.top = ""; return; }
    // centred under the tools, inside the window, just below the bar
    const r = $("tools").getBoundingClientRect(), hb = root.querySelector("header").getBoundingClientRect();
    const w = box.offsetWidth;
    // clear of the undo/redo pill
    const from = $("hist").hidden ? 8 : $("hist").getBoundingClientRect().right + 8;
    box.style.left = Math.max(from, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8)) + "px";
    box.style.top = (hb.bottom + 8) + "px";
  }
  $("toolRead").onclick = () => setTool("read");
  $("toolPen").onclick = () => { if (!isPen(tool)) setTool(lastPen()); };
  $("hl").onclick = () => setTool("hl");
  $("toolErase").onclick = () => setTool("erase");
  $("toolText").onclick = () => setTool("text");
  $("check").onclick = () => setTool("check");
  $("check").hidden = isPdf;  // task marks belong to the notebooks
  $("undo").onclick = undo;
  $("redo").onclick = redo;
  // ‹: back to the folder (the one-screen reader); Done: close the phone's editor
  $("done").onclick = () => (unified ? back() : close());
  if (!unified) { $("done").textContent = "Done"; $("done").className = ""; $("done").title = "Back to reading (Esc)"; $("done").setAttribute("aria-label", "Done"); }
  $("side").onclick = () => { sideOn = !sideOn; prefs.side = sideOn; savePrefs(); applySide(); layout(); strip(); };
  function toggleZoom() { zoom = zoom === 1 ? 2 : 1; layout(); }
  // iPad reading: a tap hides the bars (the page alone), another brings them back
  let bareAt = null;  // [scrollTop before the bars went, right after]
  function toggleBars() {
    const y = pageEl.getBoundingClientRect().top, top = wrap.scrollTop;
    const bare = root.classList.toggle("bare");
    if (bare) hideOpts(); else if (isDraw(tool)) showOpts(tool);
    layout();
    if (bare) { wrap.scrollTop += pageEl.getBoundingClientRect().top - y; bareAt = [top, wrap.scrollTop]; }  // the page stays put, as far as it can
    else if (bareAt) wrap.scrollTop = bareAt[0] + top - bareAt[1];  // back where it was, plus what was scrolled since
  }
  for (const [r, d] of [["prev", -1], ["back", -1], ["next", 1], ["fwd", 1]]) $(r).onclick = () => go(n + d);
  // hold E: the eraser while the key is down, back to the tool it replaced when it comes up
  let holdE = null;
  listen(document, "keyup", (ev) => {
    if ((ev.key === "e" || ev.key === "E") && holdE) {
      if (Date.now() - holdE.at > 300 && tool === "erase") setTool(holdE.prev, true);
      holdE = null;
    }
  });
  listen(document, "keydown", (ev) => {
    if (ev.target === textBox) return;
    if (ev.target && ev.target.closest && ev.target.closest("input, textarea, select")) return;  // the tag field
    const mod = ev.metaKey || ev.ctrlKey;
    if (mod && (ev.key === "z" || ev.key === "Z") && ev.shiftKey) { ev.preventDefault(); redo(); }
    else if (mod && ev.key === "z") { ev.preventDefault(); undo(); }
    else if (mod && ev.key === "s") { ev.preventDefault(); saver.flush(); }
    else if (mod && ev.shiftKey && (ev.key === "N" || ev.key === "n")) { ev.preventDefault(); if (canPages()) addPage(n, "after"); }
    else if (mod && ev.key === "Backspace") { ev.preventDefault(); if (canPages()) { if (sel.size > 1) removeMany([...sel]); else removePage(n); } }
    else if (mod) return;
    else if (ev.key === "Escape") { if (dismiss()) return; if (tool !== "read") setTool("read"); else if (!unified) close(); }
    else if (ev.key === "p" || ev.key === "1") setTool("pen1");
    else if (ev.key === "2") setTool("pen2");
    else if (ev.key === "3") setTool("pen3");
    else if (ev.key === "h") setTool("hl");
    else if (ev.key === "e") { if (!ev.repeat && view) { holdE = { at: Date.now(), prev: tool === "erase" ? writeTool() : tool }; setTool("erase", true); } }
    else if (ev.key === "t") setTool("text");
    else if (ev.key === "ArrowLeft" && !$("prev").disabled) go(n - 1);
    else if (ev.key === "ArrowRight" && !$("next").disabled) go(n + 1);
  });
  // what to know before writing on this page; nothing while only reading
  function note() {
    const lost = !view.editable && added.length + texts.length ? " What you just wrote here can't be saved." : "";
    if (!view.editable && view.pages_editable) return tool === "read" && !lost ? "" : EMPTY_PAGE + lost;
    if (tool === "read" && !lost) return "";
    if (!view.editable) return (view.hint || READ_ONLY) + lost;
    const age = view.tablet_changed_at ? (Date.now() - Date.parse(view.tablet_changed_at)) / 60000 : null;
    return age !== null && age < 10 ? "Written on the tablet " + Math.max(1, Math.round(age)) + " min ago. Let it sync first." : "";
  }
  function banner(s, retry) {
    const b = $("banner"); b.textContent = s; b.classList.toggle("show", !!s);
    root.classList.toggle("msg", !!s);  // an Undo toast moves up, clear of it
    if (retry) { const r = document.createElement("button"); r.dataset.r = "retry"; r.textContent = "Retry"; r.onclick = retry; b.append(" ", r); }
  }
  // the ink did not load: the page image stays, new strokes stay on it (saved after Retry)
  function loadFailed(why) {
    failedLoad = true;
    heads(); strip();
    againTimer = setTimeout(() => { if (failedLoad) load(); }, AGAIN_MS);
    // with a copy from last time on screen there is nothing to do for Mike: the bar says it is one
    if (!view) banner("Page " + n + " ink did not load: " + why + "." + (changes() ? " Your new strokes are kept." : ""), retryLoad);
    refreshButtons(); idleStatus();
  }
  const retryLoad = () => { banner(""); load(); };
  // a GET that gives up: over the slow link home a dropped connection otherwise left "Loading page 43…" forever (2026-12-27)
  async function getJSON(u, ms = LOAD_TIMEOUT_MS) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms);
    try {
      const r = await fetch(u, { cache: "no-store", signal: ac.signal });
      return { r, j: await r.json().catch(() => ({})) };
    } finally { clearTimeout(t); }
  }
  function netError(e) {
    return e && e.name === "AbortError" ? "no answer in " + Math.round(LOAD_TIMEOUT_MS / 1000) + " s: the connection home is slow or down"
      : "the connection home dropped";
  }
  // false: this page's strokes could be neither sent nor kept, so it stays
  async function go(m, auto) {
    const c = count();
    if (m < 1 || (c && m > c) || m === n) return;
    if (textAt) commitText();  // it belongs to this page
    // what is not saved yet goes on by itself: sent now, or later from the outbox
    if (changes() && !keep() && !(await saver.flush())) {
      banner("This page is not saved yet. Trying again; turn the page once it says Saved.", failedLoad ? retryLoad : null);
      return false;
    }
    const pending = changes() > 0;
    if (pending && view && fresh) saver.flush();
    enterPage(m);
    if (pending && !saver.busy) sendAll(api);
    if (onPage) onPage(n, auto);
  }
  // show page m at once (its strokes as last seen, else the PDF image) and ask for its ink after
  // INK_DELAY_MS (at once while writing, or with now); returns the ink load when now
  function enterPage(m, now) {
    n = m; view = null; fresh = false; bgImg = null; pdfBox = null; bgClean = false;
    added = []; erased = new Set(); texts = []; undoStack = []; redoStack = []; state = "idle"; offline = false;
    failedLoad = false; banner(""); cur = null; restored = new Set();
    clearTimeout(inkTimer); clearTimeout(aheadTimer); clearTimeout(againTimer); inkTimer = 0; loadingN = 0; asks++; gone = 0;
    holdPage(docId, n);
    putBack(keptKey(docId, n));
    // a PDF page not seen yet: the last page's size until its own is known
    sized = !isPdf;
    if (seen.has(m)) showView(seen.get(m), false);
    else {
      heads();
      if (!setBox(isPdf ? box : PAGE)) redraw();
      strip(); refreshButtons(); idleStatus();
      cacheGet(viewKey(docId, m)).then((v) => {
        if (closed || n !== m || view) return;
        if (v) showView(v, false);
        if (needsImage()) drawBg(m);
      });
    }
    if (view && needsImage()) drawBg(m);
    if (now) return load();
    inkTimer = setTimeout(() => { inkTimer = 0; load(); }, tool === "read" ? INK_DELAY_MS : 0);
    return Promise.resolve(true);
  }
  // the pages next to this one, so that turning to them shows their ink at once
  async function fetchAhead() {
    for (const m of [n + 1, n - 1]) {
      if (m < 1 || m > count() || ahead.has(m) || closed) continue;
      ahead.add(m);
      const at = pagesRev;
      try {
        const { r, j } = await getJSON(url(m));
        if (r.ok && at === pagesRev && !closed && n !== m) { seen.set(m, j); cachePut(viewKey(docId, m), j); }
      } catch (e) { ahead.delete(m); return; }
    }
  }
  // Filmstrip images: each one is rendered on demand by rm-pages (~1-2 s), so asking for all of a
  // 50-page notebook at once left the strip blank for ~10 s. Load only thumbnails in or near view,
  // at most 4 at a time; one that fails is asked for twice more.
  const thumbs = (() => {
    let queue = [], loading = new Set(), io = null;
    const pump = () => {
      while (loading.size < 4 && queue.length) {
        const img = queue.shift();
        if (!img.isConnected || img.getAttribute("src")) continue;
        loading.add(img);
        img.onload = () => { if (loading.delete(img)) pump(); };
        img.onerror = () => {
          if (!loading.delete(img)) return;
          const tries = +(img.dataset.tries || 0) + 1;
          img.dataset.tries = tries;
          img.removeAttribute("src");
          if (tries < 3) setTimeout(() => { queue.push(img); pump(); }, tries * 1500);
          pump();
        };
        img.src = img.dataset.src;
      }
    };
    return {
      // what is still on its way is for the old page numbers: given up
      reset() {
        if (io) io.disconnect();
        const old = loading;
        queue = []; io = null; loading = new Set();
        for (const img of old) img.removeAttribute("src");
      },
      watch(img) {
        if (!io) {
          io = new IntersectionObserver((es) => {
            for (const e of es) if (e.isIntersecting) { io.unobserve(e.target); queue.push(e.target); }
            pump();
          }, { root: $("strip"), rootMargin: "200px 0px" });
        }
        io.observe(img);
      },
    };
  })();
  let stripImgs = [];           // the filmstrip's images, page 1 first; spliced when pages come and go
  function strip() {
    const total = count();
    if (mode === "phone" || !sideOn || !total || !thumb) return;
    const s = $("strip"), key = total + (canPages() ? "+" : "");
    if (s.dataset.count !== key) {
      const top = s.scrollTop;
      s.dataset.count = key; s.textContent = "";
      thumbs.reset();
      const had = stripImgs;
      stripImgs = [];
      clearSel();
      const pages = canPages();
      const slot = (k, where) => {  // a blue + between two thumbnails: a blank page there
        const b = document.createElement("button"); b.className = "ie-slot"; b.dataset.slot = k + where;
        b.title = "Add a blank page here"; b.setAttribute("aria-label", "Add a page " + where + " page " + k);
        b.onclick = () => addPage(k, where); s.append(b);
      };
      for (let k = 1; k <= total; k++) {
        if (pages && k > 1) slot(k, "before");
        const a = document.createElement("a"); a.href = "#"; a.dataset.n = k;
        a.onclick = (e) => {
          e.preventDefault();
          if (pages && (e.shiftKey || e.metaKey || e.ctrlKey)) { pick(k, e.shiftKey); return; }
          clearSel(); go(k);
        };
        if (pages) a.oncontextmenu = (e) => { e.preventDefault(); thumbMenu(k, e.clientX, e.clientY); };
        // a picture already here stays with its page, whatever number that has now
        let img = had[k - 1];
        if (!img || !img.naturalWidth) {
          img = document.createElement("img"); img.alt = "";
          img.dataset.src = thumb(k, 200) + (pagesRev ? "?v=" + pagesRev : "");
          thumbs.watch(img);
        }
        stripImgs.push(img);
        const sp = document.createElement("span"); sp.textContent = k;
        a.append(img, sp); s.append(a);
      }
      if (pages) {
        const b = document.createElement("button"); b.className = "ie-new"; b.dataset.r = "newTile";
        b.title = "Add a page at the end"; b.innerHTML = "<b>+</b><span>new</span>";
        b.onclick = () => addPage(count(), "after"); s.append(b);
      }
      s.scrollTop = top;
    }
    for (const a of s.querySelectorAll("a")) a.classList.toggle("cur", +a.dataset.n === n);
    const c = s.querySelector(".cur"); if (c) c.scrollIntoView({ block: "nearest" });
  }

  // --- server -------------------------------------------------------------------------------
  // page n's strokes as the server has them now. Changes not saved yet stay (strokes drawn before they
  // landed get Mike's pen; what the page has already is dropped: see outbox.unsaved). One GET at a time:
  // whoever asks meanwhile gets that one's answer, unless the page was written since (again)
  function load(again) {
    if (asking && asking.n === n && asking.ask === asks && !again) return asking.p;
    const mine = { n, ask: ++asks };
    mine.p = loadNow(mine.ask).finally(() => { if (asking === mine) asking = null; });
    asking = mine;
    return mine.p;
  }
  async function loadNow(ask) {
    clearTimeout(inkTimer); clearTimeout(againTimer); inkTimer = 0;
    loadingN = n;
    if (!view) failedLoad = false;
    if (!fresh) idleStatus();
    let r, j;
    try { ({ r, j } = await getJSON(url())); }
    catch (e) {
      if (!closed && ask === asks) { loadingN = 0; loadFailed(netError(e)); }
      return false;
    }
    if (closed || ask !== asks) return false;
    loadingN = 0;
    if (!r.ok) {
      // the page of the saved copy is gone; a single 404 also comes while the tablet syncs
      if (r.status === 404 && view && !fresh && ++gone > 2) {
        keep(); cacheForget(docId); seen.clear();
        view = null; added = []; erased = new Set(); texts = [];
        redraw(); drawBg(n);
      }
      loadFailed(j.error || ("HTTP " + r.status));
      return false;
    }
    failedLoad = false; gone = 0;
    if (!pdfIds.has(n)) pdfIds.set(n, new Set(j.strokes.map((s) => s.id)));
    offline = false;
    showView(j, true);
    cachePut(viewKey(docId, n), j);
    wantBase(); wantText();
    // strokes written while the ink loaded: save them now
    if (changes() && view.editable && state !== "saving") touched();
    clearTimeout(aheadTimer); aheadTimer = setTimeout(fetchAhead, AHEAD_MS);
    return true;
  }
  // put a page view on screen: the server's answer (isFresh), or the copy kept from last time, which can
  // be written on just the same
  function showView(j, isFresh) {
    if (view && view.page_id !== j.page_id) {  // pages moved elsewhere: what was written belongs to the page that showed
      keep();
      added = []; erased = new Set(); texts = []; undoStack = []; redoStack = [];
    }
    view = j; penInfo = j; fresh = isFresh;
    holdPage(docId, n, j.page_id);
    seen.set(n, j);
    if (!j.typed && !isPdf) bgImg = null;
    if (j.geom) sized = true;
    pagesOk = !!(j.editable && j.pages_editable);
    putBack(keptKey(docId, n, j.page_id));
    if (isFresh) {
      const left = unsaved({ added, erased: [...erased], texts }, j);
      if (left.added.length < added.length) {
        undoStack = undoStack.map((h) => (h.kind === "add" ? { ...h, list: h.list.filter((a) => left.added.includes(a)) } : h)).filter((h) => h.kind !== "add" || h.list.length);
      }
      added = left.added; erased = new Set(left.erased);
      if (state === "error" || state === "dirty") state = changes() ? "dirty" : "saved";
    }
    keep();
    for (const a of added) a.seg = penSeg(xy(a.p), a.st);
    heads();
    swatches();
    if (opened) showOpts(opened);
    const age = view.tablet_changed_at ? (Date.now() - Date.parse(view.tablet_changed_at)) / 60000 : null;
    $("synced").textContent = age === null ? "" : "last written on the tablet " + ago(age);
    banner(note());
    if (!setBox(extent(view))) redraw();
    strip(); refreshButtons(); idleStatus();
  }
  function ago(min) {
    if (min < 60) return Math.max(1, Math.round(min)) + " min ago";
    if (min < 48 * 60) return Math.round(min / 60) + " h ago";
    return Math.round(min / 1440) + " days ago";
  }
  // one autosave: everything not saved yet, in one POST; true when the page is saved
  async function saveNow(retried) {
    if (!changes()) return true;
    if (cur) { saver.poke(); return true; }  // the pen is down: after it lifts
    // only onto the page as the server has it now: a saved copy may be older
    if (!fresh && !(await load())) {
      if (closed || !changes()) return true;
      if (failedLoad) { state = "error"; offline = true; lastError = "no connection home."; refreshButtons(); idleStatus(); }
      return false;
    }
    if (!changes() || cur) { if (cur) saver.poke(); return true; }
    const pg = n, v = view, key = myKey(), here = () => pg === n && !closed;
    const sent = { ...oneSave({ added, erased, texts }), depth: undoStack.length };
    const all = sent.added.length === added.length && sent.erased.length === erased.size && sent.texts.length === texts.length;
    state = "saving"; refreshButtons();
    let r, j;
    try {
      r = await fetch(url(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(saveBody(v.hash, sent)) });
      j = await r.json().catch(() => ({}));
    } catch (e) {
      if (!here()) return true;  // the outbox has it
      state = "error"; offline = true; lastError = "no connection home."; refreshButtons(); idleStatus();
      return false;
    }
    offline = false;
    if (r.ok) {
      changed = true;
      rebase(pg, v.hash, j.hash);
      dropSent(key, sent);
      if (closed) { added = []; erased = new Set(); texts = []; }
      if (!here()) {  // the page was turned meanwhile: its copy gets the new strokes for the next visit
        seen.delete(pg); ahead.delete(pg);
        if (!closed) getJSON(url(pg)).then(({ r: r2, j: j2 }) => { if (r2.ok && n !== pg) { seen.set(pg, j2); cachePut(viewKey(docId, pg), j2); } }).catch(() => {});
        return true;
      }
      undoStack = all ? afterSave(undoStack, sent.depth, j.edit_id) : undoStack;
      const top = undoStack.find((h) => h.kind === "saved" && h.editId === j.edit_id);
      if (top) top.sent = sent;  // what redo sends again after this save is undone
      // what came while the save was in flight stays pending
      added = added.filter((a) => !sent.added.includes(a));
      for (const id of sent.erased) erased.delete(id);
      texts = texts.filter((t) => !sent.texts.includes(t));
      // what was just saved stays on screen until the page comes back with it (or if that reload fails)
      const gone = new Set(sent.erased);
      view = { ...view, hash: j.hash || view.hash, sentTexts: [...(view.sentTexts || []), ...sent.texts],
        strokes: [...view.strokes.filter((s) => !gone.has(s.id)), ...sent.added.map((a) => ({ id: "", tmp: true, seg: [a.seg], box: [0, 0, 0, 0] }))] };
      seen.set(n, view);  // coming back to this page shows these strokes, not the older PDF
      state = changes() ? "dirty" : "saved";
      await load(true);
      if (opts.onSaved) opts.onSaved();
      if (!here()) return true;
      state = changes() ? "dirty" : "saved"; refreshButtons(); idleStatus();
      if (changes()) saver.poke();
      return true;
    }
    if (!here()) return true;
    if (r.status === 409 && !retried) {  // the tablet wrote the page meanwhile: reload it under the changes, once
      if (!(await load(true))) return !here();
      return saveNow(true);
    }
    state = "error"; lastError = j.error || "HTTP " + r.status;
    if (r.status === 403 || r.status === 409) {  // a retry won't help: say so and keep the changes on screen
      banner(r.status === 403 ? (isPdf && j.error) || READ_ONLY : "The page keeps changing on the tablet; your last strokes are not saved.");
    }
    refreshButtons(); idleStatus();
    return false;
  }
  const saver = new Saver({ save: () => saveNow(false), onIdle: () => { if (closed) return; refreshButtons(); sendAll(api); } });

  // before leaving: what is not saved yet is kept (the outbox sends it); without localStorage, saved now,
  // or false when that failed and Mike chose to stay. wait: Done on the phone, whose reader shows the PDF
  // with the new ink next
  async function settle(wait) {
    if (textBox.style.display === "block") commitText();
    if (!changes()) return true;
    const kept = keep();
    if (kept && !(wait && view && !failedLoad)) return true;
    return (await saver.flush()) || kept || window.confirm("Your last strokes are not saved (" + (lastError || "the connection is slow") + "). Leave anyway?");
  }
  // the listeners and timers go (the host removes the DOM)
  function destroy() {
    if (closed) return;
    closed = true;
    saver.cancel();
    clearTimeout(toastTimer); clearTimeout(inkTimer); clearTimeout(aheadTimer); clearTimeout(againTimer); bgTok++;
    holdPage(null);
    thumbs.reset();
    for (const f of off) f();
  }
  // the host goes away without asking (the browser's Back): what is not saved is sent now, or, when the
  // page is not known to be the server's, by the outbox
  function leave() {
    if (closed) return;
    const pending = changes() > 0;
    keep();
    if (pending && fresh) saver.flush().then(() => sendAll(api));
    destroy();
    if (pending && !fresh) sendAll(api);
  }
  async function close() {
    if (closed || !(await settle(true))) return;
    destroy();
    sendAll(api);
    root.classList.remove("ink-ed", "mac", "ipad", "phone", "unified");
    root.innerHTML = "";
    if (onClose) onClose(changed);
  }
  async function back() {
    if (closed || !(await settle())) return;
    if (opts.onBack) opts.onBack();
  }

  // --- pages: add, remove, restore ------------------------------------------------------------
  // only in notebooks rm-pages says may change (inbox, Work, "AI ..."), read from the page view
  function canPages() { return view ? !!(view.editable && view.pages_editable) : pagesOk; }
  const docUrl = (s) => `${api}/edit/docs/${encodeURIComponent(docId)}/${s}`;
  async function post(u, body) {
    const r = await fetch(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
    return j;
  }
  // page k's view (its id and strokes): the one on screen, or fetched
  async function pageInfo(k) {
    if (k === n && view) return view;
    const r = await fetch(url(k), { cache: "no-store" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
    return j;
  }
  function newRev() { pagesRev = Date.now(); lastRev.set(docId, pagesRev); $("strip").dataset.count = ""; }
  // the pages changed elsewhere, nobody knows how: everything is asked for again
  function moved() {
    newRev(); stripImgs = []; seen.clear(); ahead.clear(); pdfIds.clear(); pageCount = 0; toldPages = 0;
    cacheForget(docId);
    nextPdf = null; pdfAt = null; pdfP = null; pdfOld = true;  // asked again when a page needs its image
  }
  // page k was added (by 1) or removed (by -1) here, `total` pages now: every other page keeps its picture,
  // strokes and PDF page under its new number, so nothing goes blank while the server draws the PDF again
  // (2026-12-28: over a slow link the whole notebook stayed white after an add or a remove).
  // blank: the added page is a new, empty one, else like this view
  function shifted(k, by, total, blank) {
    if (!pdfAt) pdfAt = Array.from({ length: count() }, (_, i) => i + 1);
    for (const list of [pdfAt, stripImgs]) {
      if (by > 0) list.splice(k - 1, 0, list === pdfAt ? 0 : null); else list.splice(k - 1, 1);
    }
    for (const m of [seen, pdfIds]) shiftPages(m, k, by);
    if (blank) seen.set(k, { ...blank, hash: null, strokes: [], pdf_page: null, typed: false, tablet_changed_at: null });
    ahead.clear();
    for (const [m, v] of seen) seen.set(m, { ...v, n: m, page_count: total });
    // this browser's saved pages are under their old numbers
    cacheForget(docId).then(() => { for (const [m, v] of seen) if (v.hash) cachePut(viewKey(docId, m), v); });
    pageCount = total; view = null; shift = true;
    newRev();
  }
  let shift = false;            // pages came or went since the PDF was last asked for
  // the PDF with the pages as they are now; the one at hand shows until it lands (or stays, if it fails)
  function refreshPdf() {
    shift = false;
    pdfOld = true;
    if (!pdfP) { pdfAt = null; return; }  // no page needed it so far
    const p = nextPdf = opts.pdf(true);
    p.then(() => {
      if (closed || nextPdf !== p) return;
      nextPdf = null; pdfP = p; pdfAt = null;
      const shown = bgImg && pdfIds.get(n);
      pdfIds.clear();
      if (shown) pdfIds.set(n, shown);
      else if (view) pdfIds.set(n, new Set(view.strokes.map((s) => s.id)));
      if (needsImage() && !bgImg) drawBg(n);
    }, () => {});
  }
  // run one page operation: save the page first, one at a time, then show page `to` of the new list
  async function pageOp(what, fn) {
    if (pageBusy || closed) return;
    hideMenu();
    if (changes() && !(await saver.flush())) { banner("This page is not saved yet. Try again once it says Saved."); return; }
    // strokes that wait for a page known only by its number, which is about to change
    const loose = () => listKept().some(({ entry: e }) => e.doc === docId && !e.pageId && !e.error);
    if (loose()) await sendAll(api);
    if (loose()) { banner("Strokes on another page are not sent yet. Try again in a moment."); return; }
    pageBusy = true; setStatus(what + "…");
    const had = pageCount;
    try {
      const to = await fn();
      changed = true;
      refreshPdf();
      if (onPage) onPage(to, pageCount < had);  // a removed page is no place to go Back to
      await enterPage(to, true);
      return true;
    } catch (e) {
      setStatus(what + " failed: " + e.message);
      const why = $("msg").textContent;
      if (/changed|reload/i.test(e.message)) { moved(); await enterPage(n, true); setStatus(why); }
      else if (shift) {  // some of several pages went before it failed
        refreshPdf();
        const to = Math.min(n, pageCount);
        if (onPage) onPage(to, true);
        await enterPage(to, true); setStatus(why);
      }
      return false;
    } finally { pageBusy = false; }
  }
  function addPage(k, where) {
    let made = null;
    return pageOp("Adding a page", async () => {
      const info = await pageInfo(k);
      made = await post(url(k) + "/insert", { page_id: info.page_id, where });
      shifted(made.n, 1, made.page_count, { ...info, page_id: made.page_id });
      return made.n;
    }).then((ok) => {
      if (ok && made) pageToast("New page " + made.n, () => pageOp("Undoing", async () => {
        const j = await post(url(made.n) + "/remove", { page_id: made.page_id });
        shifted(made.n, -1, j.page_count);
        return j.n;
      }));
    });
  }
  async function removePage(k) {
    if (pageBusy) return;
    hideMenu();
    let info;
    try { info = await pageInfo(k); } catch (e) { setStatus("Remove failed: " + e.message); return; }
    if (info.page_count <= 1) { setStatus("A notebook keeps at least one page."); return; }
    const ink = (info.strokes || []).length;
    if (ink && !(await ask("Remove page " + k + "?", "It has " + ink + " stroke" + (ink > 1 ? "s" : "") +
        ". It disappears from the tablet after the next sync; you can restore it from Removed pages."))) return;
    let gone = null;
    const ok = await pageOp("Removing page " + k, async () => {
      gone = await post(url(k) + "/remove", { page_id: info.page_id });
      shifted(k, -1, gone.page_count);
      return gone.n;
    });
    if (ok && gone) pageToast("Page " + k + " removed", () => restore(gone.removed));
  }
  // several pages at once: highest number first, so the numbers still to go don't move
  async function removeMany(list) {
    if (pageBusy) return;
    hideMenu();
    const ks = [...new Set(list)].sort((a, b) => b - a);
    if (ks.length === 1) { clearSel(); return removePage(ks[0]); }
    let infos;
    try { infos = await Promise.all(ks.map((k) => pageInfo(k))); } catch (e) { setStatus("Remove failed: " + e.message); return; }
    if (ks.length >= infos[0].page_count) { setStatus("A notebook keeps at least one page: leave one out."); return; }
    const inked = infos.filter((i) => (i.strokes || []).length);
    const ink = inked.reduce((t, i) => t + i.strokes.length, 0);
    if (inked.length && !(await ask("Remove " + ks.length + " pages?",
        (inked.length === ks.length ? "They have " : inked.length + " of them have ") + ink + " stroke" + (ink > 1 ? "s" : "") +
        ". They disappear from the tablet after the next sync; you can restore them from Removed pages."))) return;
    const gone = [];
    const ok = await pageOp("Removing " + ks.length + " pages", async () => {
      let to = n;
      for (let i = 0; i < ks.length; i++) {
        try {
          const j = await post(url(ks[i]) + "/remove", { page_id: infos[i].page_id });
          shifted(ks[i], -1, j.page_count);
          gone.push(j.removed); to = j.n;
        } catch (e) {
          if (gone.length) { throw new Error("removed " + gone.length + " of " + ks.length + ", then: " + e.message); }
          throw e;
        }
      }
      return Math.min(ks[ks.length - 1], to);
    });
    clearSel();
    if (ok && gone.length) pageToast(gone.length + " pages removed", () => pageOp("Restoring " + gone.length + " pages", async () => {
      let to = n;
      for (const id of gone.slice().reverse()) to = await bringBack(id);
      return to;
    }));
  }
  // shift-click: the range from the last picked page (or the one shown); ⌘-click: add/drop one
  function pick(k, range) {
    if (range) {
      const a = anchor || n;
      sel = new Set();
      for (let i = Math.min(a, k); i <= Math.max(a, k); i++) sel.add(i);
    } else {
      if (!sel.size && k !== n) sel.add(n);
      if (sel.has(k)) sel.delete(k); else sel.add(k);
      anchor = k;
    }
    if (!anchor) anchor = n;
    showSel();
  }
  function clearSel() { sel = new Set(); anchor = 0; showSel(); }
  function showSel() {
    const s = root.querySelector('[data-r="strip"]'), bar = root.querySelector('[data-r="selbar"]');
    if (!s || !bar) return;
    for (const a of s.querySelectorAll("a")) a.classList.toggle("sel", sel.has(+a.dataset.n));
    bar.hidden = sel.size < 2;
    if (!bar.hidden) { root.querySelector('[data-r="ptoast"]').classList.remove("show"); clearTimeout(toastTimer); }
    $("selMsg").textContent = sel.size + " pages selected";
    $("selRemove").textContent = "Remove " + sel.size + " pages";
  }
  $("selRemove").onclick = () => removeMany([...sel]);
  $("selClear").onclick = clearSel;

  async function bringBack(pageId) {
    const j = await post(docUrl("restore"), { page_id: pageId });
    shifted(j.n, 1, j.page_count);
    return j.n;
  }
  function restore(pageId) { return pageOp("Restoring", () => bringBack(pageId)); }

  // the menu: under the Page button (mac, iPad), a bottom sheet (phone), or at the pointer (thumbnail)
  function openMenu(items, at) {
    hideOpts();
    const m = $("menu");
    m.textContent = "";
    for (const it of items) {
      if (it === "-") { const hr = document.createElement("hr"); m.append(hr); continue; }
      const b = document.createElement("button"); b.setAttribute("role", "menuitem"); b.dataset.act = it.act;
      if (it.danger) b.className = "danger";
      b.innerHTML = `<i>${it.icon}</i><span><span></span><small></small></span><kbd></kbd>`;
      b.querySelector("span span").textContent = it.label;
      b.querySelector("small").textContent = (mode === "phone" && it.sub) || "";
      b.querySelector("kbd").textContent = (mode === "mac" && it.kbd) || "";
      b.onclick = () => { hideMenu(); it.fn(); };
      m.append(b);
    }
    m.classList.toggle("sheet", mode === "phone" && !at);
    m.hidden = false; $("scrim").hidden = false;
    $("scrim").classList.toggle("dim", mode === "phone" && !at);
    if (mode === "phone" && !at) { m.style.left = m.style.top = m.style.right = ""; return; }
    let x, y;
    if (at) [x, y] = at;
    else { const r = $("pageBtn").getBoundingClientRect(); x = r.right - m.offsetWidth; y = r.bottom + 6; }
    m.style.left = Math.max(8, Math.min(x, window.innerWidth - m.offsetWidth - 8)) + "px";
    m.style.top = Math.max(8, Math.min(y, window.innerHeight - m.offsetHeight - 8)) + "px";
  }
  function hideMenu() {
    const m = root.querySelector('[data-r="menu"]'); if (m) m.hidden = true;
    const sc = root.querySelector('[data-r="scrim"]'); if (sc && $("dialog").hidden && $("removed").hidden && $("history").hidden) sc.hidden = true;
    if (mode && isDraw(tool) && $("opts").hidden && !closed) showOpts(tool);  // the pill made way for the menu
  }
  function pageMenu() {
    const k = n, mac = mode === "mac", items = [];
    if (canPages()) {
      const last = count(), gone = view && view.removed_count;
      items.push(
        { act: "add-after", icon: "+", label: mac ? "Add page after " + k : "Add page after this one", kbd: "⌘⇧N", fn: () => addPage(k, "after") },
        { act: "add-end", icon: "⤓", label: "Add page at the end", fn: () => addPage(last, "after") },
        "-",
        { act: "remove", icon: "🗑", danger: true, label: mac ? "Remove page " + k + "…" : "Remove this page", kbd: "⌘⌫",
          sub: "Hidden on the tablet, kept here", fn: () => removePage(k) },
        "-",
        { act: "removed", icon: "↺", label: "Removed pages" + (gone ? " (" + gone + ")" : ""), fn: showRemoved });
    }
    if (view && view.hash) items.push({ act: "history", icon: "◷", label: "Version history", fn: showHistory });
    if (mode !== "phone") {
      if (items.length) items.push("-");
      items.push({ act: "zoom", icon: "⤢", label: zoom > 1 ? "Fit the page" : "Zoom in", fn: toggleZoom });
    }
    if (opts.onDownload) {
      if (items.length) items.push("-");
      items.push({ act: "dl-pdf", icon: "⤓", label: "Download PDF", fn: () => opts.onDownload("pdf") },
        { act: "dl-rmdoc", icon: "⤓", label: "Download .rmdoc", fn: () => opts.onDownload("rmdoc") });
    }
    if (items.length) openMenu(items);
  }
  function thumbMenu(k, x, y) {
    if (sel.size > 1 && sel.has(k)) {
      openMenu([
        { act: "remove-sel", icon: "🗑", danger: true, label: "Remove " + sel.size + " pages…", fn: () => removeMany([...sel]) },
        "-",
        { act: "clear-sel", icon: "✕", label: "Clear selection", fn: clearSel },
      ], [x, y]);
      return;
    }
    openMenu([
      { act: "add-after", icon: "+", label: "Add page after", fn: () => addPage(k, "after") },
      { act: "add-before", icon: "+", label: "Add page before", fn: () => addPage(k, "before") },
      "-",
      { act: "remove", icon: "🗑", danger: true, label: "Remove page", fn: () => removePage(k) },
    ], [x, y]);
  }
  $("pageBtn").onclick = () => { if ($("menu").hidden) pageMenu(); else hideMenu(); };
  $("scrim").onclick = () => dismiss();
  // Escape / a tap outside: the top-most overlay goes; false when none was open
  function dismiss() {
    if (!$("dialog").hidden) { $("dlgCancel").click(); return true; }
    if (sel.size && $("menu").hidden) { clearSel(); return true; }
    if (!$("menu").hidden) { hideMenu(); return true; }
    if (panel()) { closePanel(); return true; }
    return false;
  }

  // Removed pages and Version history: one open at a time; the browser's Back closes it too
  const panel = () => ["removed", "history"].map($).find((p) => !p.hidden);
  function openPanel(name) {
    $(name).hidden = false; $("scrim").hidden = false; $("scrim").classList.add("dim");
    if (opts.onPanel) opts.onPanel(true);
  }
  // viaBack: the address is back already
  async function closePanel(viaBack) {
    const p = panel(); if (!p) return;
    p.hidden = true; hideMenu();
    if (opts.onPanel && !viaBack) await opts.onPanel(false);
  }

  // a confirm box of our own (no window.confirm: it blocks the page and can't be styled)
  function ask(title, text) {
    return new Promise((resolve) => {
      $("dlgTitle").textContent = title; $("dlgText").textContent = text;
      $("dialog").hidden = false; $("scrim").hidden = false; $("scrim").classList.add("dim");
      const done = (v) => { $("dialog").hidden = true; hideMenu(); resolve(v); };
      $("dlgCancel").onclick = () => done(false);
      $("dlgOk").onclick = () => done(true);
      $("dlgOk").focus();
    });
  }

  // "Page 140 removed · Undo", for 10 s
  let toastTimer = 0;
  function pageToast(msg, undoFn) {
    const t = $("ptoast");
    $("toast").style.opacity = "0";  // the first-open hint makes way
    $("ptoastMsg").textContent = msg;
    $("ptoastUndo").onclick = () => { t.classList.remove("show"); clearTimeout(toastTimer); undoFn(); };
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 10000);
  }

  async function showRemoved() {
    const list = $("removedList");
    $("removedTitle").textContent = "Removed pages · " + (view ? view.title : "");
    list.textContent = "Loading…";
    openPanel("removed");
    let j;
    try {
      const r = await fetch(docUrl("removed"), { cache: "no-store" });
      j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
    } catch (e) { list.textContent = "Could not list them: " + e.message; return; }
    list.textContent = "";
    if (!j.pages.length) { list.textContent = "No removed pages."; return; }
    for (const p of j.pages) {
      const row = document.createElement("div"); row.className = "ie-rm"; row.dataset.page = p.page_id;
      const when = p.removed_at ? new Date(p.removed_at) : null;
      const day = !when ? "" : when.toDateString() === new Date().toDateString()
        ? "today " + when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
        : when.toLocaleDateString([], { month: "short", day: "numeric" });
      row.innerHTML = '<i class="ie-sheet"></i><span><b></b><small></small></span><button>Restore</button>';
      row.querySelector("b").textContent = "Was page " + p.was_page;
      row.querySelector("small").textContent = (day ? "removed " + day + " · " : "") + (p.strokes ? p.strokes + " stroke" + (p.strokes > 1 ? "s" : "") : "blank");
      row.querySelector("button").onclick = async () => { await closePanel(); await restore(p.page_id); };
      list.append(row);
    }
  }
  $("removedClose").onclick = () => closePanel();

  // --- version history: the page's major versions (rm-pages picks them), a picture of each, Restore --------
  const when = (iso) => {
    const d = new Date(iso), today = new Date(), day = (x) => x.toDateString();
    const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    if (day(d) === day(today)) return "Today, " + time;
    if (day(d) === day(yesterday)) return "Yesterday, " + time;
    return d.toLocaleDateString([], { month: "short", day: "numeric", ...(d.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }) }) + ", " + time;
  };
  let histAsk = 0;  // a panel closed or opened again: older answers are not for it
  async function showHistory() {
    const ask = ++histAsk, k = n, list = $("histList"), img = $("histImg"), msg = $("histMsg"), btn = $("histRestore");
    const gone = () => closed || ask !== histAsk || $("history").hidden || n !== k;
    $("histTitle").textContent = "Version history · page " + k;
    list.textContent = "Loading…"; msg.textContent = ""; img.hidden = true; btn.hidden = true;
    openPanel("history");
    let j;
    try {
      // what is not saved yet goes first: it belongs to the page as it is now
      if (changes() && !(await saver.flush())) throw new Error("this page is not saved yet");
      if (gone()) return;
      const r = await fetch(url(k) + "/versions", { cache: "no-store" });
      j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
    } catch (e) { if (!gone()) list.textContent = "Could not list them: " + e.message; return; }
    if (gone()) return;
    list.textContent = "";
    if (j.versions.length < 2) {
      const p = document.createElement("p"); p.className = "ie-none";
      p.textContent = "No earlier version with a big change. Small changes are not listed.";
      list.append(p);
    }
    const show = (v, row) => {
      for (const o of list.querySelectorAll("button")) o.setAttribute("aria-selected", String(o === row));
      const src = url(k) + "/versions/" + v.version;
      msg.textContent = "Loading…"; img.hidden = true;
      img.onload = () => { if (!gone()) { msg.textContent = ""; img.hidden = false; } };
      img.onerror = () => { if (!gone()) msg.textContent = "No picture of this version."; };
      img.alt = "The page, " + (v.current ? "now" : when(v.at)); img.src = src;
      btn.hidden = v.current || !j.restorable || !(view && view.editable);
      btn.onclick = () => restoreVersion(k, j.hash, v);
    };
    const rows = j.versions.map((v) => {
      const row = document.createElement("button"); row.className = "ie-ver"; row.setAttribute("role", "option"); row.dataset.version = v.version;
      row.innerHTML = "<b></b><small></small>";
      row.querySelector("b").textContent = v.current ? "Now" : when(v.at);
      const diff = [v.added && "+" + v.added, v.erased && "−" + v.erased].filter(Boolean).join(" ");
      row.querySelector("small").textContent = v.lost_after ? "before " + v.lost_after + (v.lost_after > 1 ? " strokes were" : " stroke was") + " erased"
        : diff ? diff + (v.added + v.erased > 1 ? " strokes" : " stroke") : v.size ? "" : "blank";
      row.onclick = () => show(v, row);
      list.append(row);
      return row;
    });
    if (rows.length) { const i = rows.length > 1 ? 1 : 0; show(j.versions[i], rows[i]); }
  }
  $("histClose").onclick = () => closePanel();
  async function restoreVersion(k, hash, v) {
    if (undoing || saver.busy || k !== n) return;
    undoing = true; refreshButtons(); setStatus("Restoring…");
    await closePanel();
    let h = null, why = "";
    try {
      const j = await post(url(k) + "/restore-version", { base_hash: hash, version: v.version });
      h = { kind: "saved", editId: j.edit_id, restored: true };
      changed = true;
      if (k === n) { undoStack.push(h); redoStack = []; await otherInk(); }
    } catch (e) { why = e.message; if (k === n) await load(true); }
    undoing = false; refreshButtons();
    if (closed || k !== n) return;
    if (!h) { setStatus("Not restored: " + why); banner("Not restored: " + why); return; }
    state = "saved"; idleStatus();
    pageToast("Restored the page from " + when(v.at), () => {
      if (undoStack[undoStack.length - 1] === h) undo(); else setStatus("You wrote since then: use the undo button.");
    });
  }
  // a restore undone: the page as it was before it
  async function undoRestore(h) {
    const k = n;
    undoing = true; refreshButtons(); setStatus("Undoing…");
    let said = "Undone.";
    try {
      await post(url(k) + "/undo", { edit_id: h.editId });
      changed = true;
      if (k === n) { undoStack.pop(); await otherInk(); }
    } catch (e) { said = "Undo failed: " + e.message; if (k === n) await load(true); }
    undoing = false; refreshButtons();
    if (!closed && k === n) setStatus(said);
  }
  // the whole page is another one now: its strokes, typed text, image and thumbnail
  async function otherInk() {
    bases.delete(n);
    if (!isPdf) { bgImg = null; pdfIds.delete(n); pdfP = null; pdfAt = null; pdfOld = true; }
    await load(true);
    if (!isPdf && needsImage()) drawBg(n);
    const im = stripImgs[n - 1];
    if (im && im.naturalWidth) im.src = thumb(n, 200) + "?v=" + Date.now();
  }

  listen(window, "resize", () => { layout(); strip(); });
  // leaving the page: send what is not saved yet (keepalive survives the unload)
  listen(window, "pagehide", () => {
    if (!changes() || closed) return;
    keep();
    if (!fresh || !view.editable) return;  // the outbox sends it next time
    fetch(url(), { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(saveBody(view.hash, oneSave({ added, erased, texts }))) }).catch(() => {});
  });
  listen(window, "beforeunload", (ev) => { if (changes() && !keep()) { saver.flush(); ev.preventDefault(); ev.returnValue = ""; } });
  // the connection is back: the page as it is now, then what waits
  listen(window, "online", () => { if (failedLoad || !fresh) load(); else if (changes()) saver.flush(); });
  pickMode();
  layout();
  setTool(tool, true);
  setTimeout(() => { const t = $("toast"); if (t) t.style.opacity = "0"; }, 6000);
  enterPage(n, true);
  return { close, leave, closePanel, flush: () => saver.flush(), go, slots: { tags: $("tagsSlot") } };
}
