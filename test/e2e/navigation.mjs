// End-to-end check that every view of the web UI has its own address and that the browser's Back, Forward
// and reload follow it, in a real browser against a real server (the rmfakecloud binary on an empty temporary
// library). Only the notebook "inbox" and the edit routes are played by this script: they are rm-pages'.
//   npx pnpm@9 -C ui build && CGO_ENABLED=0 go build -o /tmp/rmfc ./cmd/rmfakecloud && RMFC_BIN=/tmp/rmfc node test/e2e/navigation.mjs
//   (ONLY=phone,slow,write,ipad,mac,automation,button for some cases; screenshots in OUT, default /tmp/navigation)
import { chromium, devices } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const out = process.env.OUT || "/tmp/navigation";
const bin = process.env.RMFC_BIN;
if (!bin) throw new Error("set RMFC_BIN to the rmfakecloud binary (see the top of this file)");
fs.mkdirSync(out, { recursive: true });
let failed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// n pages, each with a black bar whose height says which one it is
function pdf(n) {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${Array.from({ length: n }, (_, i) => `${3 + 2 * i} 0 R`).join(" ")}] /Count ${n} >>`];
  for (let i = 0; i < n; i++) {
    const c = `0 g 100 ${1600 - 200 * i} 1200 60 re f`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1404 1872] /Contents ${4 + 2 * i} 0 R >>`, `<< /Length ${c.length} >>\nstream\n${c}\nendstream`);
  }
  let s = "%PDF-1.4\n";
  const offs = objs.map((o, i) => { const at = s.length; s += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; }), xref = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(s, "latin1");
}
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==", "base64");
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });

async function server() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rmfc-nav-"));
  const port = await freePort(), mqtt = await freePort();
  const env = { PATH: process.env.PATH, HOME: dir, DATADIR: dir, PORT: String(port), MQTT_PORT: String(mqtt), JWT_SECRET_KEY: "e2e", STORAGE_URL: `http://127.0.0.1:${port}`, LOGLEVEL: "warn" };
  execFileSync(bin, ["setuser", "-u", "admin", "-p", "pw", "-s"], { env, stdio: "ignore" });
  const proc = spawn(bin, [], { env, stdio: "ignore", cwd: dir });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { await fetch(base); break; } catch (e) { if (i > 100) throw new Error("server did not start"); await sleep(50); }
  }
  const jwt = await (await fetch(`${base}/ui/api/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "admin", password: "pw" }) })).text();
  const call = async (method, p, body) => {
    const form = body instanceof FormData;
    const r = await fetch(`${base}/ui/api${p}`, { method, headers: { Authorization: `Bearer ${jwt}`, ...(form ? {} : { "Content-Type": "application/json" }) }, body: form ? body : body && JSON.stringify(body) });
    if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`);
    return r.json().catch(() => null);
  };
  const upload = async (name, parent) => {
    const fd = new FormData();
    fd.append("parent", parent);
    fd.append("file", new Blob([pdf(4)], { type: "application/pdf" }), `${name}.pdf`);
    await call("POST", "/documents/upload", fd);
  };
  const folder = async (name, parentId = "") => (await call("POST", "/folders", { name, parentId })).ID;
  const reports = await folder("Reports"), inner = await folder("Inner", reports), old = await folder("Old");
  for (let i = 0; i < 24; i++) await upload(`Paper ${String.fromCharCode(65 + i)}`, reports);
  await upload("Deep paper", inner);
  await upload("Thrown away", old);
  const ids = {};
  const walk = (l) => { for (const e of l || []) { ids[e.name] = e.id; walk(e.children); } };
  walk((await call("GET", "/documents")).Entries);
  await call("POST", `/documents/${ids["Paper C"]}/tags`, { add: ["keep"] });
  await call("POST", "/documents/move", { ids: [ids["Thrown away"]], parentId: "trash" });
  const { revision } = await call("GET", "/automation");
  const { rules } = await call("PUT", "/automation", { revision, settings: { enabled: true, mode: "dry", intervalMinutes: 60 }, rules: [{ id: "", name: "Keep papers", enabled: true,
    when: { subject: "document", in: [{ id: reports, kind: "folder", name: "Reports" }], trigger: { type: "tag_is", tag: "keep" } },
    conditions: [], actions: [{ type: "move", to: { id: old, name: "Old" } }] }] });
  const claims = Buffer.from(jwt.split(".")[1], "base64url").toString();
  return { base, call, login: { token: jwt, user: claims }, reports, inner, ids, rule: rules[0].id, stop: () => { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

// the notebook "Notebooks / inbox" and the edit routes
async function notebook(ctx, saved) {
  const line = (y) => ({ id: "1:" + y, by: "tablet", box: [-500, y - 4, 300, 8], seg: [{ c: "rgb(0,0,0)", w: 3.6, o: 1, p: [-500, y, -200, y] }] });
  const pages = [0, 1, 2, 3].map((i) => ({ id: "p" + i, hash: crypto.randomBytes(32).toString("hex"), strokes: [line(300 + 100 * i)] }));
  const at = "2026-12-01T10:00:00Z";
  await ctx.route("**/ui/api/documents", async (r) => {
    if (r.request().method() !== "GET") return r.continue();
    const tree = await (await r.fetch()).json();
    tree.Entries.push({ id: "f-nb", name: "Notebooks", isFolder: true, lastModified: at, children: [{ id: "nb-inbox", name: "inbox", type: "notebook", lastModified: at, size: 1 }] });
    return r.fulfill({ json: tree });
  });
  await ctx.route(/\/ui\/api\/documents\/nb-inbox/, (r) => {
    const p = new URL(r.request().url()).pathname;
    if (p.endsWith("/position")) return r.fulfill({ json: { page: 0, source: "none" } });
    if (p.endsWith("/tags")) return r.fulfill({ json: { tags: [], pages: pages.map((x) => ({ id: x.id, tags: [] })) } });
    return r.fulfill({ body: pdf(4), contentType: "application/pdf" });
  });
  await ctx.route(/\/ui\/api\/edit\/docs\//, (r) => {
    const p = new URL(r.request().url()).pathname, m = p.match(/nb-inbox\/pages\/(\d+)$/);
    if (/\/thumbs\//.test(p)) return r.fulfill({ body: PNG, contentType: "image/png" });
    if (!m) return r.fulfill({ json: { editable: false } });
    const n = +m[1], pg = pages[n - 1];
    if (r.request().method() === "POST") {
      const b = r.request().postDataJSON();
      saved.push({ n, add: b.add.length });
      pg.hash = crypto.randomBytes(32).toString("hex");
      return r.fulfill({ json: { hash: pg.hash, edit_id: saved.length, added: b.add.length, erased: 0, texts: 0 } });
    }
    return r.fulfill({ json: { doc_id: "nb-inbox", title: "inbox", path: "Notebooks", n, page_count: 4, page_id: pg.id, hash: pg.hash, editable: true, pages_editable: true, removed_count: 0,
      pdf_page: null, tablet_changed_at: null, typed: false, pen: { c: "rgb(0,0,0)", w: 3.6, o: 1 }, strokes: pg.strokes } });
  });
}

// where the browser is: the address and what is drawn, which must agree
const look = (page) => page.evaluate(() => {
  const reader = document.querySelector('[data-testid="mobile-reader"]'), ed = document.querySelector(".ink-ed"), field = document.querySelector('input[aria-label="Page number"]');
  const no = ed?.querySelector('[data-r="pageNo"]')?.textContent.match(/\d+/);
  return { url: location.pathname + location.search, editor: !!ed, page: no ? +no[0] : reader ? +reader.dataset.page : field ? +field.value : null,
    folder: !document.querySelector(".file-pane") ? null : [...document.querySelectorAll(".breadcrumbs button")].pop()?.innerText,
    files: document.querySelectorAll(".filelist-item").length };
});
async function session(name, opts) {
  const lines = [], errors = [], saved = [];
  const ok = (cond, what) => { lines.push(`${cond ? "ok  " : "FAIL"} ${name}: ${what}`); if (!cond) failed++; };
  const srv = await server();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ reducedMotion: "reduce", serviceWorkers: "block", ...opts });
  await notebook(ctx, saved);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  page.on("response", (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`); });
  // is: waits until the view is the one asked for
  const is = async (want, what) => {
    let v;
    for (let i = 0; i < 60; i++) {
      v = await look(page).catch(() => ({}));
      if (Object.entries(want).every(([k, x]) => (x instanceof RegExp ? x.test(v[k]) : v[k] === x))) return ok(true, what);
      await sleep(100);
    }
    ok(false, `${what}: wanted ${JSON.stringify(want, (k, x) => (x instanceof RegExp ? String(x) : x))}, got ${JSON.stringify(v)}`);
    await page.screenshot({ path: `${out}/${name}-fail-${failed}.png` });
  };
  const s = { name, page, ctx, srv, ok, is, saved, back: () => page.evaluate(() => history.back()), forward: () => page.evaluate(() => history.forward()),
    shot: (n) => page.screenshot({ path: `${out}/${name}-${n}.png` }),
    row: (t) => page.locator(".filelist-item").filter({ hasText: t }).locator(".filelist-name").first() };
  try {
    // a link opened while logged out comes back to that link after the login
    const first = `/documents/${srv.reports}?tag=keep`;
    await page.goto(srv.base + first);
    await page.locator("input").first().fill("admin");
    await page.locator('input[type="password"]').fill("pw");
    await page.locator('button[type="submit"]').click();
    await is({ url: first, folder: "Reports", files: 1 }, "login returns to the filtered folder that was asked for");
    await cases[name](s);
  } catch (e) {
    ok(false, `stopped: ${e.message.split("\n").slice(0, 4).join(" | ")}`);
    await page.screenshot({ path: `${out}/${name}-stopped.png` }).catch(() => {});
  }
  ok(errors.length === 0, `no page errors ${JSON.stringify(errors.slice(0, 4))}`);
  await browser.close();
  srv.stop();
  console.log(lines.join("\n"));
}

async function swipe(page, dx) {
  const { width, height } = page.viewportSize(), y = height / 2, x = width / 2 - dx / 2;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let i = 1; i <= 4; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / 4, y }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}
const scrolled = (page) => page.evaluate(() => Math.max(...[...document.querySelectorAll("*")].filter((e) => e.querySelector(".file-pane")).map((e) => e.scrollTop)));

const cases = {
  // Mike's own words, 2026-12-29: folder, notebook, two pages on; Back, Back, Back is the folder again
  async phone(s) {
    const { page, ok, is, srv, back, forward } = s, doc = `/documents/${srv.ids["Paper C"]}`, dir = `/documents/${srv.reports}`;
    await page.goto(`${srv.base}/documents`);
    await s.row("Reports").click();
    await is({ url: dir, folder: "Reports" }, "a folder has its address");
    await s.row("Paper C").scrollIntoViewIfNeeded();
    await sleep(200);
    const y = await scrolled(page);
    ok(y > 100, `the list is scrolled (${y})`);
    await s.row("Paper C").tap();
    await is({ url: `${doc}?page=1`, page: 1 }, "a file opens on page 1");
    await page.locator('[data-testid="page-now"] canvas').waitFor();
    await swipe(page, -200);
    await is({ url: `${doc}?page=2`, page: 2 }, "swipe: page 2 has its address");
    await swipe(page, -200);
    await is({ url: `${doc}?page=3`, page: 3 }, "swipe: page 3");
    await sleep(1000); // the place to resume is saved
    await back();
    await is({ url: `${doc}?page=2`, page: 2 }, "Back: page 2");
    await s.shot("back-page2");
    await back();
    await is({ url: `${doc}?page=1`, page: 1 }, "Back: page 1");
    await back();
    await is({ url: dir, folder: "Reports", page: null }, "Back: the folder");
    await s.shot("back-folder");
    const y2 = await scrolled(page);
    ok(Math.abs(y2 - y) < 3, `the list is where it was (${y} → ${y2})`);
    await forward();
    await is({ url: `${doc}?page=1`, page: 1 }, "Forward: the file again");
    await back();
    await is({ folder: "Reports" }, "and Back");
    await s.row("Paper C").tap();
    await is({ url: `${doc}?page=3`, page: 3 }, "going Back page by page did not lose the place: it resumes on page 3");
    await swipe(page, 200);
    await is({ page: 2 }, "swipe back a page");
    await page.reload();
    await is({ url: `${doc}?page=2`, page: 2 }, "a reload stays on the page");
    await page.locator('[data-testid="page-now"] canvas').waitFor();
    await page.locator('[data-testid="page-area"]').tap();
    await page.getByLabel("Back to folder").tap();
    await is({ url: dir, folder: "Reports" }, "‹ after a reload: the folder");
    await back();
    await is({ url: "/documents", folder: "My Files" }, "then Back leaves the folder, not into the file again");
    await page.goto(`${srv.base}${doc}?page=4`);
    await is({ url: `${doc}?page=4`, page: 4 }, "a link to page 4 opens page 4");
    await page.locator('[data-testid="page-now"] canvas').waitFor();
    await page.locator('[data-testid="page-area"]').tap();
    await page.getByLabel("Back to folder").tap();
    await is({ url: dir, folder: "Reports" }, "‹ from a link: the file's folder");
  },
  // a file this browser never opened, slow to load, resumes where it was read elsewhere
  async slow(s) {
    const { page, ok, is, srv } = s, id = srv.ids["Paper D"], puts = [];
    await srv.call("PUT", `/documents/${id}/position`, { page: 3, pages: 4 });
    await s.ctx.route(new RegExp(`/ui/api/documents/${id}(\\?|$)`), async (r) => { await sleep(3000); await r.continue(); });
    page.on("request", (r) => { if (r.method() === "PUT") puts.push(r.postData()); });
    await page.goto(`${srv.base}/documents/${id}`);
    await page.locator('[data-testid="page-now"] canvas').waitFor({ timeout: 20000 });
    await is({ url: `/documents/${id}?page=3`, page: 3 }, "a slow file resumes on page 3");
    await sleep(1500);
    ok(puts.every((b) => JSON.parse(b).page === 3), `and page 3 stays the saved place ${puts}`);
  },
  // the phone's editor over its reader
  async write(s) {
    const { page, is, srv, back } = s, nb = "/documents/nb-inbox";
    await page.goto(`${srv.base}/documents/f-nb`);
    await s.row("inbox").tap();
    await is({ url: `${nb}?page=1`, page: 1 }, "the notebook opens");
    const write = async () => { await page.locator('[data-testid="page-now"] canvas').waitFor(); await page.locator('[data-testid="page-area"]').tap(); await page.getByLabel("Write on this page").tap(); };
    await write();
    await is({ url: `${nb}?page=1&edit=1`, editor: true }, "Write opens the editor");
    await s.shot("editor");
    await back();
    await is({ url: `${nb}?page=1`, editor: false, page: 1 }, "Back closes it");
    if (!(await page.getByLabel("Write on this page").isVisible().catch(() => false))) await page.locator('[data-testid="page-area"]').tap();
    await page.getByLabel("Write on this page").tap();
    await is({ editor: true }, "Write again");
    await page.locator('.ink-ed [data-r="done"]').tap();
    await is({ url: `${nb}?page=1`, editor: false }, "Done closes it");
    await back();
    await is({ url: "/documents/f-nb", folder: "Notebooks" }, "one Back after Done: the folder");
  },
  // the one-screen reader and editor
  async ipad(s) {
    const { page, ok, is, srv, saved, back, forward } = s, nb = "/documents/nb-inbox";
    await page.goto(`${srv.base}/documents/f-nb`);
    await s.row("inbox").click();
    await is({ url: `${nb}?page=1`, page: 1, editor: true }, "the notebook opens");
    await sleep(700);
    const next = page.locator('.ink-ed [data-r="next"]:visible, .ink-ed [data-r="fwd"]:visible').first();
    await next.click();
    await is({ url: `${nb}?page=2`, page: 2 }, "page 2");
    await next.click();
    await is({ url: `${nb}?page=3`, page: 3 }, "page 3");
    await back();
    await is({ url: `${nb}?page=2`, page: 2 }, "Back: page 2");
    await s.shot("back-page2");
    await forward();
    await is({ url: `${nb}?page=3`, page: 3 }, "Forward: page 3");
    await back(); await back();
    await is({ url: `${nb}?page=1`, page: 1 }, "Back twice at once: page 1");
    await next.click();
    await is({ page: 2 }, "page 2 again");
    await sleep(700);
    await page.locator('.ink-ed [data-r="toolPen"]').click();
    const b = await page.locator('.ink-ed [data-r="page"]').boundingBox();
    await page.mouse.move(b.x + 200, b.y + 400); await page.mouse.down(); await page.mouse.move(b.x + 260, b.y + 420, { steps: 6 }); await page.mouse.up();
    await back();
    await is({ url: `${nb}?page=1`, page: 1 }, "Back right after a stroke: page 1");
    for (let i = 0; i < 50 && !saved.length; i++) await sleep(100);
    ok(saved.length === 1 && saved[0].n === 2 && saved[0].add === 1, `the stroke is saved on its own page ${JSON.stringify(saved)}`);
    await next.click();
    await is({ page: 2 }, "page 2");
    await page.locator('.ink-ed [data-r="done"]').click();
    await is({ url: "/documents/f-nb", folder: "Notebooks", editor: false }, "‹ from page 2: the folder");
  },
  async mac(s) {
    const { page, ok, is, srv, back, forward } = s, dir = `/documents/${srv.reports}`, doc = `/documents/${srv.ids["Paper C"]}`;
    const tree = (t) => page.locator(".documents-tree").getByText(t, { exact: true });
    await s.row("Paper C").click();
    await is({ url: `${doc}?page=1`, page: 1 }, "a file opens from the filtered folder");
    await page.getByLabel("Next page").click();
    await is({ url: `${doc}?page=2`, page: 2 }, "Next: page 2");
    await page.getByLabel("Page number").fill("4");
    await page.getByLabel("Page number").press("Enter");
    await is({ url: `${doc}?page=4`, page: 4 }, "a page number typed: page 4");
    await back();
    await is({ url: `${doc}?page=2`, page: 2 }, "Back: page 2, the one before");
    await back(); await back();
    await is({ url: `${dir}?tag=keep`, folder: "Reports", files: 1 }, "Back: the folder with its filter");
    await forward();
    await is({ url: `${doc}?page=1`, page: 1 }, "Forward: the file");
    await page.locator(".breadcrumbs").getByRole("button", { name: "Reports", exact: true }).click();
    await is({ url: `${dir}?tag=keep`, files: 1 }, "the folder in the file's path: back to the filtered view");
    await page.goto(`${srv.base}/documents`);
    await is({ url: "/documents", folder: "My Files" }, "My Files");
    const h = await page.evaluate(() => history.length);
    await tree("Reports").click();
    await is({ url: dir, folder: "Reports", files: 25 }, "a folder clicked in the tree");
    await s.row("Inner").click();
    await is({ url: `/documents/${srv.inner}`, folder: "Inner", files: 1 }, "a folder inside it");
    await sleep(300);
    ok((await page.evaluate(() => history.length)) === h + 2, "each folder opened is one entry in the history");
    ok(await tree("Deep paper").isVisible(), "the tree unfolds to it");
    await page.locator(".documents-tree").hover();
    await page.mouse.wheel(0, 5000);
    await tree("Trash").click();
    await is({ url: "/documents/trash", folder: "Trash", files: 1 }, "the Trash has its own address");
    await page.reload();
    await is({ url: "/documents/trash", folder: "Trash", files: 1 }, "and a reload stays there");
    await s.shot("trash");
    await back();
    await is({ url: `/documents/${srv.inner}`, folder: "Inner" }, "Back: Inner");
    await back();
    await is({ url: dir, folder: "Reports" }, "Back: Reports");
    await back();
    await is({ url: "/documents", folder: "My Files" }, "Back: My Files");
    await tree("Reports").click();
    await is({ folder: "Reports" }, "Reports");
    await tree("Reports").click();
    await sleep(200);
    ok(await tree("Paper A").count() === 0, "a click on the folder shown folds it in the tree");
    await page.goto(`${srv.base}/documents/not-there`);
    await is({ url: "/documents", folder: "My Files" }, "an address of nothing goes to My Files");
  },
  async automation(s) {
    const { page, ok, srv, back } = s;
    const editor = async (want) => { for (let i = 0; i < 40; i++) { if ((await page.locator(".ao-drawer.open, .ao-drawer.on, [role=dialog]:visible").count() > 0) === want) return true; await sleep(100); } return false; };
    await page.goto(`${srv.base}/automation`);
    await page.getByRole("tab", { name: "Runs" }).click();
    ok(page.url().endsWith("/automation?tab=runs"), "a tab has its address");
    await page.reload();
    ok(await page.getByRole("tab", { name: "Runs" }).getAttribute("aria-selected") === "true", "a reload keeps the tab");
    await page.goto(`${srv.base}/automation?rule=${srv.rule}`);
    ok(await editor(true), "a link to a rule opens it");
    await s.shot("rule");
    await page.keyboard.press("Escape");
    ok(await editor(false) && !page.url().includes("rule="), "Escape closes it");
    await page.getByRole("button", { name: "+ New" }).click();
    ok(await editor(true) && page.url().includes("rule=new"), "+ New has its address");
    await back();
    ok(await editor(false) && !page.url().includes("rule="), "Back closes the editor");
  },
};
// The browser's own Back button, which skips entries it thinks the page added by itself (history.back() does
// not): an extension presses it. A link opened, nothing tapped, two swipes, then Back.
async function backButton() {
  const name = "back button", ok = (cond, what) => { console.log(`${cond ? "ok  " : "FAIL"} ${name}: ${what}`); if (!cond) failed++; };
  const srv = await server(), ext = fs.mkdtempSync(path.join(os.tmpdir(), "rmfc-ext-"));
  fs.writeFileSync(path.join(ext, "manifest.json"), '{"manifest_version":3,"name":"back","version":"1","permissions":["tabs"],"background":{"service_worker":"s.js"}}');
  fs.writeFileSync(path.join(ext, "s.js"), "self.ready = 1");
  const { defaultBrowserType, ...px } = devices["Pixel 7"];
  const ctx = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, ...px, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  try {
    const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker");
    const { token, user } = srv.login;
    await ctx.addCookies([{ name: ".Authrmfakecloud", value: token, url: srv.base }]);
    await ctx.addInitScript(([u, t]) => { localStorage.setItem("currentUser", u); localStorage.setItem("authToken", t); }, [user, token]);
    const page = await ctx.newPage(), doc = `/documents/${srv.ids["Paper C"]}`;
    // no evaluate() before the swipes: it counts as a touch
    const at = async (n) => { for (let i = 0; i < 80 && !page.url().endsWith(`${doc}?page=${n}`); i++) await sleep(100); return page.url().endsWith(`${doc}?page=${n}`); };
    await page.goto(`${srv.base}${doc}?page=1`);
    await sleep(2500);
    for (const n of [2, 3]) { await swipe(page, -200); ok(await at(n), `a swipe alone turns to page ${n}`); await sleep(500); }
    for (const n of [2, 1]) {
      await sw.evaluate(async () => { const t = (await chrome.tabs.query({})).pop(); await chrome.tabs.goBack(t.id); });
      ok(await at(n), `the Back button shows page ${n} (${page.url().replace(srv.base, "")})`);
    }
  } catch (e) { ok(false, `stopped: ${e.message.split("\n")[0]}`); }
  await ctx.close();
  srv.stop();
  fs.rmSync(ext, { recursive: true, force: true });
}
const phone = devices["Pixel 7"], opts = { phone, slow: phone, write: phone, ipad: devices["iPad Pro 11"], mac: { viewport: { width: 1280, height: 800 } }, automation: { viewport: { width: 1280, height: 800 } } };
const only = process.env.ONLY ? process.env.ONLY.split(",") : [...Object.keys(cases), "button"];
await Promise.all(only.map((n) => n === "button" ? backButton() : session(n, n === "ipad" ? { ...opts[n], defaultBrowserType: undefined } : opts[n])));
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
