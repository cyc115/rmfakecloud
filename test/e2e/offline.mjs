// End-to-end check of what the viewer keeps in the browser (pageCache.js, outbox.js, sw.js), against a small
// real server that is slow, gone, or loses an answer, and that keeps the strokes it is sent as rm-pages does:
// - a page seen before shows, and takes ink, before the server has answered; it is saved on the answer;
// - without a connection the app opens, lists the files, shows pages, takes ink, turns pages, survives a
//   closed tab; when the connection is back every stroke is on the server exactly once, on its own page;
// - a save whose answer got lost is not repeated; a page changed on the tablet meanwhile keeps both;
// - a stroke written on a page only known by its number, a deploy (old scripts gone), logout forgets.
//   npx pnpm@9 -C ui build && node test/e2e/offline.mjs     (ONLY=mac,ipad,phone; screenshots in OUT)
import { chromium, devices } from "playwright";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../ui/dist");
const out = process.env.OUT || "/tmp/offline";
fs.mkdirSync(out, { recursive: true });
let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? "ok  " : "FAIL"} ${what}`); if (!cond) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const newHash = () => crypto.randomBytes(32).toString("hex");
const gate = () => { let open; const p = new Promise((r) => { open = r; }); p.open = open; return p; };

// pages of 1404 x 1872 points with the two lines every page has, and a gray box only the PDF has
function pdf(n) {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${Array.from({ length: n }, (_, i) => `${3 + 2 * i} 0 R`).join(" ")}] /Count ${n} >>`];
  for (let i = 0; i < n; i++) {
    const c = `3.6 w 0 G 202 ${1572 - 60 * i} m 502 ${1572 - 60 * i} l S 0.6 g 1282 72 40 40 re f`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1404 1872] /Contents ${4 + 2 * i} 0 R >>`, `<< /Length ${c.length} >>\nstream\n${c}\nendstream`);
  }
  let s = "%PDF-1.4\n";
  const offs = objs.map((o, i) => { const at = s.length; s += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; }), xref = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(s, "latin1");
}
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==", "base64");
const ago = "2026-12-01T10:00:00Z";
const tree = { Trash: [], Entries: [{ id: "f-nb", name: "Notebooks", isFolder: true, lastModified: ago, children: [
  { id: "nb-inbox", name: "inbox", type: "notebook", lastModified: ago, size: 1 }] }] };
const TYPES = { ".txt": "text/plain", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".png": "image/png", ".ico": "image/x-icon" };

// st: delay (ms before each answer), down (no connection), hold (page GETs wait for it), lose (the next save is
// done but its answer never comes), build (a number put into the scripts' names: another deploy)
async function serve() {
  const line = (y) => ({ id: "1:" + y, by: "tablet", box: [-500, y - 4, 300, 8], seg: [{ c: "rgb(0,0,0)", w: 3.6, o: 1, p: [-500, y, -200, y] }] });
  const st = { delay: 0, down: false, hold: null, lose: false, build: 0, posts: [], gets: 0, assets: [],
    pages: [0, 1, 2].map((i) => ({ id: "p" + (i + 1), hash: newHash(), strokes: [line(300 + 60 * i)] })) };
  st.tabletWrites = (n, y) => { st.pages[n - 1].strokes.push(line(y)); st.pages[n - 1].hash = newHash(); };
  let seq = 0;
  // a build's scripts have other names than the last one's; the files are the same
  const named = (html) => (st.build ? html.replace(/(\/assets\/index-[\w-]+)\.js/g, `$1.b${st.build}.js`) : html);
  async function answer(req, res) {
    const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const body = req.method === "POST" || req.method === "PUT" ? await new Promise((r) => { let s = ""; req.on("data", (d) => { s += d; }).on("end", () => r(s)); }) : "";
    if (st.delay) await sleep(st.delay);
    if (st.down) return req.socket.destroy();
    const send = (status, type, data, h = {}) => { res.writeHead(status, { "Content-Type": type, ...h }); res.end(data); };
    const json = (o, status = 200) => send(status, "application/json", JSON.stringify(o));
    if (!p.startsWith("/ui/api/")) {
      if (p.startsWith("/assets/")) st.assets.push(p);
      const m = p.match(/^(\/assets\/index-[\w-]+)\.b(\d+)\.js$/);
      if (m ? +m[2] !== st.build : st.build && /^\/assets\/index-[\w-]+\.js$/.test(p)) return send(404, "text/plain", "");  // another build's
      let f = path.join(dist, m ? m[1] + ".js" : p);
      if (!f.startsWith(dist) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
        if (p.startsWith("/assets/")) return send(404, "text/plain", "");
        f = path.join(dist, "index.html");
      }
      if (f.endsWith("index.html")) return send(200, "text/html", named(fs.readFileSync(f, "utf8")), { "Cache-Control": "no-cache" });
      return send(200, TYPES[path.extname(f)] || "application/octet-stream", fs.readFileSync(f), { "Cache-Control": p.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" });
    }
    const a = p.slice("/ui/api".length);
    let m;
    if (a === "/documents") return json(tree);
    if (/filters$/.test(a)) return json([]);
    if (/^\/documents\/[^/]+$/.test(a)) {
      const data = pdf(st.pages.length), r = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || "");
      if (!r) return send(200, "application/pdf", data);
      const end = Math.min(+r[2] + 1, data.length);
      return send(206, "application/pdf", data.subarray(+r[1], end), { "Content-Range": `bytes ${r[1]}-${end - 1}/${data.length}`, ETag: '"x"' });
    }
    if (a.endsWith("/position")) return json(req.method === "GET" ? { page: 0, source: "none" } : {});
    if (a.endsWith("/tags")) return json({ tags: [], pages: st.pages.map((x) => ({ id: x.id, tags: [] })) });
    if (/\/thumbs\/\d+$/.test(a)) return send(200, "image/png", PNG);
    if ((m = a.match(/^\/edit\/docs\/[^/]+\/pages\/(\d+)$/))) {
      const n = +m[1], pg = st.pages[n - 1];
      if (req.method === "GET") {
        if (st.hold) await st.hold;
        if (st.down) return req.socket.destroy();
        st.gets++;
        return json({ doc_id: "nb-inbox", title: "inbox", path: "Notebooks", n, page_count: st.pages.length, page_id: pg.id, hash: pg.hash, editable: true, pages_editable: true,
          removed_count: 0, pdf_page: null, tablet_changed_at: null, typed: false, pen: { c: "rgb(0,0,0)", w: 3.6, o: 1 }, strokes: pg.strokes });
      }
      const b = JSON.parse(body);
      if (b.base_hash !== pg.hash) { st.posts.push({ n, status: 409 }); return json({ error: "the page changed" }, 409); }
      pg.strokes = [...pg.strokes.filter((s) => !b.erase.includes(s.id)), ...b.add.map((s) => {
        const xy = s.p.filter((_, i) => i % 3 < 2), xs = xy.filter((_, i) => !(i % 2)), ys = xy.filter((_, i) => i % 2);
        return { id: "2:" + ++seq, by: "editor", box: [Math.min(...xs), Math.min(...ys) - 4, Math.max(...xs) - Math.min(...xs), 8], seg: [{ c: "rgb(0,0,0)", w: 3.6, o: 1, p: xy }] };
      })];
      pg.hash = newHash();
      st.posts.push({ n, status: 200, add: b.add.length });
      if (st.lose) { st.lose = false; return req.socket.destroy(); }
      return json({ hash: pg.hash, edit_id: ++seq, added: b.add.length, erased: b.erase.length, texts: 0 });
    }
    return json({});
  }
  const server = http.createServer((q, r) => { answer(q, r).catch(() => r.destroy()); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  st.base = `http://127.0.0.1:${server.address().port}`;
  st.close = () => { server.closeAllConnections(); server.close(); };
  // strokes at height y the server has on page n (one drawn there must be there once)
  st.at = (n, y) => st.pages[n - 1].strokes.filter((s) => Math.abs(s.seg[0].p[1] - y) < 5).length;
  return st;
}

const until = async (fn, ms = 8000) => {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(40)) { const v = await Promise.resolve(fn()).catch(() => null); if (v) return Date.now() - t0 || 1; }
  return null;
};
const R = (page, r) => page.locator(`[data-r="${r}"]`);
// is there ink at page point x, y
const ink = (page, x, y) => page.evaluate(([x, y]) => {
  const c = document.querySelector('[data-r="base"]'), k = c.width / 1404, d = 4;
  const px = c.getContext("2d").getImageData(Math.round((x + 702) * k) - d, Math.round(y * k) - d, 2 * d + 1, 2 * d + 1).data;
  for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 128 && px[i] + px[i + 1] + px[i + 2] < 380) return true;
  return false;
}, [x, y]);
async function draw(page, y) {
  const b = await R(page, "live").boundingBox(), k = b.width / 1404;
  if (await R(page, "toolPen").getAttribute("aria-pressed") !== "true") await R(page, "toolPen").click();
  await page.mouse.move(b.x + 402 * k, b.y + y * k); await page.mouse.down();
  await page.mouse.move(b.x + 702 * k, b.y + y * k, { steps: 8 }); await page.mouse.up();
}
const kept = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("rmEdit.kept")).length);
const said = (page) => R(page, "saved").innerText();
const turn = async (page, d) => { const b = R(page, d > 0 ? "next" : "prev"); await ((await b.isVisible()) ? b : R(page, d > 0 ? "fwd" : "back")).click(); };

async function session(name, opts) {
  const st = await serve(), browser = await chromium.launch(), ctx = await browser.newContext(opts);
  const claims = JSON.stringify({ UserID: "admin", BrowserID: "e2e", Email: "", scopes: "sync15", Roles: ["Admin"], exp: Math.floor(Date.now() / 1000) + 3600, iss: "rmFake WEB", aud: ["web"] });
  const seed = await ctx.newPage();
  await seed.goto(st.base + "/robots.txt");
  await seed.evaluate((c) => { localStorage.setItem("currentUser", c); localStorage.setItem("authToken", "e2e"); }, claims);
  await seed.close();
  const errors = [];
  const tab = async () => {
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
    page.on("console", (m) => { if (m.type() === "error" && !/net::ERR_|409 \(Conflict\)/.test(m.text())) errors.push(m.text()); });
    page.on("dialog", (d) => d.accept().catch(() => {}));
    return page;
  };
  const down = async (v) => { st.down = v; if (v) await ctx.setOffline(true); else await ctx.setOffline(false); };
  return { name, st, browser, ctx, tab, errors, down, shot: (page, w) => page.screenshot({ path: `${out}/${name}-${w}.png` }) };
}
// the app is kept in the browser once its worker has the page
const appKept = (page) => until(() => page.evaluate(async () => !!navigator.serviceWorker.controller && !!(await caches.match("/", { cacheName: "rmfc-shell-v1" }))), 10000);

// this browser holds a picture of page n
const pictured = (page, n) => until(() => page.evaluate((k) => new Promise((done) => {
  const r = indexedDB.open("rmfc-pages", 1);
  r.onsuccess = () => { const q = r.result.transaction("kv").objectStore("kv").getKey(k); q.onsuccess = () => { r.result.close(); done(!!q.result); }; };
}), `img:nb-inbox:${n}`));

async function editor(name, opts) {
  const s = await session(name, opts), { st } = s;
  try {
    let page = await s.tab();
    st.delay = 150;  // each answer; a page needs several, one after the other
    const url = `${st.base}/documents/nb-inbox?page=1`;
    let t0 = Date.now();
    await page.goto(url);
    ok(await until(() => ink(page, -350, 300)), `${name}: first open: the page shows (${Date.now() - t0} ms at 150 ms per answer)`);
    ok(await until(async () => !(await R(page, "toolErase").isDisabled())), `${name}: its ink landed`);
    ok(await appKept(page), `${name}: the app is kept in the browser`);
    await until(() => st.gets >= 2);
    await sleep(500);

    // reopened while the server does not answer yet
    st.hold = gate();
    t0 = Date.now();
    await page.goto(url);
    const shown = await until(() => ink(page, -350, 300));
    ok(shown && Date.now() - t0 < 1500, `${name}: reopened: the page shows before the server answered (${Date.now() - t0} ms)`);
    ok(!(await R(page, "toolErase").isDisabled()), `${name}: reopened: it can be edited at once`);
    await draw(page, 700);
    ok(await ink(page, -150, 700) && st.posts.length === 0, `${name}: written on it, nothing sent yet`);
    st.tabletWrites(1, 1000);  // and the tablet wrote on it since
    st.hold.open(); st.hold = null;
    ok(await until(() => st.at(1, 700) === 1), `${name}: saved once the server answered`);
    ok(await until(() => ink(page, -350, 1000)) && st.at(1, 1000) === 1, `${name}: what the tablet wrote since shows and stays`);
    ok(await until(async () => (await kept(page)) === 0 && /Saved/.test(await said(page))), `${name}: nothing waits any more (${await said(page)})`);
    ok(st.posts.length === 1, `${name}: one save (${JSON.stringify(st.posts)})`);

    // page turns do not wait for the server
    await until(() => st.gets >= 5, 2500);
    st.delay = 1500;
    t0 = Date.now();
    await turn(page, 1);
    ok(await until(() => ink(page, -350, 360)) && Date.now() - t0 < 700, `${name}: the next page shows at once at 1.5 s per answer (${Date.now() - t0} ms)`);
    await draw(page, 700);
    await turn(page, 1);
    ok(await until(async () => /^3\/3$/.test(await R(page, "pageNo").innerText()), 700), `${name}: turned on without waiting for the save`);
    ok(await until(() => st.at(2, 700) === 1, 12000), `${name}: the stroke of the page left behind is saved to it`);
    st.delay = 0;
    await until(async () => (await kept(page)) === 0);

    // no connection
    await turn(page, -1); await turn(page, -1);
    await until(async () => /^1\/3$/.test(await R(page, "pageNo").innerText()));
    await sleep(900);
    st.posts.length = 0;
    await s.down(true);
    await page.reload();
    ok(await until(() => ink(page, -350, 300)), `${name}: offline: the app opens and shows the page`);
    ok(await ink(page, -150, 700) && await ink(page, -350, 1000), `${name}: offline: with all its ink`);
    await draw(page, 800);
    ok(await until(async () => /Kept on this device/.test(await said(page)), 12000), `${name}: offline: the bar says the stroke is kept (${await said(page)})`);
    ok(await page.locator(".Toastify__toast").count() === 0, `${name}: offline: no error messages on top of it`);
    await s.shot(page, "offline-page");
    await turn(page, 1);
    ok(await until(() => ink(page, -350, 360)), `${name}: offline: the next page shows`);
    await draw(page, 900);
    await turn(page, -1);
    ok(await until(() => ink(page, -150, 800)), `${name}: offline: back on the page, its new stroke is there`);
    await R(page, "done").click();
    ok(await until(() => page.locator('[data-testid="offline-bar"]').isVisible(), 12000), `${name}: offline: the file list says so`);
    ok(await until(async () => /Ink on 2 pages waits/.test(await page.locator('[data-testid="offline-bar"]').innerText()), 8000), `${name}: offline: and how much waits`);
    ok(await page.getByText("inbox").first().isVisible(), `${name}: offline: the files are listed`);
    await s.shot(page, "offline-list");
    await page.close();
    page = await s.tab();
    await page.goto(`${st.base}/documents/nb-inbox?page=2`);
    ok(await until(() => ink(page, -150, 900)), `${name}: offline: a new tab has the stroke of the closed one`);

    // back: the tablet wrote on page 1 meanwhile
    st.tabletWrites(1, 1100);
    await s.down(false);
    ok(await until(() => st.at(1, 800) === 1 && st.at(2, 900) === 1, 20000), `${name}: connection back: both pages' strokes are on the server`);
    ok(await until(async () => (await kept(page)) === 0, 20000), `${name}: connection back: nothing waits`);
    await sleep(500);
    ok(st.at(1, 800) === 1 && st.at(2, 900) === 1 && st.at(1, 1100) === 1 && st.at(1, 700) === 1, `${name}: connection back: each stroke once, the tablet's kept (${JSON.stringify(st.posts)})`);

    // the save arrives, its answer does not
    st.posts.length = 0; st.lose = true;
    await draw(page, 1200);
    ok(await until(() => st.posts.length > 0) && await until(async () => (await kept(page)) === 0, 25000), `${name}: a lost answer: settled in the end`);
    ok(st.at(2, 1200) === 1, `${name}: a lost answer: the stroke is on the server once (${st.at(2, 1200)})`);

    // a deploy: other scripts, the old ones gone from the server
    st.build = 1;
    await page.goto(url);
    ok(await until(() => ink(page, -350, 300)), `${name}: after a deploy the page still opens`);
    ok(await until(() => page.evaluate(async () => /\.b1\.js/.test(await (await caches.match("/", { cacheName: "rmfc-shell-v1" })).text()))), `${name}: the new build is fetched behind it`);
    await page.goto(url);
    ok(await until(() => ink(page, -350, 300)) && await page.evaluate(() => !!document.querySelector('script[src*=".b1.js"]')), `${name}: and used from the next open on`);
    st.build = 2;  // two deploys on, and the browser lost the kept scripts but not the page
    await page.evaluate(async () => { const c = await caches.open("rmfc-shell-v1"); for (const k of await c.keys()) if (/index-.*\.js/.test(k.url)) await c.delete(k); });
    await page.goto(url);
    ok(await until(() => ink(page, -350, 300), 15000), `${name}: a kept page whose scripts are gone gets the new one`);
  } finally {
    ok(s.errors.filter((e) => !/404/.test(e)).length === 0, `${name}: no errors in the console ${JSON.stringify(s.errors.slice(0, 4))}`);
    await s.browser.close(); st.close();
  }
}

// the phone reads pictures of its pages; the editor is behind Write
async function phone(name, opts) {
  const s = await session(name, opts), { st } = s;
  try {
    let page = await s.tab();
    st.delay = 150;
    const url = `${st.base}/documents/nb-inbox?page=1`;
    const reader = page.locator('[data-testid="mobile-reader"]');
    const drawn = (p) => until(() => p.locator('[data-testid="page-now"] canvas').isVisible(), 10000);
    const swipe = async (p, d) => {
      const c = await s.ctx.newCDPSession(p), x = d > 0 ? 320 : 80;
      await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: 400 }] });
      await c.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x - 200 * d, y: 402 }] });
      await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    // the saved picture stands exactly where the page is drawn (2026-12-28: it hung at the top and then jumped)
    const box = (sel) => page.locator(sel).first().boundingBox();
    const near = (a, b) => !!a && !!b && ["x", "y", "width"].every((k) => Math.abs(a[k] - b[k]) < 1.5);
    const where = (b) => b && `${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.width)}`;
    let t0 = Date.now();
    await page.goto(url);
    ok(await drawn(page), `${name}: first open: the page is drawn (${Date.now() - t0} ms at 150 ms per answer)`);
    await sleep(700);
    await swipe(page, 1);
    ok(await until(async () => (await reader.getAttribute("data-page")) === "2") && await drawn(page), `${name}: a swipe turns the page`);
    ok(await appKept(page), `${name}: the app is kept in the browser`);
    ok(await pictured(page, 1) && await pictured(page, 2), `${name}: both pages' pictures are kept`);
    st.delay = 1000;
    t0 = Date.now();
    await page.goto(url);
    ok(await until(() => page.locator('[data-testid="page-peek"]').first().isVisible(), 1500), `${name}: reopened at 1 s per answer: the page as last drawn shows (${Date.now() - t0} ms)`);
    const kept1 = await box('[data-testid="page-peek"]');
    ok(await drawn(page) && await until(async () => (await page.locator('[data-testid="page-peek"]').count()) === 0), `${name}: then the real one replaces it`);
    const real = await box('[data-testid="page-now"] canvas');
    ok(near(kept1, real), `${name}: in the same place (${where(kept1)} -> ${where(real)})`);
    st.delay = 0;
    await sleep(500);
    await s.down(true);
    await page.reload();
    ok(await until(() => page.locator('[data-testid="page-peek"]').first().isVisible()), `${name}: offline: the page shows`);
    ok(await until(async () => (await reader.getAttribute("data-pages")) === "3", 15000), `${name}: offline: it knows how many pages there are`);
    await sleep(4000);
    ok(near(await box('[data-testid="page-peek"]'), real), `${name}: offline: it stays in that place (${where(await box('[data-testid="page-peek"]'))})`);
    await s.shot(page, "offline-page");
    await swipe(page, 1);
    ok(await until(async () => (await reader.getAttribute("data-page")) === "2") && await until(() => page.locator('[data-testid="page-peek"]').first().isVisible()), `${name}: offline: a swipe turns to the next one`);
    await swipe(page, 1);
    ok(await until(() => page.getByText("not kept on this device yet").isVisible()), `${name}: offline: a page never seen says so`);
    await s.shot(page, "offline-unseen");
    await s.down(false);
    ok(await until(() => page.locator('[data-testid="page-now"] canvas').isVisible(), 25000), `${name}: connection back: the real page`);
    // write on it without a connection
    await swipe(page, -1);
    await until(async () => (await reader.getAttribute("data-page")) === "2");
    await sleep(1500);
    await page.locator('[data-testid="page-area"]').tap();
    await s.down(true);
    await page.getByLabel("Write on this page").tap();
    ok(await until(() => ink(page, -350, 360)), `${name}: offline: the editor opens with the page's ink`);
    await draw(page, 700);
    ok(await until(async () => /Kept on this device/.test(await said(page)), 12000), `${name}: offline: the stroke is kept (${await said(page)})`);
    await s.shot(page, "offline-write");
    await s.down(false);
    ok(await until(() => st.at(2, 700) === 1, 20000), `${name}: connection back: it is on the server`);
    ok(await until(async () => (await kept(page)) === 0) && st.at(2, 700) === 1, `${name}: connection back: once`);
  } finally {
    ok(s.errors.length === 0, `${name}: no errors in the console ${JSON.stringify(s.errors.slice(0, 4))}`);
    await s.browser.close(); st.close();
  }
}

const cases = {
  mac: () => editor("mac", { viewport: { width: 1280, height: 820 }, colorScheme: "dark" }),
  ipad: () => editor("ipad", { ...devices["iPad Pro 11"], colorScheme: "light" }),
  phone: () => phone("phone", { ...devices["Pixel 7"], colorScheme: "dark" }),
};
const only = process.env.ONLY?.split(",");
await Promise.all(Object.entries(cases).filter(([n]) => !only || only.includes(n)).map(([n, f]) => f().catch((e) => ok(false, `${n}: ${e.message.split("\n")[0]}`))));
console.log(failed ? `${failed} failed · screenshots in ${out}` : `all passed · screenshots in ${out}`);
process.exit(failed ? 1 : 0);
