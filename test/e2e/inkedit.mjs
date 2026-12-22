// End-to-end check of the viewer's edit mode (rm Edit) in a real browser, on a Mac window, an
// iPad and a phone: the Write button shows only on writable notebooks, the editor draws the page,
// a pen stroke, an eraser drag, typed text and a ☑ tap each save by themselves (no Save button),
// undo after a save calls the undo route, Done goes back to the viewer, which fetches the PDF again.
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
  let hash = "a".repeat(64), editId = 0;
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
    if ((m = p.match(/^\/edit\/docs\/([^/]+)\/pages\/(\d+)(\/undo)?$/))) {
      const n = +m[2];
      if (req.method() === "GET") {
        return json({ doc_id: m[1], title: "inbox", path: "Notebooks", n, page_count: 2, page_id: "p" + n, hash,
          editable: true, pdf_page: null, tablet_changed_at: null, pen: { c: "rgb(0,0,0)", w: 3.6, o: 1 },
          strokes: [stroke("1:10", -500, 300), stroke("1:11", -500, 404)] });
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
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  page.on("response", (r) => { if (r.status() >= 400 && !r.url().includes("/glitchtip")) errors.push(`HTTP ${r.status()} ${r.url()}`); });
  const log = [];
  if (live) await page.route("**/*", (r) => (r.request().method() === "GET" || r.request().method() === "HEAD" ? r.continue() : r.abort()));
  else await mockApi(page, log);
  return { browser, page, errors, log, name };
}

const waitSaves = async (s, k) => {
  for (let i = 0; i < 60 && s.log.filter((x) => !x.path.endsWith("/undo")).length < k; i++) await s.page.waitForTimeout(100);
  return s.log.filter((x) => !x.path.endsWith("/undo"));
};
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
    ok(await page.getByLabel("Write on this page").count() === 0, `${name}: no Write button on a PDF`);
    await page.goto(`${base}/documents/nb-ideas?page=1`);
    await page.waitForTimeout(1500);
    ok(await page.getByLabel("Write on this page").count() === 0, `${name}: no Write button on Notebooks / Ideas`);
  }
  await page.goto(`${base}/documents/${doc}?page=1`);
  await page.getByLabel("Write on this page").first().click({ timeout: 15000 });
  await page.locator('[data-testid="ink-editor"] [data-r="msg"]').filter({ hasText: /strokes/ }).waitFor({ state: "attached", timeout: 15000 });
  ok(page.url().includes("edit=1"), `${name}: ?edit=1 in the address`);
  ok(await page.locator('[data-r="save"]').count() === 0 && await page.getByText("Save", { exact: true }).count() === 0, `${name}: no Save button`);
  const mode = await page.locator(".ink-ed").getAttribute("class");
  ok(mode.includes(phone ? "phone" : ctxOpts.hasTouch ? "ipad" : "mac"), `${name}: layout ${mode}`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(wide <= 1, `${name}: no sideways scroll (${wide}px)`);
  await page.screenshot({ path: `${out}/${name}-open.png` });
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
  ["mac", { viewport: { width: 1280, height: 820 } }, false],
  ["ipad", { ...devices["iPad Pro 11"] }, false],
  ["phone", { ...devices["iPhone 13"] }, true],
];
for (const [name, opts, phone] of cases) {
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
