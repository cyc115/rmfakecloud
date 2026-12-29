// End-to-end check of the one-screen notebook viewer (reader + rm Edit) in a real browser, on Mac
// windows (dark 1280, light 960, dark 673), an iPad and a phone, clicking the real controls:
// - a writable notebook opens in read with the tool row (no Read/Write switch); its page shows before its
//   strokes land; picking a pen neither reloads nor moves anything; strokes written before the ink lands
//   wait (also over a reload of the tab) and save on top of the ink that landed; the eraser and ☑ wait;
//   a failed ink load ends in Retry and loses nothing; a 409 reloads the page and sends once more.
// - tools, options pill, floating undo/redo, sidebar, Tags, ⋯ menu (zoom, downloads, pages), ‹.
// - iPad: the Pencil writes also in read, fingers scroll, pinch, swipe, tap. Phone: the clean reader
//   and its editor. PDFs and other notebooks: the plain viewer.
// - the home-screen app: manifest, icons, viewport.
//
// Mocked (default): serves ui/dist and answers /ui/api/* in the browser, so nothing is written
// anywhere.  npx pnpm@9 -C ui build && node test/e2e/inkedit.mjs     (ONLY=mac,ipad for some cases, PDF=1 only the PDFs)
// Live (read-only, no writes): RMFC_URL=https://remarkable.svc.mikechen.info RMFC_JWT_SECRET=...
// DOC=<writable doc id> PAGE=1 LIVE=1 node test/e2e/inkedit.mjs  -- opens the notebook, checks the page
// image, then the ink in its place, and no errors; every POST is blocked.
import { chromium, devices } from "playwright";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, "../../ui/dist");
const out = process.env.OUT || "/tmp/inkedit";
const live = process.env.LIVE === "1";
fs.mkdirSync(out, { recursive: true });
let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? "ok  " : "FAIL"} ${what}`); if (!cond) failed++; };

// --- the app, mocked or live ---------------------------------------------------------------
let base, server;
if (live) {
  base = process.env.RMFC_URL.replace(/\/$/, "");
} else {
  server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    let f = path.join(dist, p);
    if (!f.startsWith(dist) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(dist, "index.html");
    const type = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml", ".mjs": "text/javascript",
      ".webmanifest": "application/manifest+json", ".png": "image/png", ".ico": "image/x-icon" }[path.extname(f)];
    res.writeHead(200, type ? { "Content-Type": type } : {});
    fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
}

// the mock notebook's PDF: the page's two strokes where the live ink has them, and at the bottom a gray
// box that only the PDF has, so a test can tell the page image from the live ink
const LONG = 2125, MARK = [600, 1780];  // its centre, page units
// long: page 1 reaches down to y 2125, as rm-pages renders a page with ink below the tablet's edge
function pdf(pages, long) {
  const objs = pages.map((id, i) => {
    const H = long && i === 0 ? LONG : 1872;
    const ink = id.startsWith("new") ? "" : [300, 404, ...(H > 1872 ? [2100] : [])].map((y) => `202 ${H - y} m 502 ${H - y} l S `).join("");
    const c = `q 3.6 w 0 G ${ink}0.6 g ${MARK[0] + 702 - 20} ${H - MARK[1] - 20} 40 40 re f Q`;
    return [`/MediaBox [0 0 1404 ${H}]`, c];
  });
  return pdfFile(objs);
}
// a PDF file of [page attributes, content] pairs
function pdfFile(list) {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${list.map((_, i) => `${3 + 2 * i} 0 R`).join(" ")}] /Count ${list.length} >>`];
  list.forEach(([attrs, c], i) => objs.push(`<< /Type /Page /Parent 2 0 R ${attrs} /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents ${4 + 2 * i} 0 R >>`, `<< /Length ${c.length} >>\nstream\n${c}\nendstream`));
  let s = "%PDF-1.4\n";
  const offs = objs.map((o, i) => { const at = s.length; s += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  s += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(s, "latin1");
}
// The PDF Mike may write on: one page of each shape, all sizes in PDF points. `marks` are printed squares,
// [x, y in the file's own coordinates, colour, where a reader sees it: x from the left, y from the top];
// the last two are written out by hand, not computed the way the viewer does it.
const U = 227 / 72;  // the tablet's units per PDF point
const RED = "1 0 0", BLUE = "0 0 1";
const NOTES = { x0: 410, x1: 560, y: 160, pitch: 20 };  // points from the page's top left
// three printed lines (12 pt Helvetica, 300, 316 and 332 pt from the top) and what rm-pages' /text answers for them
const PRINT = [[72, 492, "Gold may recover soon"], [72, 476, "said the bank on Friday"], [72, 460, "and more"]];
const PRINT_LINES = [{"y": 911.0, "h": 41.81, "w": [[-735.92, -660.0, "Gold ", 0], [-644.87, -576.26, "may ", 5], [-562.42, -439.25, "recover ", 9], [-427.49, -349.14, "soon", 17]]}, {"y": 962.31, "h": 40.77, "w": [[-736.55, -670.53, "said ", 23], [-657.32, -606.78, "the ", 28], [-592.53, -512.67, "bank ", 32], [-500.88, -462.58, "on ", 37], [-446.37, -344.91, "Friday", 40]]}, {"y": 1012.75, "h": 40.77, "w": [[-736.39, -676.81, "and ", 48], [-661.67, -579.45, "more", 52]]}];
const SHAPES = [
  { name: "portrait", attrs: "/MediaBox [0 0 612 792]", w: 612, h: 792, marks: [[100, 692, RED, 100, 100], [500, 92, BLUE, 500, 700]] },
  { name: "portrait 2", attrs: "/MediaBox [0 0 612 792]", w: 612, h: 792, marks: [[100, 692, RED, 100, 100], [500, 92, BLUE, 500, 700]] },
  { name: "landscape", attrs: "/MediaBox [0 0 792 612]", w: 792, h: 612, marks: [[100, 512, RED, 100, 100], [700, 62, BLUE, 700, 550]] },
  // turned a quarter clockwise: the file's bottom left corner is the top left one on screen
  { name: "rotated", attrs: "/MediaBox [0 0 612 792] /Rotate 90", w: 792, h: 612, marks: [[100, 100, RED, 100, 100], [500, 700, BLUE, 700, 500]] },
  { name: "cropped", attrs: "/MediaBox [0 0 612 792] /CropBox [50 60 450 660]", w: 400, h: 600, marks: [[150, 560, RED, 100, 100], [400, 110, BLUE, 350, 550]] },
  { name: "long", attrs: "/MediaBox [0 0 612 1400]", w: 612, h: 1400, marks: [[100, 1300, RED, 100, 100], [500, 100, BLUE, 500, 1300]] },
  // a page inserted into the PDF: a notebook page, 1404 x 1872 units, which the document's own PDF holds at 1404 pt
  { name: "inserted", attrs: "/MediaBox [0 0 1404 1872]", w: 1404 / U, h: 1872 / U, dot: 38, marks: [[100 * U, 1872 - 100 * U, RED, 100, 100], [300 * U, 1872 - 500 * U, BLUE, 300, 500]] },
  // a column of ruled lines beside text, like the NOTES column of Mike's newspaper (2026-12-29)
  { name: "ruled", attrs: "/MediaBox [0 0 612 792]", w: 612, h: 792, marks: [[100, 692, RED, 100, 100], [300, 92, BLUE, 300, 700]],
    extra: "0.6 0.7 0.85 RG 0.75 w " + Array.from({ length: 28 }, (_, i) => `${NOTES.x0} ${792 - NOTES.y - NOTES.pitch * i} m ${NOTES.x1} ${792 - NOTES.y - NOTES.pitch * i} l S`).join(" ")
      + " 0 g " + PRINT.map(([x, y, t]) => `BT /F1 12 Tf ${x} ${y} Td (${t}) Tj ET`).join(" ") },
];
// page 1 has a stroke of the tablet: in the document's own PDF, not in base.pdf
const BAKED = { x0: 100, x1: 250, y: 200 };
const inkX = (sh, x) => (x - sh.w / 2) * U;
function shapePdf(list, baked) {
  return pdfFile(list.map((sh) => [sh.attrs, sh.marks.map(([x, y, c]) => { const d = sh.dot || 12; return `${c} rg ${x - d / 2} ${y - d / 2} ${d} ${d} re f `; }).join("") + (sh.extra || "")
    + (baked && sh === SHAPES[0] ? `0 G 1.14 w ${BAKED.x0} ${792 - BAKED.y} m ${BAKED.x1} ${792 - BAKED.y} l S` : "")]));
}
const OLD = "c".repeat(64), OLDER = "d".repeat(64);  // versions of the page
const SHOT = '<svg xmlns="http://www.w3.org/2000/svg" width="702" height="936"><rect width="702" height="936" fill="#fff"/><rect x="60" y="860" width="580" height="30" fill="#36c"/><rect x="60" y="60" width="580" height="30" fill="#c33"/></svg>';  // a page's size
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==", "base64");
const now = "2026-12-01T10:00:00Z";
const tree = {
  Entries: [
    { id: "f-nb", name: "Notebooks", isFolder: true, lastModified: now, children: [
      { id: "nb-inbox", name: "inbox", type: "notebook", lastModified: now, size: 1 },
      { id: "nb-long", name: "Work", type: "notebook", lastModified: now, size: 1 },
      { id: "nb-ideas", name: "Ideas", type: "notebook", lastModified: now, size: 1 },
    ] },
    { id: "pdf-ai", name: "AI in software engineering at Google", type: "pdf", lastModified: now, size: 1 },
    { id: "pdf-ink", name: "AI pdf-ink test", type: "pdf", lastModified: now, size: 1 },    // rm-pages lets Mike write on it
    { id: "pdf-new", name: "AI pdf-ink new", type: "pdf", lastModified: now, size: 1 },     // never opened on the tablet
    { id: "nb-top", name: "AI scratch", type: "notebook", lastModified: now, size: 1 },  // in no folder
  ],
  Trash: [],
};
const stroke = (id, x, y) => ({ id, by: "tablet", box: [x, y - 4, 300, 8],
  seg: [{ c: "rgb(0,0,0)", w: 3.6, o: 1, p: [x, y, x + 100, y + 2, x + 200, y - 2, x + 300, y] }] });


// ctl: hold[n] = a gate the stroke GET of page n waits for; fail[n] = how many of its GETs drop;
// conflict = the next save finds the page changed on the tablet
const gate = () => { let open; const p = new Promise((r) => { open = r; }); p.open = open; return p; };
function mockApi(page, log, ctl) {
  let hash = "a".repeat(64), editId = 0, seq = 0;
  const pages = ["p1", "p2"], removed = [], tags = { doc: ["plans"], p1: [], p2: ["todo"] };
  ctl.hash = () => hash; ctl.shots = [];
  // the writable PDF: a page's strokes and hash ("" shows as null: no ink yet), and what each edit can bring back
  const ink = SHAPES.map((sh, i) => ({ hash: i ? null : "a".repeat(64),
    strokes: i ? [] : [{ id: "1:10", by: "tablet", box: [inkX(sh, BAKED.x0), BAKED.y * U - 4, 150 * U, 8],
      seg: [{ c: "rgb(0,0,0)", w: 3.6, o: 1, p: [inkX(sh, BAKED.x0), BAKED.y * U, inkX(sh, BAKED.x1), BAKED.y * U] }] }] }));
  let strokeSeq = 0;
  const before = {}, fresh = () => crypto.randomBytes(32).toString("hex");
  ctl.ink = ink; ctl.pdfs = []; ctl.bases = []; ctl.asked = [];
  function pdfInk(route, req, p, json) {
    let m;
    if ((m = p.match(/^\/edit\/docs\/pdf-ink\/pages\/(\d+)\/base\.pdf$/))) {
      if (ctl.noBase) { ctl.noBase--; return json({ error: "down" }, 502); }
      ctl.bases.push(+m[1]);
      return route.fulfill({ status: 200, contentType: "application/pdf", body: shapePdf([SHAPES[m[1] - 1]], false) });
    }
    if ((m = p.match(/^\/edit\/docs\/pdf-ink\/pages\/(\d+)\/text$/))) {
      ctl.texts = (ctl.texts || 0) + 1;
      return json({ page_id: "q" + m[1], lines: SHAPES[m[1] - 1].name === "ruled" ? PRINT_LINES : [] });
    }
    if (!(m = p.match(/^\/edit\/docs\/pdf-ink\/pages\/(\d+)(\/undo)?$/))) return null;
    const n = +m[1], pg = ink[n - 1], sh = SHAPES[n - 1];
    if (req.method() === "GET") return json({ doc_id: "pdf-ink", title: "AI pdf-ink test", path: "", n, page_count: SHAPES.length, page_id: "q" + n, hash: pg.hash,
      editable: true, pages_editable: false, removed_count: 0, pdf_page: n - 1, tablet_changed_at: null, hint: "", geom: { w: sh.w * U, h: sh.h * U },
      pen: { c: "rgb(0,0,0)", w: 3.6, o: 1 }, strokes: pg.strokes });
    const body = req.postDataJSON(), entry = { path: p, body, status: 200 };
    log.push(entry);
    if (m[2]) {  // undo: the strokes of before; the file stays, also when it was the page's first ink
      pg.strokes = before[body.edit_id]; pg.hash = fresh();
      return json({ hash: pg.hash, edit_id: ++editId, undone: body.edit_id });
    }
    if (body.base_hash !== pg.hash) { entry.status = 409; return json({ error: "the page changed" }, 409); }
    before[++editId] = pg.strokes;
    pg.strokes = [...pg.strokes.filter((k) => !(body.erase || []).includes(k.id)), ...(body.add || []).map((a) => {
      if (a.g) {
        const [x, y, w, h] = a.g.r;
        return { id: "2:" + ++strokeSeq, by: "editor", box: a.g.r, seg: [{ c: "rgb(255,237,117)", w: h, o: 0.45, p: [x, y + h / 2, x + w, y + h / 2], k: "rect" }] };
      }
      const xy = a.p.filter((_, i) => i % 3 < 2), xs = xy.filter((_, i) => !(i % 2)), ys = xy.filter((_, i) => i % 2);
      return { id: "2:" + ++strokeSeq, by: "web", box: [Math.min(...xs), Math.min(...ys) - 4, Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys) + 8],
        seg: [{ c: "rgb(0,0,0)", w: 3.6, o: 1, p: xy }] };
    })];
    pg.hash = fresh();
    return json({ hash: pg.hash, edit_id: editId, added: (body.add || []).length, erased: (body.erase || []).length, texts: (body.texts || []).length });
  }
  return page.route("**/ui/api/**", async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const p = u.pathname.replace(/^\/ui\/api/, "");
    const json = (o, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(o) });
    let m;
    if (p === "/documents") return json(tree);
    if (p === "/documents/pdf-ink") return route.fulfill({ status: 200, contentType: "application/pdf", body: shapePdf(SHAPES, true) });
    if ((m = p.match(/^\/edit\/docs\/([^/]+)$/))) {
      ctl.asked.push(m[1]);
      return json({ doc_id: m[1], type: "pdf", editable: m[1] === "pdf-ink", page_count: 1, hint: m[1] === "pdf-new" ? "Open this PDF on the tablet once first." : "" });
    }
    if ((m = p.match(/^\/edit\/docs\/pdf-ink\/pages\/(\d+)/))) {
      if (req.method() === "GET" && !p.endsWith("base.pdf") && ctl.hold[m[1]]) await ctl.hold[m[1]];
      const r = pdfInk(route, req, p, json);
      if (r) return r;
    }
    if ((m = p.match(/^\/documents\/([^/]+)$/))) {
      ctl.pdfs.push(req.headers().range || "whole");
      if (ctl.hold.pdf) await ctl.hold.pdf;
      return route.fulfill({ status: 200, contentType: "application/pdf", body: pdf(pages, m[1] === "nb-long") }).catch(() => {});
    }
    if (p.endsWith("/position")) return req.method() === "GET" ? json({ page: 0, source: "none" }) : json({});
    if (p.endsWith("/tags")) {
      if (req.method() === "POST") {
        const b = req.postDataJSON(), k = b.page_id || "doc";
        log.push({ path: p, body: b });
        tags[k] = [...(tags[k] || []).filter((t) => !b.remove.includes(t)), ...b.add];
      }
      return json({ tags: tags.doc, pages: pages.map((id) => ({ id, tags: tags[id] || [] })) });
    }
    if (p.startsWith("/automation/page-tags")) return json({ tags: [] });
    if ((m = p.match(/^\/edit\/docs\/([^/]+)\/thumbs\/(\d+)$/))) return route.fulfill({ status: 200, contentType: "image/png", body: (ctl.hold.thumbs && await ctl.hold.thumbs, PNG) }).catch(() => {});
    // pages: a live list the insert/remove/restore routes change, like rm-pages + rmfakecloud
    if ((m = p.match(/^\/edit\/docs\/([^/]+)\/pages\/(\d+)\/(insert|remove)$/))) {
      const n = +m[2], body = req.postDataJSON();
      log.push({ path: p, body });
      if (pages[n - 1] !== body.page_id) return json({ error: "the pages changed since you opened this one; reload" }, 409);
      if (m[3] === "insert") {
        const id = "new" + ++seq, at = body.where === "before" ? n - 1 : n;
        pages.splice(at, 0, id);
        return json({ n: at + 1, page_id: id, page_count: pages.length });
      }
      if (pages.length === 1) return json({ error: "cannot remove the only page" }, 409);
      pages.splice(n - 1, 1);
      removed.unshift({ page_id: body.page_id, was_page: n, removed_at: new Date().toISOString(), strokes: body.page_id.startsWith("new") ? 0 : 2 });
      return json({ removed: body.page_id, n: Math.min(n, pages.length), page_count: pages.length });
    }
    if (/^\/edit\/docs\/[^/]+\/removed$/.test(p)) return json({ pages: removed });
    if (/^\/edit\/docs\/[^/]+\/restore$/.test(p)) {
      const body = req.postDataJSON();
      log.push({ path: p, body });
      const i = removed.findIndex((r) => r.page_id === body.page_id);
      if (i < 0) return json({ error: "no removed page" }, 404);
      const [r] = removed.splice(i, 1);
      pages.splice(r.was_page - 1, 0, r.page_id);
      return json({ restored: r.page_id, n: r.was_page, page_count: pages.length });
    }
    // version history: the page now, before a big erase, and an older session; every restore is a new newest one
    if ((m = p.match(/^\/edit\/docs\/[^/]+\/pages\/(\d+)\/versions(\/([0-9a-f]{64}))?$/))) {
      if (m[2]) { ctl.shots.push(m[3]); return route.fulfill({ status: 200, contentType: "image/svg+xml", body: SHOT }); }
      if (ctl.noHistory) return json({ page_id: pages[+m[1] - 1], hash, restorable: true, versions: [{ version: hash, at: now, size: 2, added: 2, erased: 0, lost_after: 0, current: true }] });
      return json({ page_id: pages[+m[1] - 1], hash, restorable: true, versions: [
        { version: hash, at: new Date().toISOString(), size: 2, added: 0, erased: 40, lost_after: 0, current: true },
        { version: OLD, at: new Date(Date.now() - 864e5).toISOString(), size: 42, added: 32, erased: 4, lost_after: 40, current: false },
        { version: OLDER, at: "2026-10-02T03:04:05Z", size: 14, added: 14, erased: 0, lost_after: 0, current: false }] });
    }
    if ((m = p.match(/^\/edit\/docs\/[^/]+\/pages\/(\d+)\/restore-version$/))) {
      const body = req.postDataJSON();
      log.push({ path: p, body });
      if (ctl.conflict || body.base_hash !== hash) { ctl.conflict = false; ctl.refused = true; return json({ error: "the page changed since you opened it; reload" }, 409); }
      hash = body.version; ctl.old = true;
      return json({ hash, edit_id: ++editId, restored: body.version });
    }
    if ((m = p.match(/^\/edit\/docs\/([^/]+)\/pages\/(\d+)(\/undo)?$/))) {
      const n = +m[2];
      if (req.method() === "GET") {
        if (ctl.hold[n]) await ctl.hold[n];
        if (ctl.fail[n] > 0) { ctl.fail[n]--; return route.abort("internetdisconnected"); }
        if (n > pages.length) return json({ error: "page " + n + " is not in this document" }, 404);
        const id = pages[n - 1];
        const long = m[1] === "nb-long";  // page 1 longer than the tablet's, page 2 with typed text
        return json({ doc_id: m[1], title: long ? "Work" : m[1] === "nb-top" ? "AI scratch" : "inbox", ...(long && n === 2 ? { typed: true } : {}), path: m[1] === "nb-top" ? "" : "Notebooks", n, page_count: pages.length, page_id: id, hash,
          editable: true, pages_editable: true, removed_count: removed.length, pdf_page: null, tablet_changed_at: null,
          pen: { c: "rgb(0,0,0)", w: 3.6, o: 1 },
          strokes: id.startsWith("new") ? [] : [...(ctl.old && n === 1 ? [stroke("1:40", -500, 1200)] : []), stroke("1:10", -500, 300), stroke("1:11", -500, 404), ...(long && n === 1 ? [stroke("1:12", -500, 2100)] : [])] });
      }
      const body = req.postDataJSON(), entry = { path: p, body, status: 200 };
      log.push(entry);
      if (ctl.conflict && !m[3]) { ctl.conflict = false; hash = crypto.randomBytes(32).toString("hex"); }
      if (m[3]) ctl.old = false;
      if (m[3]) return json({ hash: (hash = crypto.randomBytes(32).toString("hex")), edit_id: ++editId, undone: body.edit_id });
      if (body.base_hash !== hash) entry.status = 409;
      if (entry.status === 409) return json({ error: "the page changed" }, 409);
      hash = crypto.randomBytes(32).toString("hex");
      return json({ hash, edit_id: ++editId, added: (body.add || []).length, erased: (body.erase || []).length, texts: (body.texts || []).length });
    }
    if (req.method() === "HEAD" || p === "/") return route.fulfill({ status: 200, body: "" });
    return json({});
  });
}

async function session(name, ctxOpts) {
  const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  // the service worker (offline.mjs tests it) would hide its requests from page.route
  const ctx = await browser.newContext({ ...ctxOpts, serviceWorkers: "block" });
  const claims = { UserID: "admin", BrowserID: "e2e", Email: "", scopes: "sync15", Roles: ["Admin"],
    exp: Math.floor(Date.now() / 1000) + 3600, iss: "rmFake WEB", aud: ["web"] };
  let jwt = "e2e";
  if (live) {
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const unsigned = `${b64({ alg: "HS256", typ: "JWT", kid: "1" })}.${b64(claims)}`;
    const key = crypto.pbkdf2Sync(process.env.RMFC_JWT_SECRET.trim(), "todo some salt", 10000, 32, "sha256");
    jwt = `${unsigned}.${crypto.createHmac("sha256", key).update(unsigned).digest("base64url")}`;
    await ctx.addCookies([{ name: ".Authrmfakecloud", value: jwt, domain: new URL(base).hostname, path: "/", httpOnly: true }]);
  }
  await ctx.addInitScript(([c, t]) => { localStorage.setItem("currentUser", c); localStorage.setItem("authToken", t); },
    [JSON.stringify(claims), jwt]);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/ERR_INTERNET_DISCONNECTED/.test(m.text())) errors.push("console: " + m.text()); });
  page.on("response", (r) => { if (r.status() >= 400 && !r.url().includes("/glitchtip")) errors.push(`HTTP ${r.status()} ${r.url()}`); });
  const log = [], ctl = { hold: {}, fail: {}, conflict: false };
  page.on("dialog", (d) => d.accept().catch(() => {}));  // "leave? strokes not saved" on a reload
  // live: nothing is written; a write (e.g. the viewer's reading position) gets a fake 200, not an
  // abort, which Chromium would log as a console error
  if (live) await page.route("**/*", async (r) => {
    const m = r.request().method() === "GET" && r.request().url().match(/\/edit\/docs\/[^/]+\/pages\/(\d+)$/);
    if (m && ctl.hold[m[1]]) await ctl.hold[m[1]];
    return (r.request().method() === "GET" || r.request().method() === "HEAD" ? r.continue()
    : r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  });
  else await mockApi(page, log, ctl);
  return { browser, ctx, page, errors, log, ctl, name };
}

const isSave = (x) => /\/pages\/\d+$/.test(x.path);
const saves = (s) => s.log.filter(isSave);
// the save after the first k, once it arrived (null: none came)
const save = async (s, k) => {
  for (let i = 0; i < 60 && saves(s).length <= k; i++) await s.page.waitForTimeout(100);
  return saves(s)[k] || null;
};
const undos = (s) => s.log.filter((x) => x.path.endsWith("/undo"));
const until = async (s, fn, ms = 5000) => {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await s.page.waitForTimeout(50)) { const v = await fn(); if (v) return v; }
  return null;
};
// the next page-op POST (insert/remove/restore) after `from` log entries
const waitOp = async (s, from, re) => {
  for (let i = 0; i < 60; i++) {
    const hit = s.log.slice(from).find((x) => re.test(x.path));
    if (hit) return hit;
    await s.page.waitForTimeout(100);
  }
  return null;
};
const pageNoIs = (page, t) => page.locator('[data-r="pageNo"]').filter({ hasText: t }).waitFor({ state: "attached", timeout: 5000 }).then(() => true, () => false);
async function menu(page, act) {
  await page.locator('[data-r="pageBtn"]').click();
  await page.locator(`[data-r="menu"] [data-act="${act}"]`).click();
}

// Every visible control of the editor, at rest and hovered: inside the window, its label readable
// (WCAG contrast >= 3 against the background it is really drawn on), and the editor no wider than
// the window. Missed before 2026-12-22: a red-on-red menu row and a zoom that pushed the toolbar
// off screen, because the test clicked through without looking at what it drew.
async function audit(s, label, scope = ".ink-ed") {
  const { page } = s;
  const geo = await page.evaluate(() => {
    const r = document.querySelector(".ink-ed") || document.querySelector('[data-testid="mobile-reader"]');
    return { over: r.scrollWidth - r.clientWidth, w: window.innerWidth, h: window.innerHeight };
  });
  ok(geo.over <= 1, `${label}: editor fits the window (${geo.over}px over)`);
  const n = await page.locator(`${scope} button:visible`).count();
  const bad = [];
  for (let i = 0; i < n; i++) {
    const b = page.locator(`${scope} button:visible`).nth(i);
    const box = await b.boundingBox();
    if (!box) continue;
    const name = (await b.getAttribute("data-r")) || (await b.getAttribute("data-act")) || (await b.getAttribute("data-slot")) || (await b.innerText()).trim().slice(0, 20);
    // scrolled out of its own list (a long filmstrip) is fine; outside the window is not
    const clipped = await b.evaluate((el) => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const st = getComputedStyle(p);
        if (/(auto|scroll)/.test(st.overflowY + st.overflowX)) {
          const r = el.getBoundingClientRect(), q = p.getBoundingClientRect();
          return r.bottom < q.top || r.top > q.bottom || r.right < q.left || r.left > q.right;
        }
      }
      return false;
    });
    if (clipped) continue;
    if (box.x < -1 || box.y < -1 || box.x + box.width > geo.w + 1 || box.y + box.height > geo.h + 1) { bad.push(`${name} off screen`); continue; }
    if (await b.getAttribute("data-slot")) continue;  // the + between thumbnails is drawn only on hover (::after)
    for (const state of ["rest", "hover"]) {
      if (state === "hover") await b.hover({ force: true });
      const c = await b.evaluate((el) => {
        const rgba = (v) => { const m = (v.match(/[\d.]+/g) || []).map(Number); return [m[0] || 0, m[1] || 0, m[2] || 0, m.length > 3 ? m[3] : 1]; };
        const lum = ([r, g, b]) => { const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
        // the background actually under the label: blend translucent layers up to the first solid one
        const layers = [];
        for (let e = el; e; e = e.parentElement) { const v = rgba(getComputedStyle(e).backgroundColor); if (v[3] > 0) { layers.push(v); if (v[3] >= 1) break; } }
        let bg = [255, 255, 255];
        if (layers.length && layers[layers.length - 1][3] >= 1) bg = layers[layers.length - 1].slice(0, 3);
        for (let i = layers.length - 2; i >= 0; i--) { const [r, g, b, a] = layers[i]; bg = [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)]; }
        const st = getComputedStyle(el);
        const fg = rgba(st.color);
        const [l1, l2] = [lum(fg), lum(bg)].sort((a, b) => b - a);
        return { ratio: (l1 + 0.05) / (l2 + 0.05), op: +st.opacity, disabled: el.disabled, fg: st.color, bg: `rgb(${bg.map(Math.round)})` };
      });
      if (!c.disabled && c.ratio < 3) bad.push(`${name} ${state}: ${c.fg} on ${c.bg} (${c.ratio.toFixed(1)}:1)`);
    }
  }
  // no two controls drawn on top of each other, in the bar or in the floating pills, and no pill over the
  // bar, the other pill or a message (2026-12-27: redo sat on zoom in the narrow window)
  const boxes = await page.evaluate(() => {
    const ed = document.querySelector(".ink-ed") || document.querySelector('[data-testid="mobile-reader"]');
    const all = [...ed.querySelectorAll('header button, [data-testid="reader-top"] button, [data-r="tools"] button, [data-r="status"] button, [data-r="hist"], [data-r="hist"] button, [data-r="opts"], [data-r="opts"] button, [data-r="banner"], [data-r="banner"] button, [data-r="ptoast"].show, [data-r="ptoast"].show button, [data-r="selbar"], [data-r="selbar"] button')];
    // the open Tags panel lies over all of it on purpose (barFlow checks nothing covers it)
    return all.filter((e) => !e.closest(".ie-tagpop") && e.getClientRects().length && getComputedStyle(e).visibility !== "hidden").map((e) => {
      const r = e.getBoundingClientRect(), box = e.closest('[data-r="hist"], [data-r="opts"], [data-r="banner"], [data-r="ptoast"], [data-r="selbar"]');
      return { n: e.dataset.r || e.getAttribute("aria-label") || e.textContent.trim().slice(0, 8), box: box ? box.dataset.r : "", whole: e === box, x: r.left, y: r.top, r: r.right, b: r.bottom };
    }).filter((r) => r.r - r.x > 0);
  });
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], c = boxes[j];
    if (a.box && a.box === c.box && (a.whole || c.whole)) continue;  // a pill and its own buttons
    if (Math.min(a.r, c.r) - Math.max(a.x, c.x) > 1 && Math.min(a.b, c.b) - Math.max(a.y, c.y) > 1) bad.push(`${a.n} overlaps ${c.n}`);
  }
  await page.mouse.move(1, 1);
  ok(bad.length === 0, `${label}: ${n} controls on screen and readable at rest and on hover ${bad.length ? JSON.stringify(bad.slice(0, 6)) : ""}`);
  await page.screenshot({ path: `${out}/${label.replace(/[^\w-]+/g, "_")}.png` });
}

// --- the page on screen ---------------------------------------------------------------------
const R = (page, r) => page.locator(`[data-r="${r}"]`);
const canvasBox = (page) => R(page, "live").boundingBox();
// page units (x -702..702, y 0..1872) to screen
const at = (box, x, y) => [box.x + (x + 702) * box.width / 1404, box.y + y * box.width / 1404];
const same = (a, b, tol = 0.6) => !!a && !!b && ["x", "y", "width", "height"].every((k) => Math.abs(a[k] - b[k]) <= tol);
const show = (b) => b && `${b.x.toFixed(1)},${b.y.toFixed(1)} ${b.width.toFixed(1)}x${b.height.toFixed(1)}`;
// the darkest pixel (0..255) drawn on the page canvas within r page units of a point
const dark = (page, x, y, r = 5) => page.evaluate(([x, y, r]) => {
  const c = document.querySelector('[data-r="base"]'), k = c.width / 1404, d = Math.max(1, Math.ceil(r * k));
  const px = c.getContext("2d").getImageData(Math.round((x + 702) * k) - d, Math.round(y * k) - d, 2 * d + 1, 2 * d + 1).data;
  let v = 255;
  for (let i = 0; i < px.length; i += 4) v = Math.min(v, 255 + (px[i + 3] / 255) * ((px[i] + px[i + 1] + px[i + 2]) / 3 - 255));  // over the white page
  return v;
}, [x, y, r]);
const isImage = async (page) => { const v = await dark(page, ...MARK, 3); return v > 120 && v < 190; };  // the PDF's gray box
const inkLanded = (s) => until(s, async () => !(await R(s.page, "toolErase").isDisabled()), 8000);
const pressed = async (page, r) => (await R(page, r).getAttribute("aria-pressed")) === "true";
const savedDot = (s) => R(s.page, "saved").filter({ hasText: "Saved ✓" }).waitFor({ state: "attached", timeout: 6000 }).then(() => true, () => false);

// a stroke across the page at page-y `y` with the mouse
async function drawLine(page, y, x0 = -300) {
  const [sx, sy] = at(await canvasBox(page), x0, y);
  await page.mouse.move(sx, sy); await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(sx + i * 14, sy);
  await page.mouse.up();
}
async function goPage(s, n) {
  const { page } = s;
  for (let i = 0; i < 9; i++) {
    const cur = Number((await R(page, "pageNo").textContent()).split("/")[0]);
    if (cur === n) break;
    const btn = R(page, cur < n ? "next" : "prev");
    await ((await btn.isVisible()) ? btn : R(page, cur < n ? "fwd" : "back")).click();
    await page.waitForTimeout(150);
  }
  await inkLanded(s);
}
// forget the pages this browser kept: these checks are about a page it has not seen (offline.mjs has the others)
async function forget(s) {
  await s.page.evaluate(() => new Promise((done) => {
    const r = indexedDB.open("rmfc-pages", 1);
    r.onsuccess = () => {
      const db = r.result;
      if (!db.objectStoreNames.length) { db.close(); indexedDB.deleteDatabase("rmfc-pages").onsuccess = done; return; }
      const t = db.transaction("kv", "readwrite"); t.objectStore("kv").clear(); t.oncomplete = () => { db.close(); done(); };
    };
    r.onerror = done;
  })).catch(() => {});  // no page open yet
}
// open the notebook in the one-screen viewer and wait for its page image or ink
async function open(s, search, held, doc = "nb-inbox") {
  if (s.page.url().startsWith("http")) { await s.page.goto(`${base}/robots.txt`); await forget(s); }
  if (held) s.ctl.hold[held] = gate();
  await s.page.goto(`${base}/documents/${doc}${search}`);
  await s.page.locator(".ink-ed.unified").waitFor({ timeout: 15000 });
  return until(s, () => isImage(s.page), 8000);
}
const release = (s, n) => { s.ctl.hold[n].open(); delete s.ctl.hold[n]; };
// an error the test caused itself (the mock's 409): taken off the list, exactly n of them
function forgive(s, re, n) {
  let k = 0;
  for (let i = s.errors.length - 1; i >= 0; i--) if (re.test(s.errors[i])) { s.errors.splice(i, 1); k++; }
  ok(k <= n, `${s.name}: only the expected errors (${k} of at most ${n} ${re})`);
}

// 1. opens in read, the page image at once; a pen writes before the ink lands; nothing moves
async function asyncInkFlow(s, name, kind) {
  const { page } = s;
  ok(await open(s, "?page=1", 1), `${name}: the page image shows before the page's strokes arrive`);
  ok((await page.locator(".ink-ed").getAttribute("class")).split(" ").includes(kind), `${name}: ${kind} layout`);
  ok(await pressed(page, "toolRead") && !(await pressed(page, "toolPen")), `${name}: opens in read`);
  ok(await page.getByLabel("Write on this page").count() === 0 && await page.getByRole("button", { name: "Write", exact: true }).count() === 0
    && await page.locator('[data-testid="mobile-reader"]').count() === 0, `${name}: no Read/Write switch, no separate reader`);
  ok(await page.locator('[data-r="save"]').count() === 0 && await page.getByText("Save", { exact: true }).count() === 0, `${name}: no Save button`);
  ok(!page.url().includes("edit=1") && page.url().includes("page=1"), `${name}: plain ?page=1 address`);
  ok(await R(page, "toolErase").isDisabled() && await R(page, "check").isDisabled(), `${name}: eraser and ☑ greyed while the ink loads`);
  ok(!(await R(page, "toolPen").isDisabled()) && !(await R(page, "hl").isDisabled()) && !(await R(page, "toolText").isDisabled()), `${name}: pen, highlighter and T ready`);
  ok(await R(page, "opts").isHidden(), `${name}: no options pill in read`);
  if (kind !== "phone") {
    const tag = page.locator(".ie-tagbtn"), narrow = page.viewportSize().width <= 780;
    await tag.waitFor({ timeout: 5000 });
    ok(await tag.locator(".ie-tagicon").isVisible() === narrow && await tag.locator(".ie-taglab").isVisible() !== narrow, `${name}: the tag button says ${narrow ? "#" : "Tags"}`);
  }
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(wide <= 1, `${name}: no sideways scroll (${wide}px)`);
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/${name}-read-image.png` });
  await audit(s, `${name} read, ink loading`);
  // mouse in read: draws nothing
  await drawLine(page, 900);
  ok(await dark(page, -250, 900) > 200, `${name}: a mouse drag in read draws nothing`);
  // read -> pen: same document, same page box
  await page.evaluate(() => { window.__e2e = "kept"; });
  const b0 = await canvasBox(page);
  await R(page, "toolPen").click();
  await page.waitForTimeout(200);
  const b1 = await canvasBox(page);
  ok(await page.evaluate(() => window.__e2e) === "kept" && same(b0, b1), `${name}: picking the pen neither reloads nor moves the page (${show(b0)} -> ${show(b1)})`);
  ok(await pressed(page, "toolPen") && await R(page, "opts").isVisible(), `${name}: the pen is on, its options pill shows`);
  // a stroke before the ink is here
  const k = saves(s).length;
  await drawLine(page, 1000);
  ok(await dark(page, -250, 1000) < 80, `${name}: the stroke is on the page before the ink lands`);
  await page.waitForTimeout(1600);
  ok(saves(s).length === k && s.log.length === 0, `${name}: nothing is sent while the ink loads`);
  ok(/once the page ink arrives/.test(await R(page, "msg").textContent()), `${name}: the status line says the strokes wait (${await R(page, "msg").textContent()})`);
  ok(await R(page, "toolErase").isDisabled() && await R(page, "check").isDisabled(), `${name}: eraser and ☑ still greyed`);
  ok(await isImage(page), `${name}: still the page image`);
  await audit(s, `${name} pen, ink loading`);
  await page.screenshot({ path: `${out}/${name}-pen-before-ink.png` });
  const b2 = await canvasBox(page), ink0 = await dark(page, -350, 300), str0 = await dark(page, -250, 1000);
  release(s, 1);
  s.ctl.hold[1] = gate();  // the reload after the save waits: the mock does not have the stroke
  ok(await inkLanded(s), `${name}: the ink landed; eraser and ☑ unlocked`);
  const b3 = await canvasBox(page);
  ok(same(b2, b3), `${name}: the page does not move when the ink replaces the image (${show(b2)} -> ${show(b3)})`);
  ok(!(await isImage(page)), `${name}: live ink on screen, not the image`);
  const ink1 = await dark(page, -350, 300), str1 = await dark(page, -250, 1000);
  ok(ink0 < 100 && ink1 < 100, `${name}: the page's stroke is in the same place in image and ink (${ink0 | 0}, ${ink1 | 0})`);
  ok(Math.abs(str0 - str1) < 25, `${name}: the queued stroke looks the same after the ink landed (${str0 | 0}, ${str1 | 0})`);
  release(s, 1);
  const b = await save(s, k);
  ok(b && b.status === 200 && b.body.base_hash === "a".repeat(64) && b.body.add.length === 1 && b.body.add[0].p.length >= 9,
    `${name}: the queued stroke saved on top of the ink that landed (${b && JSON.stringify(b.body).slice(0, 70)}…)`);
  ok(await savedDot(s), `${name}: shows Saved`);
  ok(saves(s).length === k + 1, `${name}: saved once`);
  await page.waitForTimeout(300);
  ok(same(b3, await canvasBox(page)), `${name}: the page did not move after the save`);
  await page.screenshot({ path: `${out}/${name}-pen-saved.png` });
}

// 2. the ink does not load: Retry; new strokes stay, also over a reload of the tab
async function failedInkFlow(s, name) {
  const { page } = s;
  await page.goto(`${base}/robots.txt`);
  s.ctl.fail[2] = 99;  // until Retry: the editor also asks again by itself
  await open(s, "?page=2");
  const banner = R(page, "banner").filter({ hasText: /Page 2 ink did not load/ });
  ok(await banner.waitFor({ timeout: 6000 }).then(() => true, () => false), `${name}: a dropped ink load says so (${await R(page, "banner").innerText().catch(() => "")})`);
  ok(await until(s, () => isImage(page)), `${name}: the page image stays under the message`);
  ok(await R(page, "retry").isVisible() && await pageNoIs(page, "2/2"), `${name}: Retry offered, counter says page 2`);
  ok(await R(page, "toolErase").isDisabled(), `${name}: eraser still greyed`);
  if (!(await pressed(page, "toolPen"))) await R(page, "toolPen").click();
  const k = saves(s).length, b0 = await canvasBox(page);
  await drawLine(page, 1100);
  await page.waitForTimeout(1500);
  ok(await dark(page, -250, 1100) < 80 && saves(s).length === k, `${name}: a stroke on the failed page is kept and not sent`);
  await audit(s, `${name} ink load failed`);
  s.ctl.fail[2] = 0;
  await R(page, "retry").click();
  const b = await save(s, k);
  ok(b && b.status === 200 && b.path.endsWith("/pages/2") && b.body.add.length === 1, `${name}: Retry loads the ink and saves the kept stroke`);
  ok(await savedDot(s) && await R(page, "banner").isHidden(), `${name}: the message is gone, Saved`);
  ok(same(b0, await canvasBox(page)), `${name}: message, Retry and ink never moved the page`);

  // turning the page does not wait for the save, nor for a page whose ink never came: the strokes are sent
  // from the outbox, on top of the page as it is by then
  await open(s, "?page=2", 2);
  await R(page, "toolPen").click();
  const k1 = saves(s).length;
  await drawLine(page, 1150);
  await R(page, "prev").click();
  ok(await pageNoIs(page, "1/2"), `${name}: the page turns at once although its strokes are not saved`);
  release(s, 2);
  const b1 = await save(s, k1);
  ok(b1 && b1.status === 200 && b1.path.endsWith("/pages/2") && b1.body.add.length === 1, `${name}: they are saved to the page they were written on`);
  await inkLanded(s);
  await page.waitForTimeout(500);
  ok(saves(s).length === k1 + 1 && await page.evaluate(() => Object.keys(localStorage).filter((x) => x.startsWith("rmEdit.kept")).length) === 0, `${name}: once, and nothing is kept behind`);

  // a tab closed (an iPad app dropped) while strokes wait
  s.ctl.hold[1] = gate();
  await open(s, "?page=1&edit=1");
  await drawLine(page, 1200);
  const k2 = saves(s).length;
  await page.reload();
  await page.locator(".ink-ed.unified").waitFor({ timeout: 15000 });
  await until(s, () => isImage(page));
  ok(saves(s).length === k2 && await dark(page, -250, 1200) < 80, `${name}: strokes waiting for the ink are back after the tab was reloaded`);
  release(s, 1);
  const b2 = await save(s, k2);
  ok(b2 && b2.status === 200 && b2.body.add.length === 1 && b2.body.base_hash !== "a".repeat(64), `${name}: and save once the ink lands`);
  await savedDot(s);
  await page.waitForTimeout(1300);
  ok(saves(s).length === k2 + 1 && await page.evaluate(() => Object.keys(localStorage).filter((x) => x.startsWith("rmEdit.kept")).length) === 0,
    `${name}: saved once, nothing kept behind`);

  // the tablet wrote the page meanwhile: 409, reload, sent once more on the new page
  s.ctl.conflict = true;
  const k3 = saves(s).length;
  await drawLine(page, 1260);
  await until(s, () => saves(s).length >= k3 + 2);
  const [a, c] = saves(s).slice(k3);
  ok(a && a.status === 409 && c && c.status === 200 && c.body.base_hash !== a.body.base_hash && JSON.stringify(c.body.add) === JSON.stringify(a.body.add),
    `${name}: a page changed on the tablet is reloaded and the stroke sent again`);
  await savedDot(s);
  await page.waitForTimeout(300);
  ok(saves(s).length === k3 + 2, `${name}: exactly one resend`);
  forgive(s, /409/, 2);
}

// a page longer than the tablet's (ink below its edge), and one with typed text
async function longPageFlow(s, name) {
  const { page } = s;
  ok(await open(s, "?page=1&edit=1", 1, "nb-long"), `${name}: long page: the image shows`);
  await page.waitForTimeout(300);
  const b0 = await canvasBox(page), ratio = b0.height / b0.width;
  ok(Math.abs(ratio - LONG / 1404) < 0.005, `${name}: long page: the canvas is as long as the PDF page (${show(b0)})`);
  ok(await dark(page, -350, 2100) < 100, `${name}: long page: the ink below the tablet's edge shows in the image`);
  const [x, y] = at(b0, -300, 1500);
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 90, y, { steps: 6 }); await page.mouse.up();
  const k = saves(s).length;
  release(s, 1);
  await inkLanded(s);
  ok(same(b0, await canvasBox(page)), `${name}: long page: box unchanged when the ink lands (${show(b0)} -> ${show(await canvasBox(page))})`);
  ok(!(await isImage(page)) && await dark(page, -350, 2100) < 100 && await dark(page, -350, 300) < 100 && await dark(page, -270, 1500) < 100,
    `${name}: long page: live ink in the same places, the new stroke too`);
  const b = await save(s, k);
  ok(b && Math.abs(b.body.add[0].p[1] - 1500) < 4 && Math.abs(b.body.add[0].p[0] + 300) < 4, `${name}: long page: saved where it was drawn (${b && b.body.add[0].p.slice(0, 2)})`);
  await savedDot(s);
  await page.screenshot({ path: `${out}/${name}-long.png` });
  await goPage(s, 2);
  await page.waitForTimeout(300);
  ok(await isImage(page), `${name}: typed text: the page image stays once the ink landed (typed text is only in it)`);
  await drawLine(page, 1000);
  ok(await dark(page, -250, 1000) < 80 && await save(s, k + 1) && await savedDot(s), `${name}: typed text: a new stroke goes on top and saves`);
  await page.waitForTimeout(300);
  ok(await isImage(page), `${name}: typed text: still there after the save`);
  await goPage(s, 1);
  await goPage(s, 2);
  await page.waitForTimeout(500);
  ok(await isImage(page), `${name}: typed text: and after coming back to the page`);
}

// 3. ?edit=1 and Esc; read stays read
async function editLinkFlow(s, name) {
  const { page } = s;
  await open(s, "?page=2&edit=1");
  ok(await pressed(page, "toolPen") && await pageNoIs(page, "2/2"), `${name}: ?page=2&edit=1 opens page 2 with the pen picked`);
  await inkLanded(s);
  await page.keyboard.press("Escape");
  ok(await pressed(page, "toolRead") && await R(page, "opts").isHidden(), `${name}: Esc goes back to read`);
  ok(!page.url().includes("edit=1") && page.url().includes("page=2"), `${name}: edit=1 left the address, page=2 stays`);
}

// 4. the tools: options pill, three pens, highlighter, eraser, T, ☑, floating undo/redo
async function toolsFlow(s, name, kind) {
  const { page } = s;
  let k = saves(s).length;
  const opts = R(page, "opts");
  await R(page, "toolPen").click();
  await opts.waitFor({ timeout: 3000 });
  await page.locator('[data-r="opts"] [data-kind="pen1"]').click();
  ok(await page.locator('[data-r="opts"] [data-kind]').count() === 3 && await page.locator('[data-r="opts"] [data-size]').count() === 3
    && await page.locator('[data-r="opts"] [data-colour]').count() === 5, `${name}: options pill: 3 pens, 3 sizes, 5 colours`);
  if (kind !== "phone") {
    const hb = await page.locator(".ink-ed header").boundingBox(), o = await opts.boundingBox();
    ok(o.y >= hb.y + hb.height && o.y < hb.y + hb.height + 24, `${name}: the pill hangs right under the bar`);
  }
  await audit(s, `${name} pen options`);
  await page.locator('[data-r="opts"] [data-colour="green"]').click();
  await page.locator('[data-r="opts"] [data-size="bold"]').click();
  ok(await opts.isVisible() && /\bon\b/.test(await page.locator('[data-r="opts"] [data-colour="green"]').getAttribute("class")), `${name}: the pill stays open and marks the choice`);
  await drawLine(page, 1000);
  let b = await save(s, k++);
  ok(b && b.body.add[0].c === "green" && b.body.add[0].s === "bold" && !b.body.add[0].t, `${name}: pen 1 green bold saved as {c: green, s: bold}`);
  await page.locator('[data-r="opts"] [data-colour="mine"]').click();
  await page.locator('[data-r="opts"] [data-size="normal"]').click();
  await page.locator('[data-r="opts"] [data-kind="pen2"]').click();
  await drawLine(page, 1100);
  b = await save(s, k++);
  ok(b && b.body.add[0].c === "blue" && !b.body.add[0].s, `${name}: pen 2 writes blue`);
  await R(page, "hl").click();
  ok(await page.locator('[data-r="opts"] [data-kind]:visible').count() === 0 && await page.locator('[data-r="opts"] [data-colour]:visible').count() === 0
    && await page.locator('[data-r="opts"] [data-size]:visible').count() === 3, `${name}: the highlighter's pill has sizes only`);
  await audit(s, `${name} highlighter options`);
  await drawLine(page, 1200);
  b = await save(s, k++);
  ok(b && b.body.add[0].t === "highlighter" && !b.body.add[0].c, `${name}: highlighter saved as {t: highlighter}`);
  await page.screenshot({ path: `${out}/${name}-pens.png` });
  // undo the save, redo sends the same stroke again
  await savedDot(s);
  ok(await R(page, "undo").isVisible(), `${name}: floating undo shown`);
  const u0 = undos(s).length;
  await R(page, "undo").click();
  await until(s, () => undos(s).length > u0);
  await R(page, "msg").filter({ hasText: "Undone" }).waitFor({ state: "attached", timeout: 5000 });
  ok(undos(s).length === u0 + 1 && Number.isInteger(undos(s)[u0].body.edit_id), `${name}: undo after a save calls /undo with that edit`);
  if (kind === "phone") ok(await R(page, "redo").isHidden(), `${name}: no redo button on the phone`);
  else {
    await R(page, "redo").click();
    const r = await save(s, k++);
    ok(r && r.body.add[0].t === "highlighter" && JSON.stringify(r.body.add[0].p) === JSON.stringify(b.body.add[0].p), `${name}: redo saves the undone stroke again`);
    await savedDot(s);
  }
  // eraser across the tablet stroke at y 300 only
  await R(page, "toolErase").click();
  ok(await opts.isHidden(), `${name}: no options pill with the eraser`);
  const box = await canvasBox(page), [ex, ey] = at(box, -350, 270), [, ey2] = at(box, -350, 330);
  await page.mouse.move(ex, ey); await page.mouse.down(); await page.mouse.move(ex, ey2, { steps: 8 }); await page.mouse.up();
  b = await save(s, k++);
  ok(b && JSON.stringify(b.body.erase) === '["1:10"]' && !b.body.add.length, `${name}: erase autosaved (${JSON.stringify(b && b.body.erase)})`);
  await savedDot(s);
  await R(page, "toolText").click();
  await page.mouse.click(...at(await canvasBox(page), -400, 900));
  { const b1 = await R(page, "textBox").boundingBox(), row = 104 * (await canvasBox(page)).width / 1404;
    ok(Math.abs(b1.height - row) < 1.5, `${name}: the text box is one written row high (${b1.height.toFixed(1)}, row ${row.toFixed(1)})`); }
  await page.keyboard.type("buy milk");
  await page.keyboard.press("Escape");
  b = await save(s, k++);
  ok(b && b.body.texts.length === 1 && b.body.texts[0].s === "buy milk", `${name}: typed text autosaved`);
  await savedDot(s);
  await R(page, "check").click();
  await page.mouse.click(...at(await canvasBox(page), -600, 404));
  b = await save(s, k++);
  ok(b && b.body.add.length === 2, `${name}: ☑ tap autosaved an X (2 strokes)`);
  await savedDot(s);
  if (kind === "mac") {
    await R(page, "hl").click();
    await page.keyboard.down("e");
    ok(await pressed(page, "toolErase"), `${name}: holding E selects the eraser`);
    await page.waitForTimeout(350);
    await page.keyboard.up("e");
    ok(await pressed(page, "hl") && !(await pressed(page, "toolErase")), `${name}: letting go of E goes back to the highlighter`);
    await page.keyboard.press("2");
    ok(await pressed(page, "toolPen") && /\bon\b/.test(await page.locator('[data-kind="pen2"]').getAttribute("class")), `${name}: key 2 picks pen 2`);
    await page.keyboard.press("1");
    ok(/\bon\b/.test(await page.locator('[data-kind="pen1"]').getAttribute("class")), `${name}: key 1 picks pen 1`);
    const u1 = undos(s).length;
    await page.keyboard.press("Meta+z");
    ok(await until(s, () => undos(s).length === u1 + 1), `${name}: ⌘Z undoes`);
    await R(page, "msg").filter({ hasText: "Undone" }).waitFor({ state: "attached", timeout: 5000 });
  }
  await R(page, "toolPen").click();
  await audit(s, `${name} tools after use`);
}

// 5. the bar: sidebar, Tags, ⋯ (zoom, downloads)
async function barFlow(s, name, kind) {
  const { page } = s;
  await open(s, "?page=1");
  await inkLanded(s);
  if (!(await pressed(page, "side"))) await R(page, "side").click();
  ok(await R(page, "strip").isVisible(), `${name}: ▯ shows the filmstrip`);
  const thumbs = await until(s, () => page.evaluate(() => {
    const st = document.querySelector('[data-r="strip"]').getBoundingClientRect();
    return [...document.querySelectorAll('[data-r="strip"] a img')].filter((i) => {
      const r = i.getBoundingClientRect();
      return r.bottom > st.top && r.top < st.bottom && i.complete && i.naturalWidth > 0;
    }).length;
  }), 6000);
  ok(thumbs > 0, `${name}: thumbnails in view loaded (${thumbs})`);
  await audit(s, `${name} filmstrip`);
  await R(page, "toolPen").click();
  await audit(s, `${name} filmstrip and pen options`);
  await R(page, "toolRead").click();
  await page.locator('[data-r="strip"] a[data-n="2"]').click();
  ok(await pageNoIs(page, "2/2") && page.url().includes("page=2"), `${name}: a thumbnail opens its page`);
  await page.locator('[data-r="strip"] a[data-n="1"]').click();
  await pageNoIs(page, "1/2");
  const w1 = await R(page, "wrap").evaluate((e) => e.clientWidth);
  await R(page, "side").click();
  const w0 = await R(page, "wrap").evaluate((e) => e.clientWidth);
  ok(await R(page, "strip").isHidden() && w0 >= w1 + 80, `${name}: ▯ hides it, the page area gets the room (${w1} -> ${w0}px)`);
  // Tags
  await inkLanded(s);
  await R(page, "toolPen").click();
  await page.getByRole("button", { name: "Tags", exact: true }).click();
  const panel = page.locator('[data-testid="tag-panel"]');
  await panel.waitFor({ timeout: 3000 });
  ok(await panel.getByText("plans").count() > 0 && await panel.getByText(/Page 2: todo/).count() === 1, `${name}: Tags shows the notebook's tags and the tagged pages`);
  await audit(s, `${name} tags`, '[data-testid="tag-panel"]');
  ok(await panel.evaluate((p) => [...p.querySelectorAll("button, input")].every((e) => {
    const r = e.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit && p.contains(hit);
  })), `${name}: nothing covers the Tags panel`);
  const pb = await panel.boundingBox(), vp = page.viewportSize();
  ok(pb.x >= 0 && pb.x + pb.width <= vp.width && pb.y + pb.height <= vp.height, `${name}: the Tags panel fits the window`);
  let from = s.log.length;
  await panel.getByLabel("Add a tag to page 1").fill("e2");  // letters that are tool keys too (e = eraser, 2 = pen 2)
  await page.keyboard.press("Enter");
  let op = await waitOp(s, from, /\/tags$/);
  ok(op && op.body.page_id === "p1" && op.body.add[0] === "e2" && await pressed(page, "toolPen"), `${name}: a page tag is added, typing picks no tool`);
  await panel.getByLabel("Remove tag e2").waitFor({ timeout: 3000 });
  from = s.log.length;
  await panel.getByLabel("Remove tag plans").click();
  op = await waitOp(s, from, /\/tags$/);
  ok(op && !op.body.page_id && op.body.remove[0] === "plans", `${name}: a notebook tag is removed`);
  await page.keyboard.press("Escape");
  ok(await until(s, async () => (await panel.count()) === 0) && await pressed(page, "toolPen"), `${name}: Escape closes Tags and keeps the pen`);
  // ⋯
  const before = await canvasBox(page);
  await menu(page, "zoom");
  await page.waitForTimeout(250);
  const zoomed = await canvasBox(page);
  ok(kind === "mac" ? zoomed.width >= before.width : zoomed.width > before.width, `${name}: zoom makes the page bigger (${before.width | 0} -> ${zoomed.width | 0}px)`);
  if (kind === "mac") ok(zoomed.width <= await R(page, "wrap").evaluate((w) => w.clientWidth), `${name}: the zoomed page fits the window width`);
  await audit(s, `${name} zoomed`);
  await menu(page, "zoom");
  await page.waitForTimeout(250);
  ok(Math.abs((await canvasBox(page)).width - before.width) < 2, `${name}: zoom again returns to the normal size`);
  for (const [act, ext] of [["dl-pdf", ".pdf"], ["dl-rmdoc", ".rmdoc"]]) {
    const dl = page.waitForEvent("download", { timeout: 5000 }).catch(() => null);
    await menu(page, act);
    const d = await dl;
    ok(d && d.suggestedFilename() === "inbox" + ext, `${name}: ⋯ downloads inbox${ext}`);
  }
}
async function backFlow(s, name) {
  const { page } = s;
  await R(page, "done").click();
  ok(await until(s, async () => (await page.locator(".ink-ed").count()) === 0 && page.url().endsWith("/documents/f-nb")), `${name}: ‹ goes back to the folder (${page.url()})`);
  ok(await page.getByText("Ideas").count() > 0, `${name}: the folder lists its notebooks`);
  await open(s, "?page=1", 0, "nb-top");
  await inkLanded(s);
  const sub = (await R(page, "sub").textContent()).trim();
  ok(/^page 1 of \d+$/.test(sub), `${name}: a notebook in no folder shows just its page (${sub})`);
  await R(page, "done").click();
  ok(await until(s, async () => (await page.locator(".ink-ed").count()) === 0 && page.url().endsWith("/documents")), `${name}: ‹ goes back to My Files (${page.url()})`);
}

// 6. iPad: real touch and Pencil input
async function ipadFlow(s, name) {
  const { page } = s, cdp = await s.ctx.newCDPSession(page);
  const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const drag = async (from, to, steps = 6) => {
    await touch("touchStart", [from]);
    for (let i = 1; i <= steps; i++) await touch("touchMove", [[from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps]]);
    await touch("touchEnd", []);
    await page.waitForTimeout(450);  // two gestures, not one
  };
  const tapN = async (n) => { await touch("touchStart", Array.from({ length: n }, (_, i) => [300 + i * 70, 600])); await touch("touchEnd", []); await page.waitForTimeout(450); };
  const pen = (type, x, y) => cdp.send("Input.dispatchMouseEvent", { type, x, y, pointerType: "pen", button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, force: 0.5 });
  const penLine = async (y, during) => {
    const [x0, y0] = at(await canvasBox(page), -300, y);
    await pen("mousePressed", x0, y0);
    for (let i = 1; i <= 8; i++) { await pen("mouseMoved", x0 + i * 14, y0); if (i === 4 && during) await during(); }
    await pen("mouseReleased", x0 + 112, y0);
  };
  await open(s, "?page=1");
  await inkLanded(s);
  // the eraser was the last tool, then read: the Pencil still writes
  await R(page, "toolErase").click();
  await R(page, "toolRead").click();
  let k = saves(s).length;
  const b0 = await canvasBox(page);
  await penLine(300);  // along the tablet's stroke: an eraser would take it
  let b = await save(s, k);
  ok(b && b.body.add.length === 1 && b.body.erase.length === 0, `${name}: the Pencil writes in read, also when the eraser was the last tool (${b && JSON.stringify({ add: b.body.add.length, erase: b.body.erase })})`);
  ok(await pressed(page, "toolPen") && same(b0, await canvasBox(page)), `${name}: the pen is picked and the page did not move under it`);
  await savedDot(s);
  // a palm while writing
  k = saves(s).length;
  const u0 = undos(s).length, y0 = await R(page, "wrap").evaluate((w) => w.scrollTop);
  await penLine(1000, async () => { await touch("touchStart", [[600, 900]]); await touch("touchMove", [[610, 700]]); await touch("touchEnd", []); });
  b = await save(s, k);
  ok(b && b.body.add.length === 1 && b.body.add[0].p.length >= 21 && undos(s).length === u0 && await pageNoIs(page, "1/2")
    && await R(page, "wrap").evaluate((w) => w.scrollTop) === y0, `${name}: a palm during a stroke does nothing (${b && b.body.add[0].p.length / 3} points)`);
  await savedDot(s);
  await page.waitForTimeout(500);
  // a finger never draws; two-finger tap undoes, three redoes
  k = saves(s).length;
  const n0 = s.log.length;
  await drag([400, 700], [405, 500]);
  await page.waitForTimeout(1300);
  ok(s.log.length === n0 && await pressed(page, "toolPen"), `${name}: a finger with the pen picked draws nothing`);
  await tapN(2);
  ok(await until(s, () => undos(s).length === u0 + 1), `${name}: two-finger tap undoes`);
  await R(page, "msg").filter({ hasText: "Undone" }).waitFor({ state: "attached", timeout: 5000 });
  await tapN(3);
  b = await save(s, k);
  ok(b && b.body.add.length === 1, `${name}: three-finger tap redoes`);
  await savedDot(s);
  // swipes page, with the pen and in read
  await drag([700, 600], [250, 610]);
  ok(await pageNoIs(page, "2/2"), `${name}: a swipe left turns to page 2`);
  await R(page, "toolRead").click();
  await drag([250, 600], [700, 610]);
  ok(await pageNoIs(page, "1/2"), `${name}: a swipe right goes back, also in read`);
  await inkLanded(s);
  // a tap hides the bars, another brings them back
  const p0 = await canvasBox(page), hb = await page.locator(".ink-ed header").boundingBox();
  ok(p0.y >= hb.y + hb.height, `${name}: the page starts below the bar`);
  await tapN(1);
  ok(await page.locator(".ink-ed header").isHidden() && await R(page, "status").isHidden() && await R(page, "hist").isHidden(), `${name}: a tap leaves the page alone on screen`);
  const pb = await canvasBox(page);
  ok(Math.abs(pb.width - p0.width) < 1, `${name}: hiding the bars does not resize the page`);
  await page.screenshot({ path: `${out}/${name}-bare.png` });
  await tapN(1);
  ok(await page.locator(".ink-ed header").isVisible(), `${name}: another tap brings the bars back`);
  ok(same(p0, await canvasBox(page), 1.5), `${name}: and the page is where it was (${show(p0)} -> ${show(await canvasBox(page))})`);
  // pinch, then one finger scrolls
  await touch("touchStart", [[350, 600], [450, 600]]);
  for (let i = 1; i <= 8; i++) { await touch("touchMove", [[350 - i * 12, 600], [450 + i * 12, 600]]); await page.waitForTimeout(30); }
  await touch("touchEnd", []);
  await page.waitForTimeout(500);
  const z = await canvasBox(page);
  ok(z.width > p0.width * 1.4, `${name}: a pinch zooms in (${p0.width | 0} -> ${z.width | 0}px)`);
  await audit(s, `${name} pinched`);
  await page.waitForTimeout(400);
  const t0 = await R(page, "wrap").evaluate((w) => [w.scrollLeft, w.scrollTop]);
  await drag([400, 800], [300, 500]);
  const t1 = await R(page, "wrap").evaluate((w) => [w.scrollLeft, w.scrollTop]);
  ok(t1[1] - t0[1] > 200 && t1[0] - t0[0] > 60 && await pageNoIs(page, "1/2"), `${name}: one finger scrolls the zoomed page (${t0.map(Math.round)} -> ${t1.map(Math.round)})`);
  await touch("touchStart", [[250, 600], [650, 600]]);
  for (let i = 1; i <= 8; i++) { await touch("touchMove", [[250 + i * 22, 600], [650 - i * 22, 600]]); await page.waitForTimeout(30); }
  await touch("touchEnd", []);
  await page.waitForTimeout(500);
  ok(Math.abs((await canvasBox(page)).width - p0.width) < 2, `${name}: pinched back to the page width`);
  // ☑ and T with a finger
  await R(page, "check").click();
  k = saves(s).length;
  let q = at(await canvasBox(page), -600, 404);
  await touch("touchStart", [q]); await touch("touchEnd", []);
  b = await save(s, k);
  ok(b && b.body.add.length === 2, `${name}: ☑ with a finger tap puts an X`);
  await savedDot(s);
  q = at(await canvasBox(page), -400, 404);
  await drag(q, [q[0] + 300, q[1] + 4]);
  b = await save(s, k + 1);
  ok(b && b.body.add.length === 1 && await pageNoIs(page, "1/2"), `${name}: ☑ with a finger swipe strikes the task, no page turn`);
  await savedDot(s);
  await R(page, "toolText").click();
  q = at(await canvasBox(page), -400, 1100);
  await touch("touchStart", [q]); await touch("touchEnd", []);
  ok(await until(s, () => R(page, "textBox").isVisible(), 2000), `${name}: T with a finger tap opens the text field`);
  await page.keyboard.type("call Sam");
  q = at(await canvasBox(page), 200, 1400);  // done: a tap elsewhere, which opens no second box
  await touch("touchStart", [q]); await touch("touchEnd", []);
  ok(await until(s, () => R(page, "textBox").isHidden(), 2000), `${name}: a tap outside finishes the text`);
  b = await save(s, k + 2);
  ok(b && b.body.texts.length === 1, `${name}: and saves the typed ink`);
  await savedDot(s);
  await cdp.detach();
}

// 6b. a page added and removed while nothing new gets through from the server (Mike, 2026-12-28, on a slow
// link): the other pages keep their thumbnails and the page shown its picture, under the new numbers
async function steadyPages(s, name) {
  const { page, ctl } = s;
  await goPage(s, 1);
  const pics = () => page.evaluate(() => [...document.querySelectorAll('.ink-ed [data-r="strip"] a')].map((a) => (a.querySelector("img").naturalWidth ? 1 : 0)).join(""));
  const strip = await page.locator('[data-r="strip"]').isVisible();
  if (strip) ok(await until(s, async () => await pics() === "11"), `${name}: both thumbnails show`);
  for (const k of [1, 2, 3, "pdf", "thumbs"]) ctl.hold[k] = gate();
  const asked = ctl.pdfs.length;
  await menu(page, "add-after");
  ok(await pageNoIs(page, "2/3"), `${name}: nothing arrives: page 2 of 3 all the same`);
  if (strip) ok(await pics() === "101", `${name}: nothing arrives: the old pages keep their thumbnails (${await pics()})`);
  ctl.hold[2].open(); ctl.hold[2] = gate();  // adding ends once the new page's ink is here
  await page.locator('[data-r="ptoast"]').filter({ hasText: "New page 2" }).waitFor({ timeout: 5000 });
  await page.locator('[data-r="ptoastUndo"]').click();
  ok(await pageNoIs(page, "2/2"), `${name}: nothing arrives: page removed, 2 of 2`);
  if (strip) ok(await pics() === "11", `${name}: nothing arrives: both thumbnails still there`);
  // its picture, or its strokes from this browser's copy
  ok(await until(s, async () => await isImage(page) || await dark(page, -350, 300) < 100), `${name}: nothing arrives: the page shows, not a blank one`);
  await page.screenshot({ path: `${out}/${name}-steady.png` });
  ok(ctl.pdfs.length > asked && ctl.pdfs.slice(asked).every((x) => x === "bytes=0-65535"), `${name}: the PDF is never asked for whole (${ctl.pdfs.slice(asked)})`);
  for (const k of Object.keys(ctl.hold)) release(s, k);
  ok(await until(s, async () => !(await isImage(page))), `${name}: then its ink`);
  if (strip) ok(await until(s, async () => await pics() === "11"), `${name}: and every thumbnail`);
}

// 6a. T on a PDF's ruled lines: a row as high as theirs, letters on the line, wrapped where they end; Enter = new line
async function linesFlow(s, name, kind) {
  const { page } = s, sh = SHAPES[SHAPES.length - 1], box = R(page, "textBox");
  await goPage(s, SHAPES.length);
  await inkLanded(s);
  await until(s, async () => (await R(page, "saved").count()) > 0);
  await page.waitForTimeout(600);  // its picture
  await R(page, "toolText").click();
  const c = await canvasBox(page), px = c.width / sh.w, tap = (x, y) => { const p = pdfAt(c, sh, x, y); return kind === "ipad" ? page.touchscreen.tap(...p) : page.mouse.click(...p); };
  const k = saves(s).length;
  await tap(430, 213);  // between the lines at 200 and 220
  await box.waitFor({ timeout: 3000 });
  let b = await box.boundingBox();
  ok(Math.abs(b.height - NOTES.pitch * px) < 1.5, `${name}: ruled PDF: the text box is one line high (${b.height.toFixed(1)}, line ${(NOTES.pitch * px).toFixed(1)})`);
  ok(Math.abs(b.x + b.width - (c.x + NOTES.x1 * px)) < 3, `${name}: ruled PDF: it ends where the lines end (${(b.x + b.width - c.x - NOTES.x1 * px).toFixed(1)} px off)`);
  const line = c.y + 220 * px;
  ok(b.y > line - NOTES.pitch * px && b.y < line && b.y + b.height > line - 2 && b.y + b.height < line + NOTES.pitch * px * 0.6, `${name}: ruled PDF: it stands on the line under the tap`);
  const text = "gold may recover by the summer";
  await page.keyboard.type(text);
  const grown = await box.boundingBox(), rows = Math.round(grown.height / b.height);
  ok(rows >= 2 && Math.abs(grown.height - rows * NOTES.pitch * px) < 2 && Math.abs(grown.width - b.width) < 1, `${name}: ruled PDF: long text wraps, each row one line (${rows} rows)`);
  await page.keyboard.press("Enter");
  await page.keyboard.type("ask Sam");
  b = await box.boundingBox();
  ok(await box.isVisible() && Math.round(b.height / (NOTES.pitch * px)) === rows + 1, `${name}: ruled PDF: Enter starts a new line`);
  await page.screenshot({ path: `${out}/${name}-text-lines.png` });
  await tap(200, 600);
  ok(await until(s, () => box.isHidden(), 2000), `${name}: ruled PDF: a tap outside finishes it and opens no other box`);
  await page.screenshot({ path: `${out}/${name}-text-lines-done.png` });
  const r = await save(s, k), t = r && r.body.texts[0];
  ok(t && t.s === text + "\nask Sam", `${name}: ruled PDF: saved with its new line (${JSON.stringify(t && t.s)})`);
  ok(t && Math.abs(t.pitch - NOTES.pitch * U) < 1 && Math.abs(t.y - (220 * U - 3)) < 4 && Math.abs(t.right - inkX(sh, NOTES.x1)) < 6 && t.x >= inkX(sh, NOTES.x0),
    `${name}: ruled PDF: on the lines' own spacing and edge (${JSON.stringify(t && { y: t.y, pitch: t.pitch, right: t.right })})`);
  await savedDot(s);
  // near the page's edge, beside the lines: the text moves in so that it fits
  await tap(600, 60);
  await box.waitFor({ timeout: 3000 });
  b = await box.boundingBox();
  ok(b.x + b.width <= c.x + c.width && b.width > 60, `${name}: ruled PDF: at the page's edge the box stays on the page`);
  await page.keyboard.press("Escape");
  ok(await box.isHidden() && saves(s).length === k + 1, `${name}: ruled PDF: an empty box leaves nothing`);
  await goPage(s, 3);
  await inkLanded(s);
}

// 6a2. the highlighter on printed words: whole words, over lines, erased and undone; freehand beside text or
// when switched off
async function snapFlow(s, name, kind) {
  const { page, ctl } = s, last = SHAPES.length, sh = SHAPES[last - 1];
  const at = (x, y) => canvasBox(page).then((c) => pdfAt(c, sh, x, y));
  const step = async (pt) => (await canvasBox(page)).width / sh.w * pt / 8;  // a stroke of pt points, in 8 steps
  const yellow = async (x, y) => page.evaluate(([x, y, w]) => {
    const c = document.querySelector('.ink-ed [data-r="base"]'), k = c.width / w, d = c.getContext("2d").getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data;
    return d[0] > 240 && d[1] > 225 && d[2] < 225; }, [x, y, sh.w]);
  const near = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 0.6);
  const band = (l, i, j) => { const { y, h, w } = PRINT_LINES[l]; return [w[i][0] - h / 6, y, w[j][1] - w[i][0] + h / 3, h]; };
  await goPage(s, last);
  await inkLanded(s);
  await R(page, "hl").click();
  ok(await until(s, () => ctl.texts > 0), `${name}: highlighter: the page's words are asked for once it is picked`);
  const sn = R(page, "optsSnap");
  ok(await sn.isVisible() && await sn.getAttribute("aria-pressed") === "true", `${name}: highlighter: its pill has Snap to text, on`);
  ok(await sn.evaluate((b) => { const r = document.createRange(); r.selectNodeContents(b); const t = r.getBoundingClientRect(), o = b.getBoundingClientRect(), p = b.parentElement.getBoundingClientRect(); return t.left >= o.left + 4 && t.right <= o.right - 4 && o.right <= p.right; }),
    `${name}: highlighter: the label fits its button, the button its pill`);
  await audit(s, `${name} highlighter on a PDF`);
  await page.waitForTimeout(150);
  let k = saves(s).length;
  await pdfPen(s, kind, await at(80, 297), await step(40), await step(4));  // from inside "Gold" to inside "may", not level
  let r = await save(s, k), a = (r && r.body.add) || [];
  ok(r && r.status === 200 && a.length === 1 && a[0].t === "highlighter" && a[0].g && a[0].g.s === "Gold may" && a[0].g.i === 0, `${name}: highlighter: snaps to whole words (${JSON.stringify(a.map((x) => x.g))})`);
  ok(a[0] && a[0].g && near(a[0].g.r, band(0, 0, 1)), `${name}: highlighter: the band the tablet would draw`);
  ok(await yellow(75, 290.5) && !(await yellow(75, 304.5)) && !(await yellow(300, 295)), `${name}: highlighter: the words are yellow, not what is beside them`);
  await savedDot(s);
  k = saves(s).length;
  await pdfPen(s, kind, await at(100, 297), await step(-15), await step(32));  // from "may" down two lines, to "and"
  r = await save(s, k); a = (r && r.body.add) || [];
  ok(JSON.stringify(a.map((x) => x.g && x.g.s)) === JSON.stringify(["recover soon", "said the bank on Friday", "and"]),
    `${name}: highlighter: dragged down it takes the lines between, a piece each, "may" not twice (${JSON.stringify(a.map((x) => x.g && x.g.s))})`);
  await savedDot(s);
  await page.screenshot({ path: `${out}/${name}-snap.png` });
  const strokes = () => ctl.ink[last - 1].strokes.length, n1 = strokes();
  await R(page, "undo").click();
  ok(await until(s, () => strokes() === n1 - a.length), `${name}: highlighter: one undo takes all its lines back`);
  await savedDot(s);
  k = saves(s).length;
  await R(page, "toolErase").click();
  await pdfPen(s, kind, await at(80, 297), await step(8));
  r = await save(s, k);
  ok(r && r.body.erase.length === 1 && await until(s, async () => !(await yellow(75, 290.5))), `${name}: highlighter: the eraser removes the highlighted words`);
  await savedDot(s);
  await R(page, "hl").click();
  k = saves(s).length;
  await pdfPen(s, kind, await at(100, 500), await step(100));  // nothing printed there
  r = await save(s, k);
  ok(r && r.body.add.length === 1 && !r.body.add[0].g && r.body.add[0].p.length > 6, `${name}: highlighter: beside the text it draws freehand`);
  await savedDot(s);
  await sn.click();
  ok(await sn.getAttribute("aria-pressed") === "false", `${name}: highlighter: Snap to text can be switched off`);
  k = saves(s).length;
  await pdfPen(s, kind, await at(80, 313), await step(60));
  r = await save(s, k);
  ok(r && r.body.add.length === 1 && !r.body.add[0].g, `${name}: highlighter: then it draws freehand on the text too`);
  await savedDot(s);
  await sn.click();
  await goPage(s, 3);
  await inkLanded(s);
}

// 6b. Version history: list, picture, Restore, Undo; Close, Escape and the browser's Back close it
async function historyFlow(s, name) {
  const { page, ctl } = s;
  const hist = R(page, "history"), item = (v) => hist.locator(`[data-version="${v}"]`);
  await goPage(s, 1);
  await inkLanded(s);
  const inkAt = () => page.evaluate(() => {  // dark pixels where only the old version has a stroke
    const c = document.querySelector('.ink-ed [data-r="base"]'), k = c.width / 1404, d = c.getContext("2d").getImageData(200 * k, 1190 * k, 300 * k, 20 * k).data;
    let m = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128 && d[i] < 90) m++; return m; });
  ok(await inkAt() === 0, `${name}: the old stroke is not on the page before`);
  const url0 = page.url(), u0 = undos(s).length;
  await menu(page, "history");
  await item(OLD).waitFor({ timeout: 5000 });
  ok(await hist.locator(".ie-ver").count() === 3 && /^Now/.test(await hist.locator(".ie-ver").first().innerText()), `${name}: history lists the page now and two versions`);
  ok(/Yesterday, .*before 40 strokes were erased/s.test(await item(OLD).innerText()), `${name}: the entry says when, and that 40 strokes went after it (${JSON.stringify(await item(OLD).innerText())})`);
  ok(/Oct [12], .*\+14 strokes/s.test(await item(OLDER).innerText()), `${name}: an older one its date and what was added`);
  ok(await until(s, async () => R(page, "histImg").isVisible()) && ctl.shots.includes(OLD), `${name}: the newest earlier version's picture shows`);
  const [img, shot] = [await R(page, "histImg").boundingBox(), await R(page, "histShot").boundingBox()];
  ok(img.height > 200 && img.y >= shot.y - 1 && img.y + img.height <= shot.y + shot.height + 1 && img.width <= shot.width + 1 && Math.abs(img.width / img.height - 0.75) < 0.02,
    `${name}: the whole page is in the picture, not squeezed (${Math.round(img.width)}x${Math.round(img.height)} in ${Math.round(shot.width)}x${Math.round(shot.height)})`);
  await audit(s, `${name} history`, '[data-r="history"]');
  await page.screenshot({ path: `${out}/${name}-history.png` });
  await item(OLDER).click();
  ok(await until(s, async () => ctl.shots.includes(OLDER)) && await item(OLDER).getAttribute("aria-selected") === "true", `${name}: a tap shows another version`);
  await hist.locator(".ie-ver").first().click();
  ok(await R(page, "histRestore").isHidden(), `${name}: nothing to restore on Now`);
  // three ways out; none leaves the page
  await R(page, "histClose").click();
  ok(await until(s, async () => hist.isHidden()) && page.url() === url0, `${name}: Close closes it`);
  await menu(page, "history"); await item(OLD).waitFor({ timeout: 5000 });
  await page.keyboard.press("Escape");
  ok(await until(s, async () => hist.isHidden()), `${name}: Escape closes it`);
  await page.waitForTimeout(200);
  await menu(page, "history"); await item(OLD).waitFor({ timeout: 5000 });
  await page.goBack();
  ok(await until(s, async () => hist.isHidden()) && page.url() === url0 && await page.locator(".ink-ed").count() === 1 && await R(page, "scrim").isHidden(), `${name}: Back closes it and stays on the page`);
  await menu(page, "removed"); await R(page, "removedClose").waitFor();
  await page.goBack();
  ok(await until(s, async () => R(page, "removed").isHidden()) && page.url() === url0, `${name}: Back closes Removed pages too`);
  // a restore
  const base = ctl.hash();
  let from = s.log.length;
  await menu(page, "history"); await item(OLD).waitFor({ timeout: 5000 });
  await R(page, "histRestore").click();
  let op = await waitOp(s, from, /\/restore-version$/);
  ok(op && op.path.includes("/pages/1/") && op.body.version === OLD && op.body.base_hash === base, `${name}: Restore sends that version and the page it replaces`);
  ok(await until(s, async () => (await inkAt()) > 20) && await hist.isHidden(), `${name}: the old stroke is back on the page`);
  await page.locator('[data-r="ptoast"]').filter({ hasText: "Restored the page from Yesterday" }).waitFor({ timeout: 5000 });
  await page.screenshot({ path: `${out}/${name}-restored.png` });
  await page.locator('[data-r="ptoastUndo"]').click();
  ok(await until(s, async () => (await inkAt()) === 0) && undos(s).length === u0 + 1, `${name}: the toast's Undo takes it back`);
  // the undo button does too, and what is written after a restore is saved onto it
  await menu(page, "history"); await item(OLD).waitFor({ timeout: 5000 });
  await R(page, "histRestore").click();
  await until(s, async () => (await inkAt()) > 20);
  let k = saves(s).length;
  await R(page, "toolPen").click();
  await drawLine(page, 700);
  const sv = await save(s, k);
  ok(sv && sv.status === 200 && sv.body.base_hash === OLD, `${name}: writing goes on from the restored version`);
  await savedDot(s);
  await R(page, "undo").click();
  await until(s, async () => undos(s).length === u0 + 2);
  await savedDot(s).catch(() => {});
  await until(s, async () => R(page, "undo").isEnabled());
  await R(page, "undo").click();
  ok(await until(s, async () => undos(s).length === u0 + 3 && (await inkAt()) === 0), `${name}: the undo button undoes the stroke, then the restore`);
  // the tablet wrote meanwhile: nothing is overwritten, and it says so
  await menu(page, "history"); await item(OLD).waitFor({ timeout: 5000 });
  ctl.conflict = true; const e0 = s.errors.length;
  await R(page, "histRestore").click();
  await page.locator(".ink-ed").getByText("Not restored: the page changed").first().waitFor({ timeout: 5000 });
  s.errors.splice(e0, s.errors.length, ...s.errors.slice(e0).filter((e) => !/409|restore-version/.test(e)));  // the refusal was asked for
  ok(await inkAt() === 0, `${name}: a refused restore changes nothing`);
  ctl.noHistory = true;
  await menu(page, "history");
  await hist.getByText("No earlier version with a big change").waitFor({ timeout: 5000 });
  ok(true, `${name}: a page without earlier versions says so`);
  await R(page, "histClose").click();
  ctl.noHistory = false;
  await until(s, async () => hist.isHidden());
}

// 7. pages: add (+ Undo), remove with/without asking, Removed pages -> Restore
async function pagesFlow(s, name, mac) {
  const { page } = s;
  await goPage(s, 1);
  ok(await page.locator('[data-r="pageBtn"]').isVisible(), `${name}: Page menu button shown`);
  let from = s.log.length;
  await menu(page, "add-after");
  let op = await waitOp(s, from, /\/insert$/);
  ok(op && op.body.page_id === "p1" && op.body.where === "after", `${name}: Add page after → insert after p1 (${JSON.stringify(op && op.body)})`);
  ok(await pageNoIs(page, "2/3"), `${name}: jumped to the new page 2 of 3`);
  await page.locator('[data-r="ptoast"]').filter({ hasText: "New page 2" }).waitFor({ timeout: 5000 });
  await page.screenshot({ path: `${out}/${name}-added.png` });
  from = s.log.length;
  await page.locator('[data-r="ptoastUndo"]').click();
  op = await waitOp(s, from, /\/remove$/);
  ok(op && op.path.includes("/pages/2/remove") && /^new/.test(op.body.page_id), `${name}: toast Undo removes the new page`);
  ok(await page.locator('[data-r="dialog"]').isHidden(), `${name}: a blank page goes without asking`);
  ok(await pageNoIs(page, "2/2"), `${name}: back to 2 pages`);
  // remove page 1, which has ink: asks first
  await page.locator('[data-r="prev"], [data-r="back"]').locator("visible=true").first().click();
  ok(await pageNoIs(page, "1/2"), `${name}: on page 1`);
  from = s.log.length;
  await page.locator('[data-r="pageBtn"]').click();
  const rm = page.locator('[data-r="menu"] [data-act="remove"]');
  await rm.hover();
  // the Remove row stays readable while hovered (red text on a red row shipped once, 2026-12-22)
  const look = await rm.evaluate((b) => { const c = getComputedStyle(b); return { fg: c.color, bg: c.backgroundColor, text: b.innerText }; });
  const rgb = (v) => (v.match(/[\d.]+/g) || []).map(Number);
  const [fr, fg, fb] = rgb(look.fg), [br, bg, bb, ba = 1] = rgb(look.bg);
  ok(/Remove/.test(look.text) && (ba < 0.3 || Math.abs(fr - br) + Math.abs(fg - bg) + Math.abs(fb - bb) > 200),
    `${name}: Remove row readable on hover (${look.fg} on ${look.bg})`);
  await audit(s, `${name} page menu`, '[data-r="menu"]');
  await rm.click();
  await page.locator('[data-r="dialog"]').filter({ hasText: "2 strokes" }).waitFor({ timeout: 5000 });
  ok(s.log.length === from, `${name}: nothing removed before confirming`);
  await audit(s, `${name} confirm`, '[data-r="dialog"]');
  ok(await page.evaluate(() => { const o = document.querySelector('.ink-ed [data-r="opts"]'), b = o.getBoundingClientRect();
    return !b.width || !o.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)); }), `${name}: the options pill is behind the open dialog`);
  await page.locator('[data-r="dlgOk"]').click();
  op = await waitOp(s, from, /\/remove$/);
  ok(op && op.body.page_id === "p1", `${name}: Remove → remove p1`);
  await page.locator('[data-r="ptoast"]').filter({ hasText: "Page 1 removed" }).waitFor({ timeout: 5000 });
  ok(await pageNoIs(page, "1/1"), `${name}: one page left (old page 2) after removing`);
  // Removed pages -> Restore puts p1 back as page 1
  await menu(page, "removed");
  const row = page.locator('[data-r="removed"] .ie-rm').filter({ hasText: "Was page 1" });
  await row.waitFor({ timeout: 5000 });
  await audit(s, `${name} removed pages`, '[data-r="removed"]');
  from = s.log.length;
  await row.getByText("Restore").click();
  op = await waitOp(s, from, /\/restore$/);
  ok(op && op.body.page_id === "p1", `${name}: Restore → restore p1`);
  ok(await pageNoIs(page, "1/2"), `${name}: page 1 is back (1 of 2)`);
  if (!mac) return;
  // Mac: the + between thumbnails 1 and 2, and a thumbnail's right-click menu
  from = s.log.length;
  const slot = page.locator('[data-r="strip"] [data-slot="2before"]');
  await slot.hover(); await slot.click();
  op = await waitOp(s, from, /\/insert$/);
  ok(op && op.path.includes("/pages/2/insert") && op.body.where === "before", `${name}: + between thumbnails inserts before page 2`);
  ok(await pageNoIs(page, "2/3"), `${name}: on the new page 2 of 3`);
  from = s.log.length;
  await page.locator('[data-r="strip"] a[data-n="3"]').click({ button: "right" });
  await page.locator('[data-r="menu"] [data-act="add-before"]').click();
  op = await waitOp(s, from, /\/insert$/);
  ok(op && op.path.includes("/pages/3/insert") && op.body.where === "before", `${name}: thumbnail menu → Add page before 3`);
  ok(await pageNoIs(page, "3/4"), `${name}: 4 pages, on the new page 3`);
  ok(await page.locator('[data-r="strip"] a').count() === 4, `${name}: filmstrip rebuilt with 4 pages`);
  // thumbnail menu readable too
  await page.locator('[data-r="strip"] a[data-n="1"]').click({ button: "right" });
  await audit(s, `${name} thumbnail menu`, '[data-r="menu"]');
  await page.keyboard.press("Escape");
  // shift-click thumbnails 1..3, then remove them together; one Undo brings all three back
  await page.locator('[data-r="strip"] a[data-n="1"]').click();
  await pageNoIs(page, "1/4");
  await page.locator('[data-r="strip"] a[data-n="3"]').click({ modifiers: ["Shift"] });
  ok(await page.locator('[data-r="strip"] a.sel').count() === 3, `${name}: shift-click selects pages 1-3`);
  await page.locator('[data-r="selbar"]').filter({ hasText: "3 pages selected" }).waitFor({ timeout: 3000 });
  await audit(s, `${name} selection bar`, '[data-r="selbar"]');
  ok(await page.locator('[data-r="ptoast"]').isHidden(), `${name}: the selection bar replaces an old toast (no overlap)`);
  await page.locator('[data-r="strip"] a[data-n="4"]').click({ modifiers: ["Meta"] });
  ok(await page.locator('[data-r="strip"] a.sel').count() === 4, `${name}: ⌘-click adds page 4`);
  await page.locator('[data-r="strip"] a[data-n="4"]').click({ modifiers: ["Meta"] });
  ok(await page.locator('[data-r="strip"] a.sel').count() === 3, `${name}: ⌘-click again drops it`);
  from = s.log.length;
  await page.locator('[data-r="selRemove"]').click();
  await page.locator('[data-r="dialog"]').filter({ hasText: "Remove 3 pages?" }).waitFor({ timeout: 5000 });
  await page.locator('[data-r="dlgOk"]').click();
  for (let i = 0; i < 60 && s.log.slice(from).filter((x) => /\/remove$/.test(x.path)).length < 3; i++) await page.waitForTimeout(100);
  const rms = s.log.slice(from).filter((x) => /\/remove$/.test(x.path)).map((x) => x.path.match(/pages\/(\d+)/)[1]);
  ok(rms.join(",") === "3,2,1", `${name}: removes pages 3, 2, 1 in that order (${rms})`);
  ok(await pageNoIs(page, "1/1"), `${name}: one page left`);
  await page.locator('[data-r="ptoast"]').filter({ hasText: "3 pages removed" }).waitFor({ timeout: 5000 });
  from = s.log.length;
  await page.locator('[data-r="ptoastUndo"]').click();
  for (let i = 0; i < 60 && s.log.slice(from).filter((x) => /\/restore$/.test(x.path)).length < 3; i++) await page.waitForTimeout(100);
  ok(s.log.slice(from).filter((x) => /\/restore$/.test(x.path)).length === 3, `${name}: Undo restores all three`);
  ok(await pageNoIs(page, "/4"), `${name}: 4 pages again`);
  ok(await page.locator('[data-r="selbar"]').isHidden(), `${name}: selection cleared`);
}

// The connection home drops (2026-12-27): a page whose ink does not load ends in a clear message with
// Retry, not "Loading…" forever. A failed background poll shows no error banner.
async function netFlow(s, name) {
  const { page } = s;
  const [cur, count] = (await R(page, "pageNo").textContent()).split("/").map(Number);
  const dir = cur < count ? "next" : "prev", to = cur < count ? cur + 1 : cur - 1;
  // in a browser that has not seen the page yet (else its saved copy shows, and no banner)
  const here = page.url();
  s.ctl.fail[to] = 99;
  await page.goto(`${base}/robots.txt`); await forget(s);
  await page.goto(here);
  await inkLanded(s);
  const btn = R(page, dir);  // the phone pages with the arrows by the title (back/fwd)
  await ((await btn.isVisible()) ? btn : R(page, dir === "next" ? "fwd" : "back")).click();
  const msg = R(page, "banner").filter({ hasText: new RegExp(`Page ${to} ink did not load`) });
  ok(await msg.waitFor({ timeout: 5000 }).then(() => true, () => false), `${name}: a dropped load says so (${await R(page, "banner").innerText().catch(() => "")})`);
  ok(await pageNoIs(page, `${to}/${count}`) && await until(s, () => isImage(page)), `${name}: page ${to} shows its image meanwhile`);
  await audit(s, name + " load failed");
  s.ctl.fail[to] = 0;
  await R(page, "retry").click();
  ok(await inkLanded(s) && await R(page, "banner").isHidden(), `${name}: Retry loads the ink and clears the message`);
}
async function passcodePollCheck(s, name) {
  const { page } = s;
  await page.route("**/ui/api/passcode/resets", (r) => r.abort("internetdisconnected"), { times: 1 });
  await page.waitForTimeout(5600);  // one poll round fails
  ok(await page.locator(".alert-danger").count() === 0 && await page.getByText("Failed to fetch").count() === 0,
    `${name}: a failed background poll shows no "Failed to fetch" banner`);
}

// the phone reads in the full-screen reader, which opens on the page alone
async function showBars(page) {
  const r = page.locator('[data-testid="mobile-reader"]');
  if (!(await r.count()) || (await r.getAttribute("data-bars")) === "shown") return;
  await page.locator('[data-testid="page-area"]').click();
  await page.locator('[data-bars="shown"]').waitFor({ timeout: 3000 });
}

async function readerFlow(s, name) {
  const { page } = s;
  const reader = page.locator('[data-testid="mobile-reader"]');
  await page.locator(".react-pdf__Page canvas").first().waitFor({ timeout: 15000 });
  ok(await reader.count() === 1 && await page.locator(".ink-ed").count() === 0, `${name}: the clean full-screen reader`);
  ok(await reader.getAttribute("data-bars") === "hidden" && await page.locator('[data-testid="reader-top"]').count() === 0,
    `${name}: reader opens on the page alone, no bars`);
  const vw = page.viewportSize();
  await page.waitForTimeout(500);
  const frame = page.locator('[data-testid="page-area"] > div').first();
  const pg = await frame.boundingBox();
  ok(pg && (pg.height > vw.height * 0.9 || pg.width > vw.width * 0.9), `${name}: the page fills the screen (${pg && Math.round(pg.width)}x${pg && Math.round(pg.height)} in ${vw.width}x${vw.height})`);
  await page.screenshot({ path: `${out}/${name}_reader_clean.png` });
  await page.locator('[data-testid="page-area"]').click();
  await page.locator('[data-bars="shown"]').waitFor({ timeout: 3000 });
  const pg2 = await frame.boundingBox();
  ok(pg2 && Math.abs(pg2.y - pg.y) < 1 && Math.abs(pg2.width - pg.width) < 1, `${name}: showing the bars does not move or resize the page`);
  ok(await page.getByLabel("Write on this page").isVisible(), `${name}: a tap shows the bars with Write`);
  await page.screenshot({ path: `${out}/${name}_reader_bars.png` });
  await audit(s, name + " reader bars", '[data-testid="reader-top"]');
  const t0 = Date.now();
  await page.locator('[data-bars="hidden"]').waitFor({ timeout: 8000 });
  ok(Date.now() - t0 > 2500, `${name}: the bars hide by themselves after a few seconds (${Date.now() - t0} ms)`);
  await showBars(page);
}

// PDFs and notebooks outside inbox/Work: the plain viewer, nothing to write with
async function readOnlyFlow(s, name) {
  const { page } = s;
  for (const [id, what] of [["pdf-ai", "a PDF"], ["nb-ideas", "Notebooks / Ideas"]]) {
    await page.goto(`${base}/documents/${id}?page=1&edit=1`);
    await page.locator(".react-pdf__Page canvas").first().waitFor({ timeout: 15000 });
    await showBars(page);
    ok(await page.locator(".ink-ed").count() === 0 && await page.getByLabel("Write on this page").count() === 0 && await page.locator('[data-r="toolPen"]').count() === 0,
      `${name}: ${what} opens in the plain viewer, no tools`);
  }
}

// --- PDFs ---------------------------------------------------------------------------------------
// a point of page shape sh (PDF points as seen) on screen
const pdfAt = (b, sh, x, y) => [b.x + x * b.width / sh.w, b.y + y * b.width / sh.w];
// the middle of the printed square of this colour, found by looking at the canvas; null when it is not there
const findMark = (page, colour) => page.evaluate((colour) => {
  const c = document.querySelector('[data-r="base"]'), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  let k = 0, sx = 0, sy = 0;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
    const i = (y * c.width + x) * 4, [r, g, b] = [d[i], d[i + 1], d[i + 2]];
    if (colour === "red" ? r > 200 && g < 60 && b < 60 : b > 200 && r < 60 && g < 60) { k++; sx += x; sy += y; }
  }
  const q = c.getBoundingClientRect();
  return k < 20 ? null : [q.left + (sx / k + 0.5) * q.width / c.width, q.top + (sy / k + 0.5) * q.height / c.height];
}, colour);
// the darkest pixel within 3 points of a point of the page
const pdfDark = (page, sh, x, y) => page.evaluate(([x, y, w]) => {
  const c = document.querySelector('[data-r="base"]'), k = c.width / w, d = Math.ceil(3 * k);
  const px = c.getContext("2d").getImageData(Math.round(x * k) - d, Math.round(y * k) - d, 2 * d + 1, 2 * d + 1).data;
  let v = 255;
  for (let i = 0; i < px.length; i += 4) v = Math.min(v, 255 + (px[i + 3] / 255) * ((px[i] + px[i + 1] + px[i + 2]) / 3 - 255));
  return v;
}, [x, y, sh.w]);
// 112 px to the right from a point on screen: the mouse, or the Pencil on the iPad
async function pdfPen(s, kind, [x, y], dx = 14, dy = 0) {
  const { page } = s;
  if (kind !== "ipad") {
    await page.mouse.move(x, y); await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(x + i * dx, y + i * dy);
    await page.mouse.up();
    return;
  }
  s.cdp = s.cdp || await s.ctx.newCDPSession(page);
  const pen = (type, x, y) => s.cdp.send("Input.dispatchMouseEvent", { type, x, y, pointerType: "pen", button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, force: 0.5 });
  await pen("mousePressed", x, y);
  for (let i = 1; i <= 8; i++) await pen("mouseMoved", x + i * dx, y + i * dy);
  await pen("mouseReleased", x + 8 * dx, y + 8 * dy);
}
const redMark = (page) => findMark(page, "red");

async function pdfFlow(s, name, kind) {
  const { page, ctl } = s, sh = SHAPES[0];
  // never opened on the tablet: the plain reader, and why
  await page.goto(`${base}/documents/pdf-new?page=1`);
  ok(await page.getByText("Open this PDF on the tablet once first.").first().waitFor({ timeout: 8000 }).then(() => true, () => false) && await page.locator(".ink-ed").count() === 0,
    `${name}: a PDF not yet opened on the tablet says so and stays read-only`);

  // 0. an inserted page: how big it is comes with its ink, so nothing is written at a wrong size before
  { const at = SHAPES.length - 1, shp = SHAPES[at - 1];
    ctl.hold[at] = gate();
    await page.goto(`${base}/documents/pdf-ink?page=${at}`);
    await page.locator(".ink-ed.unified").waitFor({ timeout: 15000 });
    await until(s, () => redMark(page), 8000);
    await R(page, "toolPen").click();
    await page.waitForTimeout(200);
    let k = saves(s).length;
    const p = pdfAt(await canvasBox(page), shp, 100, 200);
    await pdfPen(s, kind, p);
    ok(/still loading/.test(await R(page, "msg").textContent()), `${name}: inserted PDF page: a pen before its size is known is told to wait`);
    release(s, at);
    await inkLanded(s);
    await pdfPen(s, kind, p);
    const r = await save(s, k), q = r && r.body.add[0].p;
    ok(r && r.status === 200 && r.body.add.length === 1 && Math.hypot(q[0] - inkX(shp, 100), q[1] - 200 * U) < 5, `${name}: inserted PDF page: then the pen writes, in the right place`);
    await savedDot(s);
  }

  // 1. the PDF page at once; a stroke before the ink lands
  ctl.hold[1] = gate();
  await page.goto(`${base}/documents/pdf-ink?page=1`);
  await page.locator(".ink-ed.unified").waitFor({ timeout: 15000 });
  ok(await until(s, () => redMark(page), 8000), `${name}: a writable PDF opens in the one-screen view with its page`);
  const only = async () => await R(page, "check").isHidden() && await page.locator('.ink-ed [data-slot]').count() === 0
    && await page.locator('[data-r="menu"] [data-act="insertAfter"]:visible, [data-r="menu"] [data-act="remove"]:visible').count() === 0;
  ok(await only(), `${name}: no ☑ and no page adds or removes on a PDF`);
  ok(await page.locator(".ie-tagbtn").isVisible(), `${name}: Tags is there`);
  await R(page, "toolPen").click();
  await page.waitForTimeout(200);
  let b = await canvasBox(page), k = saves(s).length;
  await pdfPen(s, kind, pdfAt(b, sh, 150, 300));
  await page.waitForTimeout(1500);
  ok(await pdfDark(page, sh, 155, 300) < 80 && saves(s).length === k, `${name}: PDF: a stroke before the ink lands is on the page, not sent`);
  const baked = await pdfDark(page, sh, 180, BAKED.y), m0 = await redMark(page);
  release(s, 1);
  let r = await save(s, k);
  ok(r && r.status === 200 && r.body.base_hash === "a".repeat(64) && r.body.add.length === 1, `${name}: PDF: it is saved once the ink landed`);
  ok(await savedDot(s) && await until(s, () => ctl.bases.includes(1)), `${name}: PDF: Saved; the page without strokes was fetched`);
  await page.waitForTimeout(700);
  const m1 = await redMark(page);
  ok(same(b, await canvasBox(page)) && m1 && Math.hypot(m0[0] - m1[0], m0[1] - m1[1]) < 0.6, `${name}: PDF: the page did not move when the ink landed`);
  ok(Math.abs(baked - await pdfDark(page, sh, 180, BAKED.y)) < 30, `${name}: PDF: the tablet's stroke stays where it was, drawn once`);
  ok(await pdfDark(page, sh, 400, 52 * 5 / U) > 250 && await pdfDark(page, sh, 400, 52 * 9 / U) > 250, `${name}: PDF: no ruled lines`);
  await audit(s, `${name} pdf written`);

  // 2. the eraser takes the tablet's stroke off, though the document's own PDF still has it; undo brings it back
  await R(page, "toolErase").click();
  k = saves(s).length;
  b = await canvasBox(page);
  { const [x, y] = pdfAt(b, sh, 200, BAKED.y - 12), y1 = pdfAt(b, sh, 200, BAKED.y + 12)[1];
    if (kind === "ipad") {
      const pen = (type, y) => s.cdp.send("Input.dispatchMouseEvent", { type, x, y, pointerType: "pen", button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, force: 0.5 });
      await pen("mousePressed", y); for (let i = 1; i <= 8; i++) await pen("mouseMoved", y + (y1 - y) * i / 8); await pen("mouseReleased", y1);
    } else { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y1, { steps: 8 }); await page.mouse.up(); } }
  r = await save(s, k);
  ok(r && r.status === 200 && r.body.erase.join() === "1:10", `${name}: PDF: the eraser takes the tablet's stroke (${r && r.body.erase})`);
  await savedDot(s);
  ok(await until(s, async () => await pdfDark(page, sh, 180, BAKED.y) > 250), `${name}: PDF: and it is gone from the page`);
  ok(!!(await redMark(page)), `${name}: PDF: the printed page is still there`);
  const u = undos(s).length;
  await R(page, "undo").click();
  ok(await until(s, async () => undos(s).length === u + 1 && await pdfDark(page, sh, 180, BAKED.y) < 80), `${name}: PDF: undo brings it back`);

  // 3. first ink on a clean page, undone and redone
  await goPage(s, 2);
  await until(s, () => redMark(page));
  const sh2 = SHAPES[1];
  await R(page, "toolPen").click();
  k = saves(s).length;
  b = await canvasBox(page);
  await pdfPen(s, kind, pdfAt(b, sh2, 150, 300));
  r = await save(s, k);
  ok(r && r.status === 200 && r.path.endsWith("/pages/2") && r.body.base_hash === null && r.body.add.length === 1, `${name}: PDF: the first ink of a clean page is sent as such (base_hash ${r && r.body.base_hash})`);
  await savedDot(s);
  ok(await pdfDark(page, sh2, 155, 300) < 80 && await redMark(page), `${name}: PDF: ink and page together`);
  await page.screenshot({ path: `${out}/${name}-pdf-first-ink.png` });
  k = saves(s).length;
  await pdfPen(s, kind, pdfAt(b, sh2, 150, 400));
  r = await save(s, k);
  ok(r && r.status === 200 && /^[0-9a-f]{64}$/.test(r.body.base_hash || ""), `${name}: PDF: the second stroke is saved on top of the first`);
  await savedDot(s);
  await R(page, "undo").click();
  await until(s, async () => await pdfDark(page, sh2, 155, 400) > 250);
  await R(page, "undo").click();
  ok(await until(s, async () => await pdfDark(page, sh2, 155, 300) > 250 && await pdfDark(page, sh2, 155, 400) > 250) && ctl.ink[1].strokes.length === 0,
    `${name}: PDF: two undos leave the page without ink`);
  k = saves(s).length;
  await R(page, "redo").click();
  r = await save(s, k);
  ok(r && r.status === 200 && !!r.body.base_hash && r.body.add.length === 1, `${name}: PDF: redo writes it again`);
  ok(await until(s, async () => await pdfDark(page, sh2, 155, 300) < 80), `${name}: PDF: and it shows`);
  await savedDot(s);

  // 4. every page shape: a stroke started on a printed mark is saved at that mark's place on the page, and
  // drawn there
  for (let i = 0; i < SHAPES.length; i++) {
    const shp = SHAPES[i];
    await goPage(s, i + 1);
    await until(s, () => redMark(page));
    await inkLanded(s);
    await page.waitForTimeout(400);
    b = await canvasBox(page);
    const wrap = await R(page, "wrap").boundingBox();
    ok(Math.abs(b.width / b.height - shp.w / shp.h) < 0.01 && b.x >= wrap.x - 1 && b.x + b.width <= wrap.x + wrap.width + 1, `${name}: ${shp.name} page: right shape, whole width in view (${show(b)})`);
    for (const [j, colour] of ["red", "blue"].entries()) {
      const [, , , x, y] = shp.marks[j];
      let c = await findMark(page, colour);
      const want = pdfAt(await canvasBox(page), shp, x, y);
      ok(c && Math.hypot(c[0] - want[0], c[1] - want[1]) < 1.5, `${name}: ${shp.name} page: the ${colour} mark is drawn where it is printed`);
      if (!c) continue;
      await R(page, "wrap").evaluate((w, d) => { w.scrollTop += d; }, c[1] - (wrap.y + wrap.height / 2));
      await page.waitForTimeout(250);
      c = await findMark(page, colour);
      k = saves(s).length;
      const dir = j ? -10 : 10;
      await pdfPen(s, kind, c, dir);
      r = await save(s, k);
      const q = r && r.body.add[0].p, off = q ? Math.hypot(q[0] - inkX(shp, x), q[1] - y * U) : 1e9;
      ok(r && r.status === 200 && off < 5, `${name}: ${shp.name} page: a stroke from the ${colour} mark is saved there (${off.toFixed(1)} units off, ${(off / U / 72 * 25.4).toFixed(2)} mm)`);
      await savedDot(s);
      await page.waitForTimeout(200);
      const cw = (await canvasBox(page)).width;
      const v = await pdfDark(page, shp, x + dir * 6 * shp.w / cw, y);
      ok(v < 160, `${name}: ${shp.name} page: and drawn there (${v | 0})`);  // on a small window a thin line falls on two rows of pixels, gray on each
    }
    await page.screenshot({ path: `${out}/${name}-pdf-${shp.name.replace(" ", "-")}.png` });
  }
  // zoomed in: the same place still, and the whole page can be reached
  for (const i of [2, 4]) {
    const shp = SHAPES[i], [, , , x, y] = shp.marks[1];
    await goPage(s, i + 1);
    await inkLanded(s);
    const w0 = (await canvasBox(page)).width;
    await menu(page, "zoom");
    await page.waitForTimeout(400);
    await R(page, "wrap").evaluate((w) => { w.scrollTop = 1e6; w.scrollLeft = 1e6; });
    await page.waitForTimeout(300);
    b = await canvasBox(page);
    const wr = await R(page, "wrap").boundingBox(), c = await findMark(page, "blue"), want = pdfAt(b, shp, x, y);
    ok(b.width >= w0 && b.x + b.width <= wr.x + wr.width + 24 && c && Math.hypot(c[0] - want[0], c[1] - want[1]) < 1.5, `${name}: ${shp.name} page zoomed (${w0 | 0} -> ${b.width | 0}px): its right edge can be reached, marks in place`);
    k = saves(s).length;
    await pdfPen(s, kind, c, -10);
    r = await save(s, k);
    const q = r && r.body.add[0].p, off = q ? Math.hypot(q[0] - inkX(shp, x), q[1] - y * U) : 1e9;
    ok(off < 5, `${name}: ${shp.name} page zoomed: a stroke from the mark is saved there (${off.toFixed(1)} units off)`);
    await savedDot(s);
    await R(page, "wrap").evaluate((w) => { w.scrollLeft = 0; });
    await page.waitForTimeout(200);
    ok((await canvasBox(page)).x >= wr.x - 1, `${name}: ${shp.name} page zoomed: its left edge can be reached`);
    await page.screenshot({ path: `${out}/${name}-pdf-${shp.name}-zoomed.png` });
    await menu(page, "zoom");
    await page.waitForTimeout(300);
  }
  // typed text stands where it was tapped (a PDF has no lines to stand on)
  await goPage(s, 3);
  await inkLanded(s);
  await R(page, "toolText").click();
  { const [x, y] = pdfAt(await canvasBox(page), SHAPES[2], 200, 300);
    k = saves(s).length;
    if (kind === "ipad") await page.touchscreen.tap(x, y); else await page.mouse.click(x, y);
    await R(page, "textBox").waitFor({ timeout: 3000 });
    await page.keyboard.type("on the page");
    await page.keyboard.press("Escape");
    r = await save(s, k);
    const t = r && r.body.texts[0];
    ok(t && t.s === "on the page" && Math.abs(t.y - 300 * U) < 6 && Math.abs(t.x - inkX(SHAPES[2], 200)) < 6, `${name}: PDF: typed text is sent for the tapped place (${t && JSON.stringify(t)})`);
    await savedDot(s); }
  await linesFlow(s, name, kind);
  await snapFlow(s, name, kind);
  await R(page, "toolPen").click();
  // the page without strokes fails to load once: the page stays, and the next save fetches it again
  await page.reload();
  await page.locator(".ink-ed.unified").waitFor({ timeout: 15000 });
  await inkLanded(s);
  await page.waitForTimeout(500);  // this page's own stroke-free copy is here
  ctl.noBase = 1;
  await goPage(s, 1);
  await page.waitForTimeout(500);
  ok(!!(await redMark(page)) && ctl.noBase === 0, `${name}: PDF: the page shows also when its stroke-free copy does not come`);
  forgive(s, /base\.pdf|Failed to load resource/, 2);
  await R(page, "toolPen").click();
  k = saves(s).length;
  const n1 = ctl.bases.length;
  await pdfPen(s, kind, pdfAt(await canvasBox(page), sh, 150, 500));
  await save(s, k);
  await savedDot(s);
  ok(await until(s, () => ctl.bases.length > n1), `${name}: PDF: and is asked for again with the next save`);
  // a pen dragged over the page's edge writes along it, never outside
  await goPage(s, 5);
  await inkLanded(s);
  await R(page, "wrap").evaluate((w) => { w.scrollTop = 0; });
  await page.waitForTimeout(200);
  k = saves(s).length;
  b = await canvasBox(page);
  await pdfPen(s, kind, pdfAt(b, SHAPES[4], 30, 250), -14);
  r = await save(s, k);
  const half = SHAPES[4].w * U / 2;
  ok(r && r.status === 200 && r.body.add[0].p.every((v, i) => i % 3 || v >= -half - 0.01), `${name}: PDF: nothing is written outside the page`);
  await savedDot(s);
  // a reload: straight into the one-screen view with the saved ink
  await page.reload();
  await page.locator(".ink-ed.unified").waitFor({ timeout: 15000 });
  await inkLanded(s);
  ok(await until(s, async () => await pdfDark(page, SHAPES[4], 15, 250) < 80 && !!(await redMark(page))), `${name}: PDF: the saved ink is there after a reload`);
  ok(s.log.every((x) => !/\/(insert|remove|restore)$/.test(x.path)), `${name}: PDF: no page was added or removed`);
}
// the phone reads that PDF in its clean reader; nothing offers to write
async function pdfPhone(s, name) {
  const { page } = s;
  await page.goto(`${base}/documents/pdf-ink?page=1&edit=1`);
  await page.locator(".react-pdf__Page canvas").first().waitFor({ timeout: 15000 });
  await showBars(page);
  ok(await page.locator(".ink-ed").count() === 0 && await page.getByLabel("Write on this page").count() === 0 && s.ctl.asked.length === 0,
    `${name}: a PDF Mike may write on elsewhere keeps the phone's clean reader`);
  await page.screenshot({ path: `${out}/${name}-pdf-reader.png` });
}

// the home-screen app: what Safari reads when it is added
async function installFlow(s) {
  const get = async (p) => { const r = await fetch(base + p); return { r, type: r.headers.get("content-type") || "", buf: Buffer.from(await r.arrayBuffer()) }; };
  const png = (b) => (b.subarray(1, 4).toString() === "PNG" ? { w: b.readUInt32BE(16), h: b.readUInt32BE(20), alpha: b[25] === 4 || b[25] === 6 || b.includes("tRNS") } : null);
  const html = (await get("/documents")).buf.toString();
  const meta = (n) => (html.match(new RegExp(`<meta name="${n}" content="([^"]*)"`)) || [])[1] || "";
  ok(/viewport-fit=cover/.test(meta("viewport")) && /width=device-width/.test(meta("viewport")), "install: viewport-fit=cover");
  ok(meta("apple-mobile-web-app-capable") === "yes" && /^#[0-9a-f]{6}$/i.test(meta("theme-color")), `install: standalone on iOS, theme colour ${meta("theme-color")}`);
  const touch = (html.match(/<link rel="apple-touch-icon"[^>]*href="([^"]+)"/) || [])[1], man = (html.match(/<link rel="manifest" href="([^"]+)"/) || [])[1];
  ok(touch && man, `install: the page links ${man} and ${touch}`);
  const ic = await get(touch), p = png(ic.buf);
  ok(/image\/png/.test(ic.type) && p && p.w === 180 && p.h === 180 && !p.alpha, `install: apple-touch-icon is an opaque 180x180 PNG (${ic.type} ${JSON.stringify(p)})`);
  const m = await get(man);
  ok(/^application\/(manifest\+)?json/.test(m.type), `install: manifest served as ${m.type}`);
  let j = {};
  try { j = JSON.parse(m.buf.toString()); } catch (e) { /* checked below */ }
  ok(j.display === "standalone" && j.start_url === "/documents" && j.scope === "/" && j.name && j.short_name && /^#/.test(j.background_color || "") && /^#/.test(j.theme_color || ""),
    `install: manifest opens /documents standalone (${j.name})`);
  for (const i of j.icons || []) {
    const f = await get(i.src), q = png(f.buf);
    ok(/image\/png/.test(f.type) && q && `${q.w}x${q.h}` === i.sizes, `install: ${i.src} is ${i.sizes}${i.purpose ? " " + i.purpose : ""}`);
  }
  ok((j.icons || []).some((i) => i.sizes === "192x192") && (j.icons || []).some((i) => i.sizes === "512x512") && (j.icons || []).some((i) => i.purpose === "maskable"), "install: 192, 512 and maskable icons");
  // the browser's own parser finds nothing to complain about
  const cdp = await s.ctx.newCDPSession(s.page);
  await s.page.goto(`${base}/documents`);
  const a = await cdp.send("Page.getAppManifest");
  ok(a.url.endsWith(man) && a.errors.length === 0, `install: Chromium parses the manifest without errors ${JSON.stringify(a.errors)}`);
}

async function liveRun(s, name, phone) {
  const { page } = s, n = process.env.PAGE || "1";
  s.ctl.hold[n] = gate();
  await page.goto(`${base}/documents/${process.env.DOC}?page=${n}`);
  if (phone) { release(s, n); await readerFlow(s, name); await page.getByLabel("Write on this page").first().click(); }
  else {
    await page.locator(".ink-ed.unified").waitFor({ timeout: 20000 });
    await R(page, "pageNo").filter({ hasText: "/" }).waitFor({ state: "attached", timeout: 20000 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${out}/${name}-live-image.png` });
    const b0 = await canvasBox(page);
    release(s, n);
    ok(await until(s, async () => !(await R(page, "toolErase").isDisabled()), 20000), `${name}: the ink landed`);
    ok(same(b0, await canvasBox(page)), `${name}: the page did not move`);
  }
  await R(page, "msg").filter({ hasText: /strokes/ }).waitFor({ state: "attached", timeout: 20000 });
  await page.screenshot({ path: `${out}/${name}-live-ink.png` });
  await audit(s, `${name} live`);
}

async function run(name, ctxOpts, phone) {
  const s = await session(name, ctxOpts);
  const { page } = s, kind = phone ? "phone" : ctxOpts.hasTouch ? "ipad" : "mac";
  try {
    if (live) { await liveRun(s, name, phone); return s.errors; }
    if (name === "mac") await installFlow(s);
    await readOnlyFlow(s, name);
    if (phone) await pdfPhone(s, name);
    else { await pdfFlow(s, name, kind); if (process.env.PDF === "1") return s.errors; }  // PDF=1: only the PDF part
    s.log.length = 0;
    if (phone) {
      await page.goto(`${base}/documents/nb-inbox?page=1`);
      await readerFlow(s, name);
      await page.getByLabel("Write on this page").first().click({ timeout: 15000 });
      await inkLanded(s);
      ok(page.url().includes("edit=1") && (await page.locator(".ink-ed").getAttribute("class")).includes("phone"), `${name}: Write opens the phone's editor, ?edit=1`);
      const d = await R(page, "tools").boundingBox();
      ok(d.y > page.viewportSize().height * 0.75, `${name}: the tools are in a dock at the bottom`);
      await audit(s, `${name} editor`);
      await toolsFlow(s, name, kind);
      await steadyPages(s, name);
      await historyFlow(s, name);
      await pagesFlow(s, name, false);
      await netFlow(s, name);
      await R(page, "toolPen").click();
      await drawLine(page, 900);
      await savedDot(s);
      const pdfAgain = page.waitForRequest((r) => /\/ui\/api\/documents\/nb-inbox\?v=1/.test(r.url()), { timeout: 8000 }).then(() => true, () => false);
      await R(page, "done").click();
      ok(await until(s, async () => (await page.locator(".ink-ed").count()) === 0) && !page.url().includes("edit=1"), `${name}: Done goes back to the reader, ?edit=1 cleared`);
      ok(await pdfAgain, `${name}: the reader fetched the PDF again`);
      return s.errors;
    }
    await asyncInkFlow(s, name, kind);
    if (name === "mac") await passcodePollCheck(s, name);
    await failedInkFlow(s, name);
    await longPageFlow(s, name);
    await editLinkFlow(s, name);
    await toolsFlow(s, name, kind);
    if (kind === "ipad") await ipadFlow(s, name);
    await barFlow(s, name, kind);
    if (!(await pressed(page, "side"))) await R(page, "side").click();
    await steadyPages(s, name);
    await historyFlow(s, name);
    await pagesFlow(s, name, kind === "mac");
    await netFlow(s, name);
    await backFlow(s, name);
    return s.errors;
  } catch (e) {
    await page.screenshot({ path: `${out}/${name}-stopped.png` }).catch(() => {});
    if (s.errors.length) console.log("     errors so far:", JSON.stringify(s.errors.slice(0, 5)));
    throw e;
  } finally { await s.browser.close(); }
}

const cases = [
  ["mac", { viewport: { width: 1280, height: 820 }, colorScheme: "dark" }, false],  // Mike's Mac is in dark mode
  ["mac-light", { viewport: { width: 960, height: 990 }, colorScheme: "light" }, false],  // his window size, light
  ["mac-narrow", { viewport: { width: 673, height: 930 }, colorScheme: "dark" }, false],  // the narrow rm Edit window (2026-12-27 screenshot)
  ["ipad", { ...devices["iPad Pro 11"] }, false],
  ["phone", { ...devices["iPhone 13"] }, true],
];
for (const [name, opts, phone] of cases.filter(([n]) => !process.env.ONLY || process.env.ONLY.split(",").includes(n))) {
  try {
    const errors = await run(name, opts, phone);
    ok(errors.length === 0, `${name}: no JS/console errors or HTTP >= 400 ${errors.length ? JSON.stringify(errors.slice(0, 5)) : ""}`);
  } catch (e) {
    ok(false, `${name}: ${e.message.split("\n")[0]}`);
  }
}
if (server) server.close();
console.log(failed ? `${failed} failed` : "all passed", "· screenshots in", out);
process.exit(failed ? 1 : 0);
