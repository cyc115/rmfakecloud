// rm Edit, the viewer's edit mode: draws a reMarkable page from its strokes and writes Mike's
// Pencil / finger / mouse strokes, erasures, typed ink and task marks back to it. No Save button:
// the page saves itself about a second after the pen lifts (inkEdit.Saver); undo after a save puts
// back the page as it was before that save (rm-pages keeps the bytes each save replaced).
// Pages (mockup 2026-12-22): add a blank page after/before one, remove one (the tablet's own
// "deleted" mark, ink kept: a 10 s Undo toast, then the Removed pages panel restores it).
//
// Page coordinates: x -702..702, y 0..1872 (the tablet's screen units). The strokes come from
// GET {api}/edit/docs/{doc}/pages/{n} drawn as rmc draws them; rm-pages turns the edits into ink.
import { Saver, afterSave } from "./inkEdit";

const PW = 1404, PH = 1872, OX = 702, RULE = 52, ERASE_R = 12, BOX = 30;
const READ_ONLY = "Read-only: you can write only in Notebooks / inbox and Notebooks / Work.";
const LOAD_TIMEOUT_MS = 20000;  // a page GET that has not answered by then failed (network), with Retry

const HTML = `
  <header>
    <div class="ie-left">
      <button data-r="done" title="Back to reading (Esc)">Done</button>
      <button data-r="back" aria-label="Previous page">‹</button>
      <div class="ie-title"><b><span data-r="title">Write</span><span data-r="saved" aria-live="polite"><i class="ie-dot"></i><span class="ie-st"></span></span></b><small data-r="sub"></small></div>
      <button data-r="fwd" aria-label="Next page">›</button>
    </div>
    <div class="ie-group" data-r="toolsHome">
      <div data-r="tools" role="toolbar" aria-label="Tools">
        <div class="ie-well">
          <button data-r="toolPen" class="ie-t on" title="Pen 1 (1) · tap again for colour and thickness" aria-pressed="true"><span class="ie-ic">✎</span><i class="ie-sw"></i><span class="ie-caret">▾</span></button>
          <button data-r="pen2" class="ie-t" title="Pen 2 (2) · tap again for colour and thickness" aria-pressed="false"><span class="ie-ic">✎</span><i class="ie-sw"></i><span class="ie-caret">▾</span></button>
          <button data-r="pen3" class="ie-t" title="Pen 3 (3) · tap again for colour and thickness" aria-pressed="false"><span class="ie-ic">✎</span><i class="ie-sw"></i><span class="ie-caret">▾</span></button>
          <button data-r="hl" class="ie-t" title="Highlighter (H) · tap again for thickness" aria-pressed="false"><span class="ie-ic">▬</span><i class="ie-sw"></i><span class="ie-caret">▾</span></button>
          <button data-r="toolErase" class="ie-t" title="Eraser (E · hold E to erase, let go for the pen)" aria-pressed="false"><span class="ie-ic">⌫</span></button>
          <button data-r="toolText" class="ie-t" title="Type to ink (T)" aria-pressed="false"><span class="ie-ic ie-tx">T</span></button>
          <button data-r="check" class="ie-t" title="Task marks: tap a box to X it, swipe across a task to strike it" aria-pressed="false"><span class="ie-ic">☑</span></button>
        </div>
        <button data-r="undo" class="ie-flat" title="Undo (⌘Z · two-finger tap)" aria-label="Undo" disabled>↶</button>
        <button data-r="redo" class="ie-flat" title="Redo (⌘⇧Z · three-finger tap)" aria-label="Redo" disabled>↷</button>
      </div>
    </div>
    <div class="ie-right">
      <button data-r="zoom" class="ie-flat" title="Fit the page to the window" aria-label="Zoom" aria-pressed="false">⤢</button>
      <button data-r="pageBtn" class="ie-flat" aria-haspopup="menu" title="Add or remove pages" aria-label="Page menu" hidden>⋯</button>
      <span class="ie-sep ie-navsep"></span>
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
    <div data-r="wrap"><div data-r="page">
      <canvas data-r="base"></canvas><canvas data-r="live"></canvas>
      <textarea data-r="textBox" rows="1" placeholder="Type, then Enter" aria-label="Text to write"></textarea>
    </div></div>
  </div>
  <div data-r="status"><span data-r="msg">Loading…</span><span data-r="synced"></span></div>
  <div data-r="toast">Pencil draws · one finger scrolls · two fingers zoom</div>
  <div data-r="ptoast" role="status"><span data-r="ptoastMsg"></span><button data-r="ptoastUndo">Undo</button></div>
  <div data-r="selbar" role="status" hidden><span data-r="selMsg"></span><button data-r="selRemove" class="ie-danger-txt">Remove</button><button data-r="selClear">Cancel</button></div>
  <div data-r="opts" role="dialog" aria-label="Pen options" hidden><div class="ie-lab" data-r="optsLab"></div>
    <div class="ie-sws" data-r="optsColours"></div><div class="ie-lab ie-thl">thickness</div><div class="ie-ths" data-r="optsSizes"></div></div>
  <div data-r="scrim" hidden></div>
  <div data-r="menu" role="menu" hidden></div>
  <div data-r="dialog" role="dialog" aria-modal="true" hidden><b data-r="dlgTitle"></b><p data-r="dlgText"></p>
    <div class="ie-row"><button data-r="dlgCancel">Cancel</button><button data-r="dlgOk" class="danger">Remove</button></div></div>
  <div data-r="removed" role="dialog" aria-label="Removed pages" hidden><div class="ie-row"><b data-r="removedTitle">Removed pages</b>
    <button data-r="removedClose">Close</button></div><div data-r="removedList"></div></div>`;

// mountInkEditor(root, {docId, page, api, thumb(k, w), onPage(n), onClose(changed)}) -> {close, flush}
// api: base URL of the edit routes ("/ui/api"); thumb: URL of a page image for the filmstrip.
export function mountInkEditor(root, opts) {
  const { docId, api, thumb, onPage, onClose } = opts;
  let n = Math.max(1, opts.page || 1);
  root.classList.add("ink-ed");
  root.innerHTML = HTML;
  const $ = (r) => root.querySelector(`[data-r="${r}"]`);
  const base = $("base"), live = $("live"), pageEl = $("page"), wrap = $("wrap"), textBox = $("textBox");
  const bctx = base.getContext("2d"), lctx = live.getContext("2d", { desynchronized: true });
  const off = [];  // listeners on window/document, removed on close
  const listen = (t, ev, fn, o) => { t.addEventListener(ev, fn, o); off.push(() => t.removeEventListener(ev, fn, o)); };

  let view = null, mode = "";
  // pens (mockup 2026-12-22, Mike: "looks good"): three pen slots + highlighter, kept per browser.
  // A slot's c (colour name) null = Mike's own pen colour; s = fine | normal | bold.
  const PREFS = "rmEdit.pens.v1";
  const prefs = (() => {
    const d = { slots: [{ c: null, s: "normal" }, { c: "blue", s: "normal" }, { c: "red", s: "normal" }], hl: { s: "normal" }, tool: "pen1" };
    try { const j = JSON.parse(localStorage.getItem(PREFS) || "null"); if (j && Array.isArray(j.slots) && j.slots.length === 3) return { ...d, ...j }; } catch (e) { /* defaults */ }
    return d;
  })();
  const savePrefs = () => { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch (e) { /* private mode */ } };
  const DRAW = { pen1: 0, pen2: 1, pen3: 2, hl: "hl" };
  const isDraw = (t) => Object.prototype.hasOwnProperty.call(DRAW, t);
  let tool = isDraw(prefs.tool) || ["erase", "text", "check"].includes(prefs.tool) ? prefs.tool : "pen1";
  let zoom = 1, scale = 1, dpr = 1;
  let redoStack = [];           // what undo took back: local changes, or {kind: "resave", sent} of an undone save
  let penSeen = false;          // a Pencil was used: one finger scrolls instead of drawing
  let added = [];               // [{p: [x,y,pr,...], seg}] strokes not saved yet, page coords
  let erased = new Set();       // ids of server strokes erased, not saved yet
  let texts = [];               // [{s, x, y}] not saved yet
  let undoStack = [];           // local changes, and {kind: "saved", editId} for each save
  let cur = null, closed = false, changed = false, undoing = false;
  let state = "idle";           // saved status: idle | dirty | saving | saved | error
  let lastError = "";
  let pagesRev = 0;             // bumped by every page add/remove/restore: thumbnails moved
  let pageBusy = false;
  let sel = new Set(), anchor = 0; // thumbnails picked with shift-/⌘-click (Mac filmstrip)

  const url = (k = n) => `${api}/edit/docs/${encodeURIComponent(docId)}/pages/${k}`;
  const setStatus = (s) => { $("msg").textContent = s; };
  const changes = () => added.length + erased.size + texts.length;

  function showSaved() {
    const el = $("saved");
    const c = changes();
    const s = !view || !view.editable ? "" : state === "error" ? "Not saved" : state === "saving" ? "Saving…"
      : c ? "Editing" : state === "saved" ? "Saved ✓" : "";
    el.querySelector(".ie-st").textContent = s;
    el.className = state === "error" ? "err" : state === "saved" && !c ? "ok" : s ? "busy" : "";
    el.title = state === "error" ? "Not saved: " + lastError : s ? s + " · saves by itself a moment after you lift the pen" : "";
  }
  function refreshButtons() {
    $("undo").disabled = undoStack.length === 0 || saver.busy || undoing;
    $("redo").disabled = redoStack.length === 0 || saver.busy || undoing;
    for (const r of ["prev", "back"]) $(r).disabled = !view || n <= 1;
    for (const r of ["next", "fwd"]) $(r).disabled = !view || n >= view.page_count;
    showSaved();
  }
  function idleStatus() {
    if (state === "error") { setStatus("Could not save: " + lastError + " Trying again…"); return; }
    setStatus(view ? view.strokes.length + " strokes" + (view.editable ? " · saves by itself · ⌘Z undoes" : " · read-only") : "");
  }
  function touched() {  // a change: save once the pen rests
    state = "dirty"; saver.poke(); refreshButtons(); idleStatus();
  }

  // --- layout -------------------------------------------------------------------------------
  function pickMode() {
    const w = root.clientWidth || window.innerWidth, coarse = window.matchMedia("(pointer: coarse)").matches;
    const m = w < 600 ? "phone" : coarse ? "ipad" : "mac";
    if (m !== mode) {
      hideMenu();
      root.classList.remove("mac", "ipad", "phone");
      root.classList.add(m);
      mode = m;
      // the tools live in the header on mac/ipad, in the bottom dock (grid row 4) on the phone
      if (m === "phone") root.appendChild($("tools")); else $("toolsHome").appendChild($("tools"));
    }
  }
  function layout() {
    pickMode();
    const pad = mode === "ipad" ? 0 : mode === "phone" ? 20 : 36;
    const avail = Math.max(200, wrap.clientWidth - pad);
    // mac: the page at reading size (≤ 760 px), zoomed = as wide as the window allows; iPad/phone:
    // the width of the screen, zoomed by pinch or ⤢ (the wrap scrolls; nothing else grows)
    const w = Math.round(mode === "mac" ? (zoom > 1 ? avail : Math.min(avail, 760)) : avail * zoom);
    scale = w / PW;
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    pageEl.style.width = w + "px";
    pageEl.style.height = Math.round(PH * scale) + "px";
    for (const c of [base, live]) { c.width = Math.round(w * dpr); c.height = Math.round(PH * scale * dpr); }
    redraw();
  }
  function toPage(ev) {
    const r = live.getBoundingClientRect();
    return [(ev.clientX - r.left) / scale - OX, (ev.clientY - r.top) / scale];
  }
  function setT(ctx) { ctx.setTransform(scale * dpr, 0, 0, scale * dpr, OX * scale * dpr, 0); }

  // --- drawing ------------------------------------------------------------------------------
  function drawSeg(ctx, s) {
    const p = s.p; if (p.length < 2) return;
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
    const pen = (view && view.pen) || { c: "rgb(0,0,0)", w: 3.6, o: 1 };
    const sty = (view && view.styles) || {};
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
  const baselineFor = (y) => Math.ceil((y - RULE / 2) / RULE - 1e-6) * RULE;  // rm-pages edit.rebuild's rule
  function redraw() {
    for (const c of [bctx, lctx]) { c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, base.width, base.height); setT(c); c.lineCap = "round"; c.lineJoin = "round"; }
    if (view && view.pdf_page === null) {  // the notebooks' "Lines small" rules, faint
      bctx.globalAlpha = 1; bctx.strokeStyle = "#e4e4e4"; bctx.lineWidth = 1 / scale;
      for (let y = RULE; y < PH; y += RULE) { bctx.beginPath(); bctx.moveTo(-OX, y); bctx.lineTo(OX, y); bctx.stroke(); }
    }
    if (!view) return;
    for (const s of view.strokes) {
      if (!erased.has(s.id)) { for (const g of s.seg) drawSeg(bctx, g); continue; }
      // erased, not saved yet: faint, in a dashed red outline
      for (const g of s.seg) drawSeg(bctx, { ...g, o: 0.18 });
      const [bx, by, bw, bh] = s.box;
      bctx.globalAlpha = 1; bctx.strokeStyle = "#ef4444"; bctx.lineWidth = 1.5 / scale; bctx.setLineDash([5 / scale, 4 / scale]);
      bctx.strokeRect(bx - 4, by - 4, bw + 8, bh + 8); bctx.setLineDash([]);
    }
    for (const a of added) drawSeg(bctx, a.seg);
    bctx.globalAlpha = 1; bctx.fillStyle = "#1d4ed8"; bctx.font = "40px 'Bradley Hand', 'Segoe Print', 'Comic Sans MS', cursive";
    for (const t of texts) t.s.split("\n").forEach((row, i) => bctx.fillText(row, t.x, baselineFor(t.y) + i * 2 * RULE));
    bctx.globalAlpha = 1;
  }

  // --- input: Pencil / finger / mouse -------------------------------------------------------
  const touches = new Map();  // pointerId -> [clientX, clientY] of fingers in a gesture
  let gesture = null;         // two-finger pinch/pan, or a one-finger pan once a Pencil was seen
  // a quick tap with two fingers undoes, with three redoes (GoodNotes / Procreate habit)
  let tap = null;  // {t0, max, moved, from: pointerId -> [x, y]}
  live.addEventListener("pointerdown", (ev) => {
    if (!view) return;
    if (opened) hideOpts();
    if (ev.pointerType === "touch" && (penSeen || touches.size > 0 || (cur && cur.touch))) {
      if (!tap || (touches.size === 0 && !(cur && cur.touch))) tap = { t0: cur && cur.touch ? cur.t0 : Date.now(), max: 0, moved: false, from: new Map() };
      if (cur && cur.touch) { touches.set(cur.id, cur.at); tap.from.set(cur.id, cur.at0); cur = null; redraw(); }  // 2nd finger: a gesture, not a stroke
      touches.set(ev.pointerId, [ev.clientX, ev.clientY]);
      tap.from.set(ev.pointerId, [ev.clientX, ev.clientY]);
      tap.max = Math.max(tap.max, touches.size);
      startGesture();
      return;
    }
    if (ev.pointerType === "pen") penSeen = true;
    else if (ev.pointerType === "mouse" && ev.button !== 0) return;
    ev.preventDefault();
    if (failedLoad || !view) { setStatus("Page " + n + " is not loaded: Retry first."); return; }
    if (!view.editable) { setStatus(READ_ONLY); return; }
    if (undoing) return;
    try { live.setPointerCapture(ev.pointerId); } catch (e) { /* a pointer the browser no longer tracks */ }
    saver.cancel();  // no save while the pen is down
    const [x, y] = toPage(ev);
    if (tool === "text") { openText(x, y); return; }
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
    cur.at = [ev.clientX, ev.clientY];
    const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [];
    for (const e of (evs.length ? evs : [ev])) addPoint(e);
  });
  function addPoint(e) {
    const [x, y] = toPage(e);
    if (tool === "erase") { eraseAt(x, y); return; }
    const pr = e.pointerType === "pen" ? (e.pressure || 0.5) : 0.6;
    const p = cur.p, k = p.length;
    if (k >= 3 && Math.hypot(x - p[k - 3], y - p[k - 2]) < 0.8) return;
    p.push(Math.round(x * 100) / 100, Math.round(y * 100) / 100, Math.round(pr * 1000) / 1000);
    if (!isDraw(tool)) return;
    // incremental: only the newest segment goes on the live canvas
    const pen = penSeg([], cur.st); lctx.globalAlpha = pen.o; lctx.strokeStyle = pen.c; lctx.lineWidth = pen.w;
    lctx.beginPath(); lctx.moveTo(k >= 3 ? p[k - 3] : x, k >= 3 ? p[k - 2] : y); lctx.lineTo(x + (k ? 0 : 0.01), y); lctx.stroke();
  }
  function endPointer(ev) {
    if (touches.has(ev.pointerId)) {
      touches.delete(ev.pointerId);
      if (touches.size === 0) {
        gesture = null;
        if (tap && !tap.moved && Date.now() - tap.t0 < 400) { if (tap.max === 2) undo(); else if (tap.max === 3) redo(); }
        tap = null;
      } else startGesture();
      return;
    }
    if (!cur || ev.pointerId !== cur.id) return;
    let did = false;
    if (isDraw(tool) && cur.p.length) { pushAdd([{ p: cur.p, st: cur.st, seg: penSeg(xy(cur.p), cur.st) }]); did = true; }
    else if (tool === "erase" && cur.erasedNow.length) { undoStack.push({ kind: "erase", items: cur.erasedNow }); redoStack = []; did = true; }
    else if (tool === "check") did = taskMark(cur);
    cur = null;
    redraw();
    if (did) touched(); else if (changes()) saver.poke();
  }
  live.addEventListener("pointerup", endPointer);
  live.addEventListener("pointercancel", endPointer);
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
        Object.assign(gesture, { sx: wrap.scrollLeft, sy: wrap.scrollTop, cx, cy });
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
    const r = ERASE_R / zoom * (mode === "phone" ? 1.5 : 1);
    let hit = false;
    for (const s of view.strokes) {
      if (erased.has(s.id)) continue;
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
  let textAt = null;
  function openText(x, y) {
    textAt = [x, y];
    textBox.style.left = Math.max(0, (x + OX) * scale - 10) + "px";
    textBox.style.top = Math.max(0, (baselineFor(y) - RULE) * scale) + "px";
    textBox.style.display = "block"; textBox.value = ""; textBox.focus();
  }
  function commitText() {
    const s = textBox.value.replace(/\s+$/, "");
    textBox.style.display = "none";
    const at = textAt;
    textAt = null;
    if (s.trim() && at) { const t = { s, x: at[0], y: at[1] }; texts.push(t); undoStack.push({ kind: "text", t }); redoStack = []; redraw(); touched(); }
    else { redraw(); if (changes()) saver.poke(); }
  }
  textBox.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); commitText(); }
    if (ev.key === "Escape") { ev.stopPropagation(); textBox.value = ""; commitText(); }
  });
  textBox.addEventListener("blur", () => { if (textBox.style.display === "block") commitText(); });

  // --- undo, tools, nav ---------------------------------------------------------------------
  async function undo() {
    if (saver.busy || undoing) return;
    const h = undoStack[undoStack.length - 1]; if (!h) return;
    if (h.kind !== "saved") {
      undoStack.pop();
      redoStack.push(h);
      if (h.kind === "add") for (const a of h.list) { const i = added.indexOf(a); if (i >= 0) added.splice(i, 1); }
      if (h.kind === "text") texts.splice(texts.indexOf(h.t), 1);
      if (h.kind === "erase") for (const it of h.items) { if (it.id) erased.delete(it.id); else added.push(it.a); }
      redraw();
      if (changes()) touched(); else { saver.cancel(); state = undoStack.length ? "saved" : "idle"; refreshButtons(); idleStatus(); }
      return;
    }
    // a saved edit: ask rm-pages to put back the page as it was before it
    undoing = true; refreshButtons(); setStatus("Undoing…");
    try {
      const r = await fetch(url() + "/undo", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ edit_id: h.editId }) });
      const j = await r.json().catch(() => ({}));
      undoStack.pop();
      if (r.ok) { changed = true; if (h.sent) redoStack.push({ kind: "resave", sent: h.sent }); await load(); state = "saved"; setStatus("Undone."); }
      else if (r.status === 409) { await load(); setStatus("Can't undo that: the page changed on the tablet since."); }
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
  const TOOLS = [["toolPen", "pen1"], ["pen2", "pen2"], ["pen3", "pen3"], ["hl", "hl"], ["toolErase", "erase"], ["toolText", "text"], ["check", "check"]];
  let opened = null;  // the tool whose options are showing
  function setTool(t, keep) {
    tool = t;
    for (const [r, name] of TOOLS) { $(r).classList.toggle("on", name === t); $(r).setAttribute("aria-pressed", String(name === t)); }
    if (!keep) { prefs.tool = t; savePrefs(); }
    if (opened && opened !== t) hideOpts();
  }
  // each pen button shows its colour and width
  function swatches() {
    for (const [r, name] of TOOLS) {
      if (!isDraw(name)) continue;
      const st = name === "hl" ? { t: "highlighter", s: prefs.hl.s } : { c: prefs.slots[DRAW[name]].c, s: prefs.slots[DRAW[name]].s };
      const lk = looks(st), sw = $(r).querySelector(".ie-sw");
      sw.style.background = lk.c;
      sw.style.height = (name === "hl" ? 4 : { fine: 2, normal: 3, bold: 5 }[st.s] || 3) + "px";
    }
  }
  // tap the tool you are using again: its colours (pens) and thicknesses
  function hideOpts() { $("opts").hidden = true; opened = null; }
  function showOpts(t) {
    const box = $("opts"), hl = t === "hl", sl = hl ? prefs.hl : prefs.slots[DRAW[t]];
    opened = t;
    $("optsLab").textContent = hl ? "Highlighter" : "Pen " + (DRAW[t] + 1) + " · colour";
    const cs = $("optsColours"); cs.textContent = ""; cs.hidden = hl;
    if (!hl) {
      // pen 1's black is your own tablet pen (same tool and width as the tablet strokes)
      for (const c of [DRAW[t] === 0 ? null : "black", "gray", "blue", "red", "green"]) {
        const b = document.createElement("button"); b.className = "ie-s" + (sl.c === c ? " on" : ""); b.dataset.colour = c || "mine";
        b.title = c ? c : "your tablet pen"; b.setAttribute("aria-label", b.title);
        const i = document.createElement("i"); i.style.background = looks(c ? { c } : {}).c; b.append(i);
        b.onclick = () => { sl.c = c; savePrefs(); swatches(); showOpts(t); };
        cs.append(b);
      }
    }
    const zs = $("optsSizes"); zs.textContent = "";
    for (const z of ["fine", "normal", "bold"]) {
      const b = document.createElement("button"); b.className = "ie-th" + (sl.s === z ? " on" : ""); b.dataset.size = z;
      b.title = z === "normal" ? (hl ? "normal" : "your pen's width") : z; b.setAttribute("aria-label", b.title);
      const i = document.createElement("i"); i.style.height = { fine: 2, normal: 4, bold: 7 }[z] + "px"; b.append(i);
      b.onclick = () => { sl.s = z; savePrefs(); swatches(); showOpts(t); };
      zs.append(b);
    }
    box.hidden = false;
    if (mode === "phone") { box.style.left = box.style.top = ""; return; }
    const r = $(TOOLS.find(([, nm]) => nm === t)[0]).getBoundingClientRect();
    if (root.classList.contains("dock-l")) { box.style.left = (r.right + 8) + "px"; box.style.top = Math.max(8, r.top) + "px"; }
    else if (root.classList.contains("dock-r")) { box.style.left = (r.left - box.offsetWidth - 8) + "px"; box.style.top = Math.max(8, r.top) + "px"; }
    else { box.style.left = Math.max(8, Math.min(r.left, window.innerWidth - box.offsetWidth - 8)) + "px"; box.style.top = (r.bottom + 6) + "px"; }
  }
  for (const [r, name] of TOOLS) {
    $(r).onclick = () => {
      if (isDraw(name) && tool === name) { if (opened === name) hideOpts(); else showOpts(name); return; }
      setTool(name);
    };
  }
  $("undo").onclick = undo;
  $("redo").onclick = redo;
  $("done").onclick = () => close();
  $("zoom").onclick = () => {
    zoom = zoom === 1 ? 2 : 1;
    $("zoom").classList.toggle("on", zoom > 1); $("zoom").setAttribute("aria-pressed", String(zoom > 1));
    layout();
  };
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
    const mod = ev.metaKey || ev.ctrlKey;
    if (mod && (ev.key === "z" || ev.key === "Z") && ev.shiftKey) { ev.preventDefault(); redo(); }
    else if (mod && ev.key === "z") { ev.preventDefault(); undo(); }
    else if (mod && ev.key === "s") { ev.preventDefault(); saver.flush(); }
    else if (mod && ev.shiftKey && (ev.key === "N" || ev.key === "n")) { ev.preventDefault(); if (canPages()) addPage(n, "after"); }
    else if (mod && ev.key === "Backspace") { ev.preventDefault(); if (canPages()) { if (sel.size > 1) removeMany([...sel]); else removePage(n); } }
    else if (mod) return;
    else if (ev.key === "Escape") { if (opened) hideOpts(); else if (!dismiss()) close(); }
    else if (ev.key === "p" || ev.key === "1") setTool("pen1");
    else if (ev.key === "2") setTool("pen2");
    else if (ev.key === "3") setTool("pen3");
    else if (ev.key === "h") setTool("hl");
    else if (ev.key === "e") { if (!ev.repeat) { holdE = { at: Date.now(), prev: tool === "erase" ? prefs.tool : tool }; setTool("erase", true); } }
    else if (ev.key === "t") setTool("text");
    else if (ev.key === "ArrowLeft" && !$("prev").disabled) go(n - 1);
    else if (ev.key === "ArrowRight" && !$("next").disabled) go(n + 1);
  });
  function banner(s, retry) {
    const b = $("banner"); b.textContent = s; b.classList.toggle("show", !!s);
    if (retry) { const r = document.createElement("button"); r.dataset.r = "retry"; r.textContent = "Retry"; r.onclick = retry; b.append(" ", r); }
  }
  // a GET that gives up: over the slow link home a dropped connection otherwise left "Loading page 43…" forever (2026-12-27)
  // the page did not load: the old page stays dimmed under the message and takes no ink
  let failedLoad = false;
  function loadFailed(why, keep) {
    failedLoad = true; $("wrap").classList.add("ie-stale");
    if (view) {
      $("pageNo").textContent = n + "/" + view.page_count;
      $("sub").textContent = (mode === "phone" ? (view.path.split(" / ").pop() || "") : view.path) + " · page " + n + " of " + view.page_count;
      strip();
    }
    setStatus("Page " + n + " did not load.");
    banner("Page " + n + " did not load: " + why + ".", () => { banner(""); load(keep); });
    refreshButtons();
  }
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
  async function go(m) {
    if (changes() && !(await saver.flush())) { banner("This page is not saved yet. Trying again; turn the page once it says Saved."); return; }
    n = m; undoStack = []; redoStack = []; state = "idle";
    if (onPage) onPage(n);
    load();
  }
  // Filmstrip images: each one is rendered on demand by rm-pages (~1-2 s), so asking for all of a
  // 50-page notebook at once left the strip blank for ~10 s. Load only thumbnails in or near view,
  // at most 4 at a time.
  const thumbs = (() => {
    let queue = [], inflight = 0, io = null;
    const pump = () => {
      while (inflight < 4 && queue.length) {
        const img = queue.shift();
        if (!img.isConnected || img.src) continue;
        inflight++;
        const done = () => { inflight--; pump(); };
        img.addEventListener("load", done, { once: true });
        img.addEventListener("error", done, { once: true });
        img.src = img.dataset.src;
      }
    };
    return {
      reset() { if (io) io.disconnect(); queue = []; io = null; },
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
  function strip() {
    if (mode !== "mac" || !view || !thumb) return;
    const s = $("strip");
    if (+s.dataset.count !== view.page_count) {
      s.dataset.count = view.page_count; s.textContent = "";
      thumbs.reset();
      clearSel();
      const pages = canPages();
      const slot = (k, where) => {  // a blue + between two thumbnails: a blank page there
        const b = document.createElement("button"); b.className = "ie-slot"; b.dataset.slot = k + where;
        b.title = "Add a blank page here"; b.setAttribute("aria-label", "Add a page " + where + " page " + k);
        b.onclick = () => addPage(k, where); s.append(b);
      };
      for (let k = 1; k <= view.page_count; k++) {
        if (pages && k > 1) slot(k, "before");
        const a = document.createElement("a"); a.href = "#"; a.dataset.n = k;
        a.onclick = (e) => {
          e.preventDefault();
          if (pages && (e.shiftKey || e.metaKey || e.ctrlKey)) { pick(k, e.shiftKey); return; }
          clearSel(); go(k);
        };
        if (pages) a.oncontextmenu = (e) => { e.preventDefault(); thumbMenu(k, e.clientX, e.clientY); };
        const img = document.createElement("img"); img.alt = "";
        img.dataset.src = thumb(k, 200) + (pagesRev ? "?v=" + pagesRev : "");
        thumbs.watch(img);
        const sp = document.createElement("span"); sp.textContent = k;
        a.append(img, sp); s.append(a);
      }
      if (pages) {
        const b = document.createElement("button"); b.className = "ie-new"; b.dataset.r = "newTile";
        b.title = "Add a page at the end"; b.innerHTML = "<b>+</b><span>new</span>";
        b.onclick = () => addPage(view.page_count, "after"); s.append(b);
      }
    }
    for (const a of s.querySelectorAll("a")) a.classList.toggle("cur", +a.dataset.n === n);
    const c = s.querySelector(".cur"); if (c) c.scrollIntoView({ block: "nearest" });
  }

  // --- server -------------------------------------------------------------------------------
  // keep: the changes not saved yet stay (erasures of strokes that are gone are dropped)
  async function load(keep) {
    setStatus("Loading page " + n + "…");
    const want = n;
    let r, j;
    try { ({ r, j } = await getJSON(url())); }
    catch (e) {
      if (!closed && want === n) loadFailed(netError(e), keep);
      return false;
    }
    if (closed || want !== n) return false;
    if (!r.ok) { loadFailed(j.error || ("HTTP " + r.status), keep); return false; }
    failedLoad = false; $("wrap").classList.remove("ie-stale");
    view = j;
    if (!keep) { added = []; erased = new Set(); texts = []; }
    else { const ids = new Set(view.strokes.map((s) => s.id)); erased = new Set([...erased].filter((id) => ids.has(id))); }
    $("title").textContent = view.title;
    $("sub").textContent = (mode === "phone" ? (view.path.split(" / ").pop() || "") : view.path) + " · page " + n + " of " + view.page_count;
    $("pageNo").textContent = n + "/" + view.page_count;
    $("pageBtn").hidden = !canPages();
    swatches();
    const age = view.tablet_changed_at ? (Date.now() - Date.parse(view.tablet_changed_at)) / 60000 : null;
    $("synced").textContent = age === null ? "" : "last written on the tablet " + ago(age);
    banner(!view.editable ? READ_ONLY
      : age !== null && age < 10 ? "Written on the tablet " + Math.max(1, Math.round(age)) + " min ago. Let it sync first." : "");
    layout(); strip(); refreshButtons(); idleStatus();
    return true;
  }
  function ago(min) {
    if (min < 60) return Math.max(1, Math.round(min)) + " min ago";
    if (min < 48 * 60) return Math.round(min / 60) + " h ago";
    return Math.round(min / 1440) + " days ago";
  }
  // one autosave: everything not saved yet, in one POST; true when the page is saved
  async function saveNow(retried) {
    if (!changes() || !view) return true;
    if (cur) { saver.poke(); return true; }  // the pen is down: after it lifts
    const sent = { added: [...added], erased: [...erased], texts: [...texts], depth: undoStack.length };
    state = "saving"; refreshButtons();
    const body = { base_hash: view.hash, add: sent.added.map((a) => ({ p: a.p, ...(a.st || {}) })), erase: sent.erased, texts: sent.texts };
    let r, j;
    try {
      r = await fetch(url(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      j = await r.json().catch(() => ({}));
    } catch (e) {
      state = "error"; lastError = e.message; refreshButtons(); idleStatus();
      return false;
    }
    if (r.ok) {
      changed = true;
      undoStack = afterSave(undoStack, sent.depth, j.edit_id);
      const top = undoStack.find((h) => h.kind === "saved" && h.editId === j.edit_id);
      if (top) top.sent = sent;  // what redo sends again after this save is undone
      // what came while the save was in flight stays pending
      added = added.filter((a) => !sent.added.includes(a));
      for (const id of sent.erased) erased.delete(id);
      texts = texts.filter((t) => !sent.texts.includes(t));
      await load(true);
      state = changes() ? "dirty" : "saved"; refreshButtons(); idleStatus();
      return true;
    }
    if (r.status === 409 && !retried) {  // the tablet wrote the page meanwhile: reload it under the changes, once
      await load(true);
      return saveNow(true);
    }
    state = "error"; lastError = j.error || "HTTP " + r.status;
    if (r.status === 403 || r.status === 409) {  // a retry won't help: say so and keep the changes on screen
      banner(r.status === 403 ? READ_ONLY : "The page keeps changing on the tablet; your last strokes are not saved.");
    }
    refreshButtons(); idleStatus();
    return false;
  }
  const saver = new Saver({ save: () => saveNow(false), onIdle: () => { if (!closed) refreshButtons(); } });

  async function close() {
    if (closed) return;
    if (textBox.style.display === "block") commitText();
    if (changes() && !(await saver.flush()) &&
        !window.confirm("Your last strokes are not saved (" + lastError + "). Close anyway?")) return;
    closed = true;
    saver.cancel();
    clearTimeout(toastTimer);
    thumbs.reset();
    for (const f of off) f();
    root.classList.remove("ink-ed", "mac", "ipad", "phone");
    root.innerHTML = "";
    if (onClose) onClose(changed);
  }

  // --- pages: add, remove, restore ------------------------------------------------------------
  // only in notebooks rm-pages says may change (inbox, Work, "AI ..."), read from the page view
  function canPages() { return !!(view && view.editable && view.pages_editable); }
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
  // run one page operation: save the page first, one at a time, then show page `to` of the new list
  async function pageOp(what, fn) {
    if (pageBusy || closed) return;
    hideMenu();
    if (changes() && !(await saver.flush())) { banner("This page is not saved yet. Try again once it says Saved."); return; }
    pageBusy = true; setStatus(what + "…");
    try {
      const to = await fn();
      changed = true; pagesRev++;
      n = to; undoStack = []; redoStack = []; state = "idle";
      $("strip").dataset.count = "";  // rebuild the filmstrip: pages moved
      if (onPage) onPage(n);
      await load();
      return true;
    } catch (e) {
      setStatus(what + " failed: " + e.message);
      if (/changed|reload/i.test(e.message)) { $("strip").dataset.count = ""; await load(); }
      return false;
    } finally { pageBusy = false; }
  }
  function addPage(k, where) {
    let made = null;
    return pageOp("Adding a page", async () => {
      const info = await pageInfo(k);
      made = await post(url(k) + "/insert", { page_id: info.page_id, where });
      return made.n;
    }).then((ok) => {
      if (ok && made) pageToast("New page " + made.n, () => pageOp("Undoing", async () => {
        const j = await post(url(made.n) + "/remove", { page_id: made.page_id });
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
          gone.push(j.removed); to = j.n;
        } catch (e) {
          if (gone.length) { pagesRev++; throw new Error("removed " + gone.length + " of " + ks.length + ", then: " + e.message); }
          throw e;
        }
      }
      return Math.min(ks[ks.length - 1], to);
    });
    clearSel();
    if (ok && gone.length) pageToast(gone.length + " pages removed", () => pageOp("Restoring " + gone.length + " pages", async () => {
      let to = n;
      for (const id of gone.slice().reverse()) to = (await post(docUrl("restore"), { page_id: id })).n;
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

  function restore(pageId) {
    return pageOp("Restoring", async () => (await post(docUrl("restore"), { page_id: pageId })).n);
  }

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
  function hideMenu() { const m = root.querySelector('[data-r="menu"]'); if (m) m.hidden = true; const sc = root.querySelector('[data-r="scrim"]'); if (sc && $("dialog").hidden && $("removed").hidden) sc.hidden = true; }
  function pageMenu() {
    const last = view.page_count, k = n, mac = mode === "mac";
    openMenu([
      { act: "add-after", icon: "+", label: mac ? "Add page after " + k : "Add page after this one", kbd: "⌘⇧N", fn: () => addPage(k, "after") },
      { act: "add-end", icon: "⤓", label: "Add page at the end", fn: () => addPage(last, "after") },
      "-",
      { act: "remove", icon: "🗑", danger: true, label: mac ? "Remove page " + k + "…" : "Remove this page", kbd: "⌘⌫",
        sub: "Hidden on the tablet, kept here", fn: () => removePage(k) },
      "-",
      { act: "removed", icon: "↺", label: "Removed pages" + (view.removed_count ? " (" + view.removed_count + ")" : ""), fn: showRemoved },
    ]);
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
    if (!$("removed").hidden) { $("removed").hidden = true; hideMenu(); return true; }
    return false;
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
    const box = $("removed"), list = $("removedList");
    $("removedTitle").textContent = "Removed pages · " + (view ? view.title : "");
    list.textContent = "Loading…";
    box.hidden = false; $("scrim").hidden = false; $("scrim").classList.add("dim");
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
      row.querySelector("button").onclick = async () => { box.hidden = true; hideMenu(); await restore(p.page_id); };
      list.append(row);
    }
  }
  $("removedClose").onclick = () => { $("removed").hidden = true; hideMenu(); };

  listen(window, "resize", () => { layout(); strip(); });
  // leaving the page: send what is not saved yet (keepalive survives the unload)
  listen(window, "pagehide", () => {
    if (!changes() || !view || closed) return;
    fetch(url(), { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ base_hash: view.hash, add: added.map((a) => ({ p: a.p, ...(a.st || {}) })), erase: [...erased], texts }) });
  });
  listen(window, "beforeunload", (ev) => { if (changes() || saver.busy) { saver.flush(); ev.preventDefault(); ev.returnValue = ""; } });
  // iPad: drag the tool pill to the left or right edge (a vertical strip away from the writing hand),
  // or back to the top; remembered
  (() => {
    const bar = $("tools");
    const dock = (d) => { root.classList.toggle("dock-l", d === "l"); root.classList.toggle("dock-r", d === "r"); };
    dock(prefs.dock);
    let drag = null;
    bar.addEventListener("pointerdown", (ev) => {
      if (mode !== "ipad" || ev.target.closest("button")) return;
      drag = { x: ev.clientX, y: ev.clientY, id: ev.pointerId }; bar.setPointerCapture(ev.pointerId); ev.preventDefault();
    });
    bar.addEventListener("pointermove", (ev) => {
      if (!drag || ev.pointerId !== drag.id) return;
      bar.style.translate = (ev.clientX - drag.x) + "px " + (ev.clientY - drag.y) + "px";
    });
    const end = (ev) => {
      if (!drag || ev.pointerId !== drag.id) return;
      bar.style.translate = "";
      const d = ev.clientX < 140 ? "l" : ev.clientX > window.innerWidth - 140 ? "r" : ev.clientY < 160 ? "" : prefs.dock || "";
      drag = null;
      prefs.dock = d; savePrefs(); dock(d); hideOpts();
    };
    bar.addEventListener("pointerup", end);
    bar.addEventListener("pointercancel", end);
  })();
  setTool(tool, true);
  setTimeout(() => { const t = $("toast"); if (t) t.style.opacity = "0"; }, 6000);
  pickMode();
  load();
  return { close, flush: () => saver.flush() };
}
