// End-to-end check of the viewer's edit mode (rm Edit) in a real browser, on a Mac window, an
// iPad and a phone: the Write button shows only on writable notebooks, the editor draws the page,
// a pen stroke, an eraser drag, typed text and a ☑ tap each save by themselves (no Save button),
// undo after a save calls the undo route, Done goes back to the viewer, which fetches the PDF again.
// Pages: the Page menu (⋯ on iPad/phone) adds a page (Undo toast removes it), removing an inked
// page asks first and a blank one does not, Removed pages restores; on the Mac also the + between
// thumbnails and a thumbnail's right-click menu.
//
// Mocked (default): serves ui/dist and answers /ui/api/* in the browser, so nothing is written
// anywhere.  npx pnpm@9 -C ui build && node test/e2e/inkedit.mjs
// Live (read-only, no writes): RMFC_URL=https://remarkable.svc.mikechen.info RMFC_JWT_SECRET=...
// DOC=<writable doc id> LIVE=1 node test/e2e/inkedit.mjs  -- opens the editor, checks it drew the
// page, the Write button and no errors; every POST is blocked.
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
    const type = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml", ".mjs": "text/javascript" }[path.extname(f)];
    res.writeHead(200, type ? { "Content-Type": type } : {});
    fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
}

// a two-page PDF, 1404 x 1872 points, blank
function pdf() {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1404 1872] >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1404 1872] >>"];
  let s = "%PDF-1.4\n";
  const offs = objs.map((o, i) => { const at = s.length; s += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  s += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(s, "latin1");
}
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==", "base64");
const now = "2026-12-01T10:00:00Z";
const tree = {
  Entries: [
    { id: "f-nb", name: "Notebooks", isFolder: true, lastModified: now, children: [
      { id: "nb-inbox", name: "inbox", type: "notebook", lastModified: now, size: 1 },
      { id: "nb-ideas", name: "Ideas", type: "notebook", lastModified: now, size: 1 },
    ] },
    { id: "pdf-ai", name: "AI in software engineering at Google", type: "pdf", lastModified: now, size: 1 },
  ],
  Trash: [],
};
const stroke = (id, x, y) => ({ id, by: "tablet", box: [x, y - 4, 300, 8],
  seg: [{ c: "rgb(0,0,0)", w: 3.6, o: 1, p: [x, y, x + 100, y + 2, x + 200, y - 2, x + 300, y] }] });

function mockApi(page, log) {
  let hash = "a".repeat(64), editId = 0, seq = 0;
  const pages = ["p1", "p2"], removed = [];
  return page.route("**/ui/api/**", async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const p = u.pathname.replace(/^\/ui\/api/, "");
    const json = (o, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(o) });
    let m;
    if (p === "/documents") return json(tree);
    if ((m = p.match(/^\/documents\/([^/]+)$/))) return route.fulfill({ status: 200, contentType: "application/pdf", body: pdf() });
    if (p.endsWith("/position")) return req.method() === "GET" ? json({ page: 0, source: "none" }) : json({});
    if (p.endsWith("/tags")) return json({ tags: [], pages: [{ id: "p1", tags: [] }, { id: "p2", tags: [] }] });
    if (p.startsWith("/automation/page-tags")) return json({ tags: [] });
    if ((m = p.match(/^\/edit\/docs\/([^/]+)\/thumbs\/(\d+)$/))) return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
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
    if ((m = p.match(/^\/edit\/docs\/([^/]+)\/pages\/(\d+)(\/undo)?$/))) {
      const n = +m[2];
      if (req.method() === "GET") {
        if (n > pages.length) return json({ error: "page " + n + " is not in this document" }, 404);
        const id = pages[n - 1];
        return json({ doc_id: m[1], title: "inbox", path: "Notebooks", n, page_count: pages.length, page_id: id, hash,
          editable: true, pages_editable: true, removed_count: removed.length, pdf_page: null, tablet_changed_at: null,
          pen: { c: "rgb(0,0,0)", w: 3.6, o: 1 },
          strokes: id.startsWith("new") ? [] : [stroke("1:10", -500, 300), stroke("1:11", -500, 404)] });
      }
      const body = req.postDataJSON();
      log.push({ path: p, body });
      if (m[3]) return json({ hash: (hash = crypto.randomBytes(32).toString("hex")), edit_id: ++editId, undone: body.edit_id });
      if (body.base_hash !== hash) return json({ error: "the page changed" }, 409);
      hash = crypto.randomBytes(32).toString("hex");
      return json({ hash, edit_id: ++editId, added: (body.add || []).length, erased: (body.erase || []).length, texts: (body.texts || []).length });
    }
    if (req.method() === "HEAD" || p === "/") return route.fulfill({ status: 200, body: "" });
    return json({});
  });
}

async function session(name, ctxOpts) {
  const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  const ctx = await browser.newContext(ctxOpts);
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
  const log = [];
  // live: nothing is written; a write (e.g. the viewer's reading position) gets a fake 200, not an
  // abort, which Chromium would log as a console error
  if (live) await page.route("**/*", (r) => (r.request().method() === "GET" || r.request().method() === "HEAD" ? r.continue()
    : r.fulfill({ status: 200, contentType: "application/json", body: "{}" })));
  else await mockApi(page, log);
  return { browser, page, errors, log, name };
}

const isSave = (x) => /\/pages\/\d+$/.test(x.path);
const waitSaves = async (s, k) => {
  for (let i = 0; i < 60 && s.log.filter(isSave).length < k; i++) await s.page.waitForTimeout(100);
  return s.log.filter(isSave);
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
  // no two controls drawn on top of each other (2026-12-27: redo sat on zoom in the narrow window)
  const boxes = await page.evaluate((sc) => [...document.querySelectorAll(`${sc} header button, ${sc} [data-r="status"] button`)]
    .filter((e) => e.offsetParent && getComputedStyle(e).visibility !== "hidden")
    .map((e) => { const r = e.getBoundingClientRect(); return { n: e.dataset.r || e.textContent.trim().slice(0, 8), x: r.left, y: r.top, r: r.right, b: r.bottom }; })
    .filter((r) => r.r - r.x > 0), scope);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], c = boxes[j];
    if (Math.min(a.r, c.r) - Math.max(a.x, c.x) > 1 && Math.min(a.b, c.b) - Math.max(a.y, c.y) > 1) bad.push(`${a.n} overlaps ${c.n}`);
  }
  await page.mouse.move(1, 1);
  ok(bad.length === 0, `${label}: ${n} controls on screen and readable at rest and on hover ${bad.length ? JSON.stringify(bad.slice(0, 6)) : ""}`);
  await page.screenshot({ path: `${out}/${label.replace(/[^\w-]+/g, "_")}.png` });
}

// The connection home drops (China, 2026-12-27): a page that does not load ends in a clear message with
// Retry, not "Loading page 43…" forever; Retry loads it. A failed background poll shows no error banner.
async function netFlow(s, name) {
  if (live) return;
  const { page } = s;
  const [cur, count] = (await page.locator('[data-r="pageNo"]').innerText()).split("/").map(Number);
  const dir = cur < count ? "next" : "prev", to = cur < count ? cur + 1 : cur - 1;
  await page.route(`**/ui/api/edit/docs/*/pages/${to}`, (r) => r.abort("internetdisconnected"), { times: 1 });
  // the phone pages with the arrows by the title (back/fwd); the others with prev/next
  const btn = page.locator(`[data-r="${dir}"]`);
  await ((await btn.isVisible()) ? btn : page.locator(`[data-r="${dir === "next" ? "fwd" : "back"}"]`)).click();
  const msg = page.locator('[data-r="banner"]').filter({ hasText: new RegExp(`Page ${to} did not load`) });
  ok(await msg.waitFor({ timeout: 5000 }).then(() => true, () => false), `${name}: a dropped page load says so (${await page.locator('[data-r="banner"]').innerText().catch(() => "")})`);
  ok(!/^Loading page/.test(await page.locator('[data-r="msg"]').innerText()), `${name}: not stuck on "Loading page ${to}…"`);
  ok(await pageNoIs(page, `${to}/${count}`) && await page.locator('[data-r="wrap"].ie-stale').count() === 1,
    `${name}: the counter says page ${to}; the old page is dimmed and takes no ink`);
  await page.screenshot({ path: `${out}/${name}-load-failed.png` });
  await audit(s, name + " load failed");
  await page.locator('[data-r="retry"]').click();
  ok(await pageNoIs(page, `${to}/${count}`) && await page.locator('[data-r="banner"]').isHidden(), `${name}: Retry loads the page and clears the message`);
}
async function passcodePollCheck(s, name) {
  if (live) return;
  const { page } = s;
  await page.route("**/ui/api/passcode/resets", (r) => r.abort("internetdisconnected"), { times: 1 });
  await page.waitForTimeout(5600);  // one poll round fails
  ok(await page.locator(".alert-danger").count() === 0 && await page.getByText("Failed to fetch").count() === 0,
    `${name}: a failed background poll shows no "Failed to fetch" banner`);
}

// ⤢ zoom: bigger page, but the toolbar stays on screen and only the page area scrolls
async function zoomCheck(s, name, mac) {
  const { page } = s;
  if (await page.locator('[data-r="zoom"]').isHidden()) { ok(true, `${name}: no zoom button (pinch to zoom)`); return; }
  const before = (await canvasBox(page)).width;
  await page.locator('[data-r="zoom"]').click();
  await page.waitForTimeout(200);
  const after = (await canvasBox(page)).width;
  const wrapW = await page.locator('[data-r="wrap"]').evaluate((w) => w.clientWidth);
  ok(after > before, `${name}: zoom makes the page bigger (${Math.round(before)} -> ${Math.round(after)}px)`);
  if (mac) ok(after <= wrapW, `${name}: zoomed page fits the window width (${Math.round(after)} <= ${wrapW})`);
  await audit(s, `${name} zoomed`, ".ink-ed header");
  await page.locator('[data-r="zoom"]').click();
  await page.waitForTimeout(200);
  ok(Math.abs((await canvasBox(page)).width - before) < 2, `${name}: zoom again returns to the normal size`);
}

// a stroke across the page at page-y `y` with the mouse (Mac) or a touch-less pointer
async function drawLine(page, y, x0 = -300) {
  const box = await canvasBox(page);
  const [sx, sy] = at(box, x0, y);
  await page.mouse.move(sx, sy); await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(sx + i * 14, sy + Math.sin(i) * 3);
  await page.mouse.up();
}
const lastSave = async (s, k) => { const v = await waitSaves(s, k); return v[k - 1] && v[k - 1].body; };

// 6b. the toolbar (mockup 2026-12-22): three pens + highlighter with their own colour and width,
// options on a second tap, redo, hold-E eraser (Mac), two-finger-tap undo + dockable pill (iPad)
async function toolsFlow(s, name, kind) {
  const { page } = s;
  let k = s.log.filter(isSave).length;
  const on = async (r) => (await page.locator(`[data-r="${r}"]`).getAttribute("class")).includes(" on");
  // pen 1 again: its options
  await page.locator('[data-r="toolPen"]').click();
  await page.locator('[data-r="toolPen"]').click();
  await page.locator('[data-r="opts"]').waitFor({ timeout: 3000 });
  ok(await page.locator('[data-r="opts"] [data-colour]').count() === 5, `${name}: pen 1 options: 5 colours (black = your pen)`);
  await audit(s, `${name} pen options`, '[data-r="opts"]');
  await page.locator('[data-r="opts"] [data-colour="green"]').click();
  await page.locator('[data-r="opts"] [data-size="bold"]').click();
  await page.keyboard.press("Escape");
  ok(await page.locator('[data-r="opts"]').isHidden(), `${name}: Escape closes the options`);
  await drawLine(page, 1000);
  let b = await lastSave(s, ++k);
  ok(b && b.add[0].c === "green" && b.add[0].s === "bold" && !b.add[0].t, `${name}: pen 1 green bold saved as {c: green, s: bold} (${JSON.stringify(b && b.add[0] && { c: b.add[0].c, s: b.add[0].s })})`);
  // back to "your pen", normal (so later steps write in Mike's pen)
  await page.locator('[data-r="toolPen"]').click();
  await page.locator('[data-r="opts"] [data-colour="mine"]').click();
  await page.locator('[data-r="opts"] [data-size="normal"]').click();
  await page.keyboard.press("Escape");
  if (kind !== "phone") {
    await page.locator('[data-r="pen2"]').click();
    ok(await on("pen2") && !(await on("toolPen")), `${name}: pen 2 selected`);
    await drawLine(page, 1100);
    b = await lastSave(s, ++k);
    ok(b && b.add[0].c === "blue" && !b.add[0].s, `${name}: pen 2 writes blue`);
  }
  await page.locator('[data-r="hl"]').click();
  await drawLine(page, 1200);
  b = await lastSave(s, ++k);
  ok(b && b.add[0].t === "highlighter" && !b.add[0].c, `${name}: highlighter saved as {t: highlighter}`);
  await page.screenshot({ path: `${out}/${name}-pens.png` });
  // undo the last save, then redo sends the same stroke again
  await page.locator('[data-r="saved"]').filter({ hasText: "Saved ✓" }).waitFor({ state: "attached", timeout: 5000 });
  const n0 = s.log.filter((x) => x.path.endsWith("/undo")).length;
  await page.locator('[data-r="undo"]').click();
  for (let i = 0; i < 40 && s.log.filter((x) => x.path.endsWith("/undo")).length === n0; i++) await page.waitForTimeout(100);
  await page.locator('[data-r="msg"]').filter({ hasText: "Undone" }).waitFor({ state: "attached", timeout: 5000 });
  if (kind === "phone") {
    ok(await page.locator('[data-r="redo"]').isHidden(), `${name}: no redo button on the phone (two-finger tap / ⌘⇧Z elsewhere)`);
  } else {
    await page.locator('[data-r="redo"]').click();
    const r = await lastSave(s, ++k);
    ok(r && r.add[0].t === "highlighter" && JSON.stringify(r.add[0].p) === JSON.stringify(b.add[0].p), `${name}: redo saves the undone highlighter stroke again`);
  }
  if (kind === "mac") {
    // hold E: erase while held, back to the highlighter after
    await page.keyboard.down("e");
    ok(await on("toolErase"), `${name}: holding E selects the eraser`);
    await page.waitForTimeout(350);
    await page.keyboard.up("e");
    ok(await on("hl") && !(await on("toolErase")), `${name}: letting go of E goes back to the highlighter`);
    await page.keyboard.press("2");
    ok(await on("pen2"), `${name}: key 2 picks pen 2`);
    await page.keyboard.press("1");
    ok(await on("toolPen"), `${name}: key 1 picks pen 1`);
  }
  if (kind === "ipad") {
    // two-finger tap = undo (synthetic touch pointers on the canvas)
    await page.locator('[data-r="toolPen"]').click();
    await drawLine(page, 1300);
    await waitSaves(s, ++k);
    await page.locator('[data-r="saved"]').filter({ hasText: "Saved ✓" }).waitFor({ state: "attached", timeout: 5000 });
    const u0 = s.log.filter((x) => x.path.endsWith("/undo")).length;
    await page.evaluate(() => {
      const el = document.querySelector('[data-r="live"]'), r = el.getBoundingClientRect();
      const ev = (type, id, x) => el.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", isPrimary: id === 41, bubbles: true, cancelable: true, clientX: r.left + x, clientY: r.top + 200 }));
      ev("pointerdown", 41, 200); ev("pointerdown", 42, 260); ev("pointerup", 41, 200); ev("pointerup", 42, 260);
    });
    for (let i = 0; i < 40 && s.log.filter((x) => x.path.endsWith("/undo")).length === u0; i++) await page.waitForTimeout(100);
    ok(s.log.filter((x) => x.path.endsWith("/undo")).length === u0 + 1, `${name}: two-finger tap undoes`);
    await page.locator('[data-r="msg"]').filter({ hasText: "Undone" }).waitFor({ state: "attached", timeout: 5000 });
    // drag the tool pill to the left edge: a vertical strip; back to the top: a pill again
    const tb = await page.locator('[data-r="tools"]').boundingBox();
    await page.mouse.move(tb.x + 2, tb.y + tb.height / 2); await page.mouse.down();
    await page.mouse.move(40, 500, { steps: 6 }); await page.mouse.up();
    ok((await page.locator(".ink-ed").getAttribute("class")).includes("dock-l"), `${name}: tool pill docks to the left edge`);
    await audit(s, `${name} docked left`);
    const tb2 = await page.locator('[data-r="tools"]').boundingBox();
    ok(tb2.height > tb2.width, `${name}: docked pill is vertical (${Math.round(tb2.width)}x${Math.round(tb2.height)})`);
    await page.mouse.move(tb2.x + tb2.width / 2, tb2.y + 2); await page.mouse.down();
    await page.mouse.move(420, 30, { steps: 6 }); await page.mouse.up();
    ok(!(await page.locator(".ink-ed").getAttribute("class")).includes("dock-"), `${name}: dragged back to the top: undocked`);
  }
  if (!(await on("toolPen"))) await page.locator('[data-r="toolPen"]').click();
  if (await page.locator('[data-r="opts"]').isVisible()) await page.keyboard.press("Escape");
  ok(await page.locator('[data-r="opts"]').isHidden(), `${name}: no options left open`);
  await audit(s, `${name} toolbar after pens`);
}

// 7. pages: add (+ Undo), remove with/without asking, Removed pages -> Restore
async function pagesFlow(s, name, mac) {
  const { page } = s;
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
  ok(op && op.path.includes("/pages/2/remove") && op.body.page_id === "new1", `${name}: toast Undo removes the new page`);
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
// phones and iPads read in the full-screen reader, which opens on the page alone
async function showBars(page) {
  const r = page.locator('[data-testid="mobile-reader"]');
  if (!(await r.count()) || (await r.getAttribute("data-bars")) === "shown") return;
  await page.locator('[data-testid="page-area"]').click();
  await page.locator('[data-bars="shown"]').waitFor({ timeout: 3000 });
}
async function readerFlow(s, name, touch) {
  const { page } = s;
  const reader = page.locator('[data-testid="mobile-reader"]');
  await page.locator(".react-pdf__Page canvas").first().waitFor({ timeout: 15000 });
  if (!touch) {
    ok(await reader.count() === 0, `${name}: desktop viewer, not the touch reader`);
    return;
  }
  ok(await reader.count() === 1, `${name}: full-screen reader`);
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
  const hid = Date.now() - t0;
  ok(hid > 2500, `${name}: the bars hide by themselves after a few seconds (${hid} ms)`);
  await showBars(page);
}
async function canvasBox(page) { return page.locator('[data-r="live"]').boundingBox(); }
// page units (x -702..702, y 0..1872) to screen
const at = (box, x, y) => [box.x + (x + 702) * box.width / 1404, box.y + y * box.height / 1872];

async function run(name, ctxOpts, phone) {
  const s = await session(name, ctxOpts);
  const { page } = s;
  const doc = live ? process.env.DOC : "nb-inbox";
  // a PDF and a notebook outside inbox/Work: no Write button
  if (!live) {
    await page.goto(`${base}/documents/pdf-ai?page=1`);
    await page.waitForTimeout(1500);
    await showBars(page);
    ok(await page.getByLabel("Write on this page").count() === 0, `${name}: no Write button on a PDF`);
    await page.goto(`${base}/documents/nb-ideas?page=1`);
    await page.waitForTimeout(1500);
    await showBars(page);
    ok(await page.getByLabel("Write on this page").count() === 0, `${name}: no Write button on Notebooks / Ideas`);
  }
  await page.goto(`${base}/documents/${doc}?page=1`);
  if (name === "mac") await passcodePollCheck(s, name);
  await readerFlow(s, name, phone || ctxOpts.hasTouch || (ctxOpts.viewport && ctxOpts.viewport.width < 768));
  await page.getByLabel("Write on this page").first().click({ timeout: 15000 });
  await page.locator('[data-testid="ink-editor"] [data-r="msg"]').filter({ hasText: /strokes/ }).waitFor({ state: "attached", timeout: 15000 });
  ok(page.url().includes("edit=1"), `${name}: ?edit=1 in the address`);
  ok(await page.locator('[data-r="save"]').count() === 0 && await page.getByText("Save", { exact: true }).count() === 0, `${name}: no Save button`);
  const mode = await page.locator(".ink-ed").getAttribute("class");
  ok(mode.includes(phone ? "phone" : ctxOpts.hasTouch ? "ipad" : "mac"), `${name}: layout ${mode}`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(wide <= 1, `${name}: no sideways scroll (${wide}px)`);
  await page.screenshot({ path: `${out}/${name}-open.png` });
  // filmstrip (Mac): the thumbnails in view show a picture within a few seconds, and far-away
  // ones are not all fetched at once
  if (!phone && !ctxOpts.hasTouch) {
    const t0 = Date.now();
    let shown = 0;
    for (; Date.now() - t0 < 6000; await page.waitForTimeout(200)) {
      shown = await page.evaluate(() => {
        const st = document.querySelector('[data-r="strip"]').getBoundingClientRect();
        return [...document.querySelectorAll('[data-r="strip"] a img')].filter((i) => {
          const r = i.getBoundingClientRect();
          return r.bottom > st.top && r.top < st.bottom && i.complete && i.naturalWidth > 0;
        }).length;
      });
      if (shown) break;
    }
    ok(shown > 0, `${name}: thumbnails in view loaded (${shown} in ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    const asked = await page.evaluate(() => [...document.querySelectorAll('[data-r="strip"] a img')].map((i) => !!i.getAttribute("src")));
    ok(asked.length <= 12 || asked.filter(Boolean).length < asked.length, `${name}: thumbnails load as they come into view (${asked.filter(Boolean).length}/${asked.length} requested)`);
  }
  await audit(s, `${name} editor`);
  await zoomCheck(s, name, !phone && !ctxOpts.hasTouch);
  if (live) { await s.browser.close(); return s.errors; }

  let box = await canvasBox(page);
  // 1. a pen stroke: saves by itself about a second after the pen lifts
  const [x0, y0] = at(box, -300, 700);
  await page.mouse.move(x0, y0); await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(x0 + i * 12, y0 + Math.sin(i) * 6);
  await page.mouse.up();
  ok(s.log.length === 0, `${name}: nothing sent while the pen just lifted`);
  let saves = await waitSaves(s, 1);
  ok(saves.length === 1 && saves[0].body.add.length === 1 && saves[0].body.add[0].p.length >= 9 && saves[0].body.base_hash === "a".repeat(64),
    `${name}: stroke autosaved (${JSON.stringify(saves[0] && saves[0].body).slice(0, 80)}…)`);
  await page.locator('[data-r="saved"]').filter({ hasText: "Saved ✓" }).waitFor({ timeout: 5000 });
  ok(true, `${name}: shows Saved`);
  // 2. undo after the save: the undo route with that save's id
  await page.locator('[data-r="undo"]').click();
  for (let i = 0; i < 40 && !s.log.some((x) => x.path.endsWith("/undo")); i++) await page.waitForTimeout(100);
  const u = s.log.find((x) => x.path.endsWith("/undo"));
  ok(u && u.body.edit_id === 1, `${name}: undo after save calls /undo with edit 1`);
  await page.locator('[data-r="msg"]').filter({ hasText: "Undone" }).waitFor({ state: "attached", timeout: 5000 });
  // 3. erase a tablet stroke by dragging across it
  await page.locator('[data-r="toolErase"]').click();
  box = await canvasBox(page);
  const [ex, ey] = at(box, -350, 270), [, ey2] = at(box, -350, 330);  // across the stroke at y 300 only
  await page.mouse.move(ex, ey); await page.mouse.down(); await page.mouse.move(ex, ey2, { steps: 8 }); await page.mouse.up();
  saves = await waitSaves(s, 2);
  ok(saves[1] && JSON.stringify(saves[1].body.erase) === '["1:10"]', `${name}: erase autosaved (${JSON.stringify(saves[1] && saves[1].body.erase)})`);
  // 4. type to ink
  await page.locator('[data-r="toolText"]').click();
  const [tx, ty] = at(box, -400, 900);
  await page.mouse.click(tx, ty);
  await page.keyboard.type("buy milk");
  await page.keyboard.press("Enter");
  saves = await waitSaves(s, 3);
  ok(saves[2] && saves[2].body.texts.length === 1 && saves[2].body.texts[0].s === "buy milk", `${name}: typed text autosaved`);
  // 5. ☑ (phone): a tap puts an X
  if (phone) {
    await page.locator('[data-r="check"]').click();
    const [cx, cy] = at(box, -600, 404);
    await page.mouse.click(cx, cy);
    saves = await waitSaves(s, 4);
    ok(saves[3] && saves[3].body.add.length === 2, `${name}: ☑ tap autosaved an X (2 strokes)`);
  }
  await page.screenshot({ path: `${out}/${name}-edited.png` });
  await toolsFlow(s, name, phone ? "phone" : ctxOpts.hasTouch ? "ipad" : "mac");
  await pagesFlow(s, name, !phone && !ctxOpts.hasTouch);
  await netFlow(s, name);
  // 6. Done: back to the viewer, which loads the PDF again
  const pdfAgain = page.waitForRequest((r) => /\/ui\/api\/documents\/nb-inbox\?v=1/.test(r.url()), { timeout: 8000 }).then(() => true, () => false);
  await page.locator('[data-r="done"]').click();
  ok(await page.locator('[data-testid="ink-editor"]').count() === 0 || await page.locator(".ink-ed").count() === 0, `${name}: Done closes the editor`);
  ok(!page.url().includes("edit=1"), `${name}: ?edit=1 cleared`);
  ok(await pdfAgain, `${name}: the viewer fetched the PDF again`);
  await s.browser.close();
  return s.errors;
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
