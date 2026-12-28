// End-to-end check of the file list's management actions in a real browser against a real server:
// it starts the rmfakecloud binary on an empty temporary library, so every change is really made
// and nothing outside that directory is touched.
//   npx pnpm@9 -C ui build && CGO_ENABLED=0 go build -o /tmp/rmfc ./cmd/rmfakecloud && RMFC_BIN=/tmp/rmfc node test/e2e/filelist.mjs
//   (ONLY=phone,mac for some cases; screenshots in OUT, default /tmp/filelist)
// Phone: tick files, select all, Move (search, new folder), Tag (partial tags, rule warning), Rename, Trash + Undo,
// Restore to the old folder or a picked one, Delete forever. Mac: the same bar in the toolbar, drag and drop with
// Undo, grid. series-*: "Week of ..." as one row, unfolded, ticked, dragged; filters saved, opened, renamed, removed.
// filter-*: progress and tags on the rows, the filter chips, back from a file. Every open control must be on screen, unobstructed and readable at rest and hovered.
import { chromium } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const out = process.env.OUT || "/tmp/filelist";
const bin = process.env.RMFC_BIN;
if (!bin) throw new Error("set RMFC_BIN to the rmfakecloud binary (see the top of this file)");
fs.mkdirSync(out, { recursive: true });
let failed = 0;
// no rm-pages here: opening a PDF asks /edit/docs whether it can be written on and gets a 503, which is left out of the errors
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
// a PDF of n empty pages
const pdf = (n) => {
  const kids = Array.from({ length: n }, (_, i) => `${i + 3} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj`);
  return Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[${kids.map((_, i) => `${i + 3} 0 R`).join(" ")}]/Count ${n}>>endobj\n${kids.join("\n")}\ntrailer<</Root 1 0 R>>\n%%EOF\n`);
};
const FILES = ["Week of 2026-12-21", "Weekly review", "Rogue-Model Breakout — Executive Summary", "Week 49 notes", "北京折叠"];

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });

// a server with Reports (5 PDFs, Read, To Read), Books, and a live rule "tag read -> move to Read"
async function server() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rmfc-e2e-"));
  const port = await freePort(), mqtt = await freePort();
  const env = { PATH: process.env.PATH, HOME: dir, DATADIR: dir, PORT: String(port), MQTT_PORT: String(mqtt), JWT_SECRET_KEY: "e2e", STORAGE_URL: `http://127.0.0.1:${port}`, LOGLEVEL: "warn" };
  execFileSync(bin, ["setuser", "-u", "admin", "-p", "pw", "-s"], { env, stdio: "ignore" });
  const log = fs.openSync(path.join(dir, "server.log"), "w");
  const proc = spawn(bin, [], { env, stdio: ["ignore", log, log], cwd: dir });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { await fetch(base); break; } catch (e) { if (i > 100) throw new Error("server did not start: " + fs.readFileSync(path.join(dir, "server.log"), "utf8")); }
    await new Promise((r) => setTimeout(r, 50));
  }
  const res = await fetch(`${base}/ui/api/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "admin", password: "pw" }) });
  const jwt = await res.text();
  const call = async (method, p, body) => {
    const r = await fetch(`${base}/ui/api${p}`, { method, headers: { Authorization: `Bearer ${jwt}`, ...(body instanceof FormData ? {} : { "Content-Type": "application/json" }) },
      body: body instanceof FormData ? body : body && JSON.stringify(body) });
    if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`);
    return r.json().catch(() => null);
  };
  const upload = async (name, parent, body) => {
    const fd = new FormData();
    fd.append("parent", parent);
    fd.append("file", new Blob([body], { type: "application/pdf" }), `${name}.pdf`);
    await call("POST", "/documents/upload", fd);
  };
  const folder = async (name, parentId = "") => (await call("POST", "/folders", { name, parentId })).ID;
  const reports = await folder("Reports"), read = await folder("Read", reports);
  const toRead = await folder("To Read", reports);
  await folder("Books");
  for (const f of [...FILES].reverse()) await upload(f, reports, PDF);
  const { revision } = await call("GET", "/automation");
  await call("PUT", "/automation", { revision, settings: { enabled: true, mode: "live", intervalMinutes: 60 }, rules: [{ id: "r1", name: "", enabled: true,
    when: { subject: "document", in: [{ id: reports, kind: "folder", name: "Reports" }], trigger: { type: "tag_is", tag: "read" } },
    conditions: [], actions: [{ type: "move", to: { id: read, name: "Read" } }] }] });
  // the library as {path: item}
  const library = async () => {
    const { Entries, Trash } = await call("GET", "/documents"), all = {};
    const walk = (l, at) => { for (const e of l || []) { all[at + e.name] = e; walk(e.children, `${at}${e.name}/`); } };
    walk(Entries, "/"); walk(Trash, "trash:/");
    return all;
  };
  return { base, jwt, call, library, upload, reports, toRead, stop: () => { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

async function session(name, opts) {
  const lines = [];
  const ok = (cond, what) => { lines.push(`${cond ? "ok  " : "FAIL"} ${name}: ${what}`); if (!cond) failed++; };
  const srv = await server();
  const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  const ctx = await browser.newContext({ reducedMotion: "reduce", serviceWorkers: "block", ...opts });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [], posts = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/\/edit\/docs\//.test(m.location().url)) errors.push("console: " + m.text()); });
  page.on("response", (r) => { if (r.status() >= 400 && !/\/glitchtip|\/edit\/docs\//.test(r.url())) errors.push(`HTTP ${r.status()} ${r.url()}`); });
  page.on("request", (r) => { if (r.method() !== "GET" && r.method() !== "HEAD") posts.push(`${r.method()} ${new URL(r.url()).pathname.replace("/ui/api", "")}`); });
  await page.goto(`${srv.base}/login`);
  await page.locator("input").first().fill("admin");
  await page.locator('input[type="password"]').fill("pw");
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  const s = { name, page, srv, ok, errors, posts, browser };
  try {
    await cases[name](s);
  } catch (e) {
    ok(false, `stopped: ${e.message.split("\n").slice(0, 4).join(" | ")}`);
    await page.screenshot({ path: `${out}/${name}-stopped.png` }).catch(() => {});
  }
  ok(errors.length === 0, `no page errors ${JSON.stringify(errors.slice(0, 4))}`);
  const ids = await page.evaluate(() => { const a = [...document.querySelectorAll("[id]")].map((e) => e.id); return a.filter((x, i) => a.indexOf(x) !== i); });
  ok(ids.length === 0, `no duplicate ids ${ids}`);
  await browser.close();
  srv.stop();
  console.log(lines.join("\n"));
}

const open = async (s, id) => { await s.page.goto(`${s.srv.base}/documents/${id}`); await s.page.locator(".filelist-item").first().waitFor(); };
const row = (s, t) => s.page.locator(".filelist-item").filter({ has: s.page.locator(".filelist-col-name", { hasText: new RegExp(`^${t}`) }) });
const tick = (s, t) => row(s, t).locator(".filelist-tick").click();
const button = (s, n) => s.page.getByRole("button", { name: n, exact: true });
const sheet = (s) => s.page.getByRole("dialog");
const gone = (s) => sheet(s).waitFor({ state: "detached" });
const undoBar = (s) => s.page.getByTestId("undo-bar");
const names = (s) => s.page.locator(".filelist-item .filelist-name").allInnerTexts();
const has = async (s, ...paths) => { const l = await s.srv.library(); return paths.every((p) => l[p]); };

// every visible control on screen, not covered by another one, and its label readable (contrast >= 3)
// at rest and hovered; the page no wider than the window
async function audit(s, label) {
  const { page, ok } = s;
  await page.waitForTimeout(350); // sheets slide in
  await page.screenshot({ path: `${out}/${s.name}-${label.replace(/\W+/g, "_")}.png` });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const scope = (await sheet(s).count()) ? '[role="dialog"]' : (await page.locator(".filter-menu.show").count()) ? ".filter-menu.show" : "body";
  const all = page.locator(`${scope} button:not(.btn-close):visible, ${scope} input:not(.btn-check):not([type=file]):visible, ${scope} label.btn:visible`), bad = [];
  const n = await all.count();
  for (let i = 0; i < n; i++) {
    const el = all.nth(i);
    for (const state of ["rest", "hover"]) {
      const r = await el.evaluate((e) => {
        const b = e.getBoundingClientRect(), x = b.x + b.width / 2, y = b.y + b.height / 2;
        for (let p = e.parentElement; p; p = p.parentElement) {   // scrolled out of its list is fine
          if (/(auto|scroll)/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth) { const q = p.getBoundingClientRect(); if (x < q.left || x > q.right || b.x < q.left - 1 || b.right > q.right + 1) return null; }
          if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) { const q = p.getBoundingClientRect(); if (y < q.top || y > q.bottom) return null; }
        }
        const rgba = (v) => { const m = (v.match(/[\d.]+/g) || []).map(Number); return [m[0] || 0, m[1] || 0, m[2] || 0, m.length > 3 ? m[3] : 1]; };
        const lum = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const layers = [];
        for (let p = e; p; p = p.parentElement) { const v = rgba(getComputedStyle(p).backgroundColor); if (v[3] > 0) { layers.push(v); if (v[3] >= 1) break; } }
        let bg = [15, 15, 15];
        for (const [r, g, bl, a] of layers.reverse()) bg = [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), bl * a + bg[2] * (1 - a)];
        const [l1, l2] = [lum(rgba(getComputedStyle(e).color)), lum(bg)].sort((p, q) => q - p);
        const top = document.elementFromPoint(x, y);
        return { name: (e.getAttribute("aria-label") || e.innerText || e.id || e.type).trim().slice(0, 24), off: b.x < -1 || b.y < -1 || b.right > innerWidth + 1 || b.bottom > innerHeight + 1,
          under: !!top?.closest('.file-actions, .undo-bar'), covered: !(top && (e.contains(top) || top.contains(e) || top.closest("label")?.contains(e))) && (top ? top.className : "nothing"), ratio: (l1 + 0.05) / (l2 + 0.05), disabled: e.disabled, box: e.type === "checkbox" };
      });
      if (!r) break;
      // rows under the fixed bar are reached by scrolling
      if (r.off) { bad.push(`${r.name} off screen`); break; }
      if (r.covered !== false && !(r.box && r.under)) { bad.push(`${r.name} covered by ${r.covered}`); break; }
      if (!r.disabled && !r.box && r.ratio < 3) bad.push(`${r.name} ${state} contrast ${r.ratio.toFixed(1)}`);
      if (state === "rest") await el.hover({ force: true, timeout: 1500 }).catch(() => {});
    }
  }
  await page.mouse.move(1, 1);
  ok(wide <= 0 && bad.length === 0, `${label}: ${n} controls on screen and readable ${wide > 0 ? `(${wide}px too wide)` : ""}${bad.length ? JSON.stringify(bad.slice(0, 6)) : ""}`);
}

const W = FILES.filter((f) => f.startsWith("Week"));
const cases = {
  async phone(s) {
    const { page, ok, srv } = s;
    await open(s, srv.reports);
    await audit(s, "list");
    const y = (await row(s, W[0]).boundingBox()).y;
    for (const w of W) await tick(s, w);
    ok(await page.getByText("3 selected").isVisible(), "3 selected");
    ok(Math.abs((await row(s, W[0]).boundingBox()).y - y) <= 1, "ticking a file does not move the rows");
    ok(await button(s, "Rename").isDisabled(), "Rename is off with 3 files");
    await audit(s, "selected");
    // the box above the list: all, then none
    await page.getByLabel("Select all").click();
    ok(await page.getByText("7 selected").isVisible(), "select all takes all 7");
    await page.getByLabel("Select all").click();
    ok(await page.locator(".file-actions").count() === 0, "again: none, the bar goes");
    // a tap on a row ticks it while something is ticked
    await tick(s, W[0]);
    await row(s, W[1]).locator(".filelist-col-name").click();
    ok(await page.getByText("2 selected").isVisible(), "a tap on a row ticks it");
    await tick(s, W[2]);

    // trash and undo
    await button(s, "Trash").click();
    await undoBar(s).waitFor();
    ok(await undoBar(s).innerText().then((t) => t.startsWith("3 items moved to Trash")), "trash says so");
    ok((await names(s)).length === 4 && await has(s, ...W.map((w) => `trash:/${w}`)), "3 files are in the Trash");
    ok(s.posts.filter((p) => p === "POST /documents/move").length === 1, "one request for 3 files");
    await audit(s, "trashed");
    await button(s, "Undo").click();
    await row(s, W[0]).waitFor();
    ok(await has(s, ...W.map((w) => `/Reports/${w}`)), "undo puts them back");

    // move, with a search
    await tick(s, W[0]); await tick(s, "Read");
    await button(s, "Move").click();
    await sheet(s).waitFor();
    const folders = await sheet(s).getByRole("option").allInnerTexts();
    ok(folders.length === 4 && !folders.some((f) => f === "Read"), `a folder cannot go into itself: ${folders.map((f) => f.replace(/\n/g, " "))}`);
    await audit(s, "move sheet");
    await sheet(s).getByLabel("Search folders").fill("boo");
    await sheet(s).getByRole("option", { name: "Books" }).click();
    await button(s, "Move to Books").click();
    await gone(s);
    ok(await has(s, `/Books/${W[0]}`, "/Books/Read"), "moved to Books");
    await button(s, "Undo").click();
    await row(s, W[0]).waitFor();
    // into a new folder
    await tick(s, W[0]);
    await button(s, "Move").click();
    await button(s, "New folder").click();
    await sheet(s).getByLabel("New folder name").fill("Weekly");
    await audit(s, "new folder");
    await button(s, "Create").click();
    await button(s, "Move to Weekly").click();
    await gone(s);
    ok(await has(s, `/Reports/Weekly/${W[0]}`), "moved into a folder made on the way");
    await button(s, "Undo").click();
    await row(s, W[0]).waitFor();

    // tags
    const lib = await srv.library();
    await srv.call("POST", `/documents/${lib[`/Reports/${W[0]}`].id}/tags`, { add: ["security"], remove: [] });
    for (const w of W) await tick(s, w);
    await tick(s, "To Read"); // a folder has no tags
    await button(s, "Tag").click();
    await sheet(s).getByText("security · 1 of 3").waitFor();
    await sheet(s).getByLabel("Add").fill("weekly");
    await button(s, "Add #weekly").click();
    await sheet(s).getByRole("button", { name: "Remove tag weekly" }).waitFor();
    await sheet(s).getByLabel("Add").fill("Read");
    ok(/#Read starts a rule/.test(await sheet(s).getByRole("status").innerText()), "warns that #read starts a rule");
    await audit(s, "tag sheet");
    await sheet(s).getByRole("button", { name: "Remove tag security" }).click();
    await sheet(s).getByRole("button", { name: "Remove tag security" }).waitFor({ state: "detached" });
    const after = await srv.call("POST", "/documents/tags", { ids: W.map((w) => lib[`/Reports/${w}`].id) });
    ok(Object.values(after.docs).every((t) => t.join() === "weekly"), `tags on the server: ${JSON.stringify(Object.values(after.docs))}`);
    await button(s, "Done").click();
    await gone(s);

    // rename
    await tick(s, "Rogue");
    await button(s, "Rename").click();
    await sheet(s).getByLabel("New name").fill("Rogue 模型");
    await audit(s, "rename sheet");
    await button(s, "Save").click();
    await gone(s);
    ok(await has(s, "/Reports/Rogue 模型") && (await names(s)).includes("Rogue 模型"), "renamed, still in its folder");

    // Trash: from a known folder, and one the tablet trashed
    await tick(s, W[0]); await tick(s, W[1]);
    await button(s, "Trash").click();
    await undoBar(s).waitFor();
    await page.goto(`${srv.base}/documents`);
    await page.getByLabel("Show folder tree").click();
    await page.locator(".documents-tree").getByText("Trash", { exact: true }).click();
    await row(s, W[0]).waitFor();
    ok(await row(s, W[0]).innerText().then((t) => /from Reports/.test(t)), "the Trash says where it was");
    ok(await button(s, "Create Folder").count() === 0 && await button(s, "Upload").count() === 0, "no upload into the Trash");
    await tick(s, W[0]);
    await audit(s, "trash folder");
    await button(s, "Restore").click();
    await row(s, W[0]).waitFor({ state: "detached" });
    ok(await has(s, `/Reports/${W[0]}`), "restored to its folder");
    await tick(s, W[1]);
    await button(s, "Delete forever").click();
    await audit(s, "purge sheet");
    ok(await has(s, `trash:/${W[1]}`), "asks before deleting for good");
    await sheet(s).getByRole("button", { name: "Delete forever" }).click();
    await gone(s);
    const l2 = await srv.library();
    ok(!Object.keys(l2).some((k) => k.endsWith(W[1])) && l2[`/Reports/${W[2]}`], "deleted for good, nothing else");
  },

  async mac(s) {
    const { page, ok, srv } = s;
    await open(s, srv.reports);
    await audit(s, "list");
    const y = (await row(s, W[0]).boundingBox()).y;
    for (const w of W) await tick(s, w);
    ok(Math.abs((await row(s, W[0]).boundingBox()).y - y) <= 1, "ticking a file does not move the rows");
    await audit(s, "selected");
    // drag the three onto the folder To Read
    await row(s, "To Read").scrollIntoViewIfNeeded(); // a list that scrolls mid-drag loses the drag
    await row(s, W[1]).dragTo(row(s, "To Read"));
    await undoBar(s).waitFor();
    ok(await has(s, ...W.map((w) => `/Reports/To Read/${w}`)), "a drag moves the whole selection");
    await button(s, "Undo").click();
    await row(s, W[0]).waitFor();
    ok(await has(s, ...W.map((w) => `/Reports/${w}`)), "undo after a drag");
    // onto the tree
    await row(s, W[0]).dragTo(page.locator(".documents-tree").getByText("Books", { exact: true }));
    await undoBar(s).waitFor();
    ok(await has(s, `/Books/${W[0]}`), "a drag onto the tree");
    // a refused move says so and changes nothing
    await tick(s, W[1]);
    await button(s, "Move").click();
    await page.route("**/documents/move", (r) => r.fulfill({ status: 400, contentType: "application/json", body: '{"error":"cannot move there"}' }));
    await sheet(s).getByRole("option", { name: "Books" }).click();
    await button(s, "Move to Books").click();
    await sheet(s).getByRole("alert").waitFor();
    ok(/cannot move there/.test(await sheet(s).getByRole("alert").innerText()), "a refused move is shown in the sheet");
    s.errors.length = 0; // the 400 above
    await page.unroute("**/documents/move");
    await audit(s, "move sheet");
    await button(s, "Move to Books").click();
    await gone(s);
    ok(await has(s, `/Books/${W[1]}`), "and works when tried again");
    // tag sheet and grid
    await tick(s, W[2]);
    await button(s, "Tag").click();
    await sheet(s).getByText("No tags yet").waitFor();
    await sheet(s).getByLabel("Add").fill("read");
    await audit(s, "tag sheet");
    await button(s, "Done").click();
    await gone(s);
    await page.locator('label[for="grid"]').click();
    await page.getByLabel(`Select ${W[2]}`).click();
    await audit(s, "grid selected");
    await button(s, "Trash").click();
    await undoBar(s).waitFor();
    ok(await has(s, `trash:/${W[2]}`), "trash from the grid");
    // a file still opens
    await page.locator(".filegrid-file-item").first().locator(".fileicon").click();
    await page.waitForURL(/documents\/[0-9a-f-]{36}/);
  },
};
// the library of the filter cases: To Read has Paper (10 pages, on page 4) and Long (never opened)
// the Tags menu, a sheet on a phone
const tagBox = (s, t) => s.page.locator(".filter-tags label").filter({ has: s.page.locator("span", { hasText: new RegExp(`^#${t}$`) }) });
const openTags = async (s) => { await button(s, "Tags").click(); await s.page.locator(".filter-tags").waitFor(); };
// a menu opens right under its button
const under = async (s, name) => {
  await s.page.waitForTimeout(100);
  const b = await button(s, name).boundingBox(), m = await s.page.locator(".filter-menu.show").boundingBox();
  s.ok(m.y >= b.y + b.height - 1 && m.y < b.y + b.height + 12 && m.x < b.x + b.width && m.x + m.width > b.x, `the ${name} menu is under its button`);
};
const closeTags = async (s) => {
  if (await sheet(s).count()) { await sheet(s).getByRole("button", { name: /^Show \d+/ }).click(); await gone(s); }
  else { await s.page.keyboard.press("Escape"); await s.page.locator(".filter-tags").waitFor({ state: "hidden" }); }
};
const pickTag = async (s, t) => { await openTags(s); await tagBox(s, t).click(); await closeTags(s); };
async function filterCase(s, narrow) {
  const { page, ok, srv } = s;
  await srv.upload("Paper", srv.toRead, pdf(10));
  await srv.upload("Long 一个很长的名字 that needs more than one line on a phone", srv.toRead, pdf(3));
  const lib = await srv.library(), id = (p) => lib[p].id;
  const paper = id("/Reports/To Read/Paper");
  await srv.call("PUT", `/documents/${paper}/position`, { page: 4, pages: 10 });
  await srv.call("PUT", `/documents/${id(`/Reports/${W[0]}`)}/position`, { page: 1, pages: 1 });
  await srv.call("POST", "/documents/tags", { ids: [paper, id(`/Reports/${W[0]}`), id(`/Reports/${W[1]}`)], add: ["security"] });
  await srv.call("POST", "/documents/tags", { ids: [paper], add: ["Asset mgmt", "ai"] });
  for (let i = 0; i < 6; i++) await srv.call("POST", "/documents/tags", { ids: [id(`/Reports/${W[2]}`)], add: [`topic number ${i}`] });
  const chip = (t) => page.getByTestId("filter-bar").getByRole("button", { name: t });
  const pressed = async () => (await page.getByTestId("filter-bar").locator('[aria-pressed="true"], .picked').allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  const facts = (t) => row(s, t).locator(".doc-facts").innerText().then((x) => x.replace(/\s+/g, " "));

  await open(s, srv.reports);
  await audit(s, "list");
  ok(await facts(W[0]) === "✓ Finished #security" && await facts("北京") === "Unread", `rows say how far: ${await facts(W[0])} / ${await facts("北京")}`);
  ok(await row(s, "To Read").locator(".doc-facts").count() === 0, "a folder has no progress");
  ok((await chip("All").textContent()) === "All 7" && (await chip("Unread").innerText()) === "Unread 5", "counts include the subfolders");
  const bar = page.getByTestId("filter-bar"), high = () => bar.evaluate((e) => e.clientHeight);
  ok(await bar.evaluate((e) => e.scrollWidth <= e.clientWidth) && await high() < 60, `the filter is one row: ${await high()}px`);

  // state, then tags on top
  const y = (await chip("All").boundingBox()).y;
  await chip("Reading").click();
  ok((await names(s)).join() === "Paper" && /in To Read/.test(await row(s, "Paper").innerText()) && /40%/.test(await facts("Paper")), "Reading: the file of the subfolder, with where it is and 40%");
  await audit(s, "reading");
  await chip("All").click();
  ok((await names(s)).length === 7, "All: everything back");
  await openTags(s);
  ok((await tagBox(s, "security").innerText()).replace(/\s+/g, " ") === "#security 3" && await page.locator(".filter-tags label").count() === 9, "the Tags menu has all 9 tags with their counts");
  if (s.name !== "filter-phone" && s.name !== "filter-narrow") await under(s, "Tags");
  await audit(s, "tags menu");
  await tagBox(s, "security").click();
  ok(await page.locator(".filter-tags").isVisible(), "a tick keeps the menu open");
  await closeTags(s);
  ok((await names(s)).sort().join() === ["Paper", W[0], W[1]].sort().join(), "#security: three files, no folders");
  await chip("Finished").click();
  ok((await names(s)).join() === W[0] && (await pressed()).length === 2, "and Finished: one");
  await chip("All").click();
  await pickTag(s, "ai");
  await audit(s, "two tags");
  ok((await names(s)).join() === "Paper", "two tags: the file with both");
  await chip("Remove #ai").click();
  ok((await names(s)).length === 3, "✕ takes a tag off");

  // the actions take what is shown, not what is hidden
  await page.getByLabel("Select all").click();
  ok(await page.getByText("3 selected").isVisible(), "select all takes the 3 shown");
  ok(Math.abs((await chip("All").boundingBox()).y - y) <= 1, "the chips stay in place under the selection bar");
  await audit(s, "selected");
  await chip("Unread").click();
  await page.getByText("1 selected").waitFor();
  ok(true, "a file filtered out is no longer selected");
  await button(s, "Tag").click();
  await sheet(s).getByRole("button", { name: "Remove tag security" }).click();
  await sheet(s).getByText("No tags yet").waitFor();
  await button(s, "Done").click();
  await gone(s);
  await page.getByText("No file matches").waitFor();
  await audit(s, "nothing matches");
  await button(s, "Show all").click();
  ok((await names(s)).length === 7 && await facts(W[1]) === "Unread", "Show all, and the row has lost its tag");

  // read on, and come back to the same filter with the new page
  await chip("Reading").click();
  await row(s, "Paper").locator(".filelist-name").click();
  await page.waitForURL(new RegExp(paper));
  await page.waitForURL(/page=4/); // resumes there
  await page.locator("canvas").first().waitFor();
  await s.turnPage();
  await s.close();
  await row(s, "Paper").waitFor();
  ok((await pressed()).join() === "Reading 1", `back in the filtered list: ${await pressed()}`);
  await row(s, "Paper").getByText("50%").waitFor();
  ok(true, "with the page read just now: 50%");

  if (!narrow) {
    await page.locator('label[for="grid"]').click();
    ok(/50%/.test(await page.locator(".filegrid-file-item").innerText()), "the grid shows it too");
    await audit(s, "grid");
    await page.locator('label[for="list"]').click();
  }
  // another folder starts without a filter
  await page.locator(".breadcrumbs").getByRole("button", { name: "My Files" }).click();
  await row(s, "Reports").waitFor();
  ok((await chip("All").getAttribute("aria-pressed")) === "true" && (await pressed()).length === 1, `My Files is not filtered: ${await pressed()}`);
}
// the full-screen reader hides its bars: a tap in the middle brings them back
const bars = async (s) => {
  if (await s.page.getByTestId("reader-top").count()) return;
  const { width, height } = s.page.viewportSize();
  await s.page.mouse.click(width / 2, height / 2);
  await s.page.getByTestId("reader-top").waitFor();
};
const closeReader = (s) => async () => { await bars(s); await s.page.getByLabel("Back to folder").click(); };
const touch = (narrow) => (s) => {
  s.turnPage = async () => { await bars(s); await s.page.locator('[data-thumb="5"]').click(); await s.page.locator('[data-testid="mobile-reader"][data-page="5"]').waitFor(); };
  s.close = closeReader(s);
  return filterCase(s, narrow);
};
cases["filter-phone"] = touch(true);
cases["filter-ipad"] = cases["filter-narrow"] = touch(false);
cases["filter-mac"] = (s) => {
  s.turnPage = () => s.page.getByLabel("Next page").click();
  s.close = () => s.page.locator(".breadcrumbs").getByRole("button", { name: "Reports", exact: true }).click();
  return filterCase(s, false);
};
async function seriesCase(s) {
  const { page, ok, srv } = s;
  const days = ["2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"];
  for (const d of days) await srv.upload(`Digest ${d}`, srv.toRead, pdf(2));
  await srv.upload("Another report 2026-12-01", srv.toRead, pdf(1));
  let lib = await srv.library();
  const id = (p) => lib[p].id;
  await srv.call("PUT", `/documents/${id("/Reports/To Read/Digest 2026-11-30")}/position`, { page: 2, pages: 2 });
  await srv.call("POST", "/documents/tags", { ids: days.slice(1).map((d) => id(`/Reports/To Read/Digest ${d}`)), add: ["market"] });
  const series = page.locator(".filelist-series"), state = () => series.getAttribute("aria-expanded");

  await open(s, srv.toRead);
  ok((await names(s)).sort().join() === "Another report 2026-12-01,Digest", `one row for five files: ${await names(s)}`);
  ok(/5 files, 4 unread/.test(await series.innerText()), `it says how many: ${(await series.innerText()).replace(/\n/g, " ")}`);
  await audit(s, "folded");
  await series.click();
  ok((await names(s)).length === 7 && await state() === "true", "a tap unfolds it");
  const order = (await names(s)).filter((n) => /Digest \d/.test(n));
  ok(order.join() === [...order].sort().reverse().join(), `newest first inside: ${order}`);
  await audit(s, "unfolded");

  // a box ticks one, the box of the row all; folded files stay ticked
  await tick(s, "Digest 2026-12-07");
  const box = page.getByLabel("Select all 5 of Digest");
  ok(await box.evaluate((e) => e.indeterminate && !e.checked), "one ticked: the series box is half");
  await box.click();
  await page.getByText("5 selected").waitFor();
  await series.click();
  ok(await page.getByText("5 selected").isVisible() && await box.isChecked(), "folded, all five stay ticked");
  await audit(s, "folded selected");
  await box.click();
  ok(await page.getByTestId("selection-bar").count() === 0, "again: none");
  // the actions reach every file of the row
  await box.click();
  await button(s, "Trash").click();
  await undoBar(s).waitFor();
  await series.waitFor({ state: "detached" });
  ok(await has(s, ...days.map((d) => `trash:/Digest ${d}`)) && (await names(s)).length === 1, "Trash takes all five");
  await button(s, "Undo").click();
  await series.waitFor();
  if (s.name === "series-mac") {
    await series.dragTo(page.locator(".documents-tree").getByText("Books", { exact: true }));
    await undoBar(s).waitFor();
    ok(await has(s, ...days.map((d) => `/Books/Digest ${d}`)), "a drag moves the series");
    await button(s, "Undo").click();
    await series.waitFor();
  }

  // open a file of it, come back: still unfolded
  await series.click();
  await row(s, "Digest 2026-12-14").locator(".filelist-name").click();
  await page.waitForURL(new RegExp(id("/Reports/To Read/Digest 2026-12-14")));
  await page.locator("canvas").first().waitFor();
  await s.close();
  await row(s, "Digest 2026-12-14").waitFor();
  ok(true, "back from a file: still unfolded");
  await page.waitForTimeout(1300); // the reload after a file
  await series.click();

  // the size column is in line inside a series
  await series.click();
  const lefts = await page.locator(".filelist-item .filelist-col-metadata").evaluateAll((l) => l.map((e) => Math.round(e.getBoundingClientRect().x)));
  ok(new Set(lefts).size === 1, `sizes in one line: ${[...new Set(lefts)]}`);
  await series.click();

  // one issue moved on to Read (as the rule does with finished ones): the folder keeps the rest, a filter folds them all
  await srv.call("POST", "/documents/move", { ids: [id("/Reports/To Read/Digest 2026-12-07")], parentId: id("/Reports/Read") });

  // save a filter of Reports
  const chips = page.getByTestId("filter-bar"), saved = chips.getByRole("button", { name: "Saved filters" });
  const item = (n) => page.locator(".filter-menu.show").getByRole("button", { name: n });
  await page.goto(`${srv.base}/documents/${srv.reports}`);
  ok(await saved.count() === 0, "nothing saved: no button for it");
  await chips.getByRole("button", { name: "Unread" }).click();
  await pickTag(s, "market");
  ok(/Digest/.test((await names(s)).join()) && /^Digest\s+3 files/.test(await series.innerText()), `a filtered list folds across subfolders: ${(await series.innerText()).replace(/\n/g, " ")}`);
  await series.click();
  ok(/in Read/.test(await row(s, "Digest 2026-12-07").innerText()), "and says where each file is");
  await series.click();
  await button(s, "Save filter").click();
  ok(await sheet(s).getByLabel("Filter name").inputValue() === "Unread #market", "a name is proposed");
  await sheet(s).getByLabel("Filter name").fill("Markets to read 市场");
  await audit(s, "save filter");
  await button(s, "Save").click();
  await gone(s);
  await saved.waitFor();
  ok(await button(s, "Save filter").count() === 0, "saved: nothing left to save");
  await audit(s, "saved on");
  await saved.click();
  await under(s, "Saved filters");
  const mine = item(/Markets to read/);
  ok(/3$/.test(await mine.innerText()) && /active/.test(await mine.getAttribute("class")), `saved and on: ${(await mine.innerText()).replace(/\n/g, " ")}`);
  await audit(s, "saved menu");

  // from another folder, after a reload: it opens Reports with the filter
  await page.goto(`${srv.base}/documents`);
  await saved.click();
  ok(!/active/.test(await mine.getAttribute("class")), "in My Files it is off");
  await audit(s, "saved elsewhere");
  await mine.click();
  await page.waitForURL(new RegExp(srv.reports));
  await series.waitFor();
  ok(await chips.locator('[aria-pressed="true"]').innerText().then((t) => /^Unread/.test(t)) && await chips.locator(".picked").count() === 1, "a tap opens the folder with the filter on");
  await saved.click();
  await mine.click();
  ok((await names(s)).length === 7, "a second tap: the whole folder");
  await saved.click();
  await mine.click();
  await saved.click();
  await item("Rename filter").click();
  await sheet(s).getByLabel("Filter name").fill("Markets");
  await button(s, "Save").click();
  await gone(s);
  await saved.click();
  await item(/^\s*Markets\s*\d/).waitFor();
  ok((await page.locator(".filter-menu.show button").count()) === 3, "renamed, not doubled");
  await item("Remove filter").click();
  await saved.waitFor({ state: "detached" });
  ok((await srv.call("GET", "/filters")).filters.length === 0, "removed on the server");

  // a filter whose folder went to the Trash can be removed
  const books = id("/Books");
  await srv.call("POST", "/filters", { name: "Old books", folderId: books, status: "unread", tags: [] });
  await srv.call("POST", "/documents/move", { ids: [books], parentId: "trash" });
  await page.goto(`${srv.base}/documents/${srv.reports}`);
  await saved.click();
  await item(/Old books.*folder gone/).click();
  await audit(s, "gone filter");
  await button(s, "Remove filter").click();
  await saved.waitFor({ state: "detached" });
}
cases["series-phone"] = (s) => { s.close = closeReader(s); return seriesCase(s); };
cases["series-ipad"] = (s) => { s.close = closeReader(s); return seriesCase(s); };
cases["series-mac"] = (s) => {
  s.close = () => s.page.locator(".breadcrumbs").getByRole("button", { name: "To Read", exact: true }).click();
  return seriesCase(s);
};
cases.narrow = async (s) => {
  await open(s, s.srv.reports);
  await tick(s, W[0]);
  await audit(s, "selected");
  await button(s, "Move").click();
  await audit(s, "move sheet");
};
cases.ipad = cases.narrow;
// Upload: the button, and files dropped anywhere on the list
async function uploadCase(s) {
  const { page, ok, srv, posts } = s;
  await open(s, srv.reports);
  ok(await page.getByText("Drag").count() === 0 && (await button(s, "Upload").boundingBox()).height < 60, "Upload is a button, no box");
  const chooser = page.waitForEvent("filechooser");
  await button(s, "Upload").click();
  await (await chooser).setFiles({ name: "Picked.pdf", mimeType: "application/pdf", buffer: PDF });
  await row(s, "Picked").waitFor();
  ok(await has(s, "/Reports/Picked"), "a picked file is uploaded into this folder");

  if (s.name === "upload-phone") return; // nothing to drag there

  // files from the computer, as the browser itself hands them over
  const cdp = await page.context().newCDPSession(page), dir = fs.mkdtempSync(path.join(os.tmpdir(), "drop-"));
  const drag = async (type, name, on = ".filelist-item") => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, PDF);
    const b = await page.locator(on).first().boundingBox(), view = page.viewportSize();
    const at = { x: b.x + b.width / 2, y: Math.min(b.y + b.height, view.height - 30) - 12, data: { items: [], files: [file], dragOperationsMask: 1 } };
    for (const t of type === "drop" ? ["dragEnter", "dragOver", "drop"] : [type]) { await cdp.send("Input.dispatchDragEvent", { type: t, ...at }); await page.waitForTimeout(150); }
  };
  const hint = page.locator(".file-drop");
  await drag("dragEnter", "Dropped.pdf");
  await hint.waitFor();
  ok(/Drop to upload to Reports/.test(await hint.innerText()), "it says where a drop goes");
  await page.screenshot({ path: `${out}/${s.name}-drop.png` });
  await drag("drop", "Dropped.pdf");
  await row(s, "Dropped").waitFor();
  await hint.waitFor({ state: "detached" });
  ok(await has(s, "/Reports/Dropped"), "a file dropped on a row is uploaded into this folder");
  // the empty space under the rows
  await drag("drop", "Below.pdf", ".file-pane");
  await row(s, "Below").waitFor();
  const before = posts.length;
  await drag("drop", "photo.png");
  await page.getByText(/Not uploaded: photo.png/).waitFor();
  ok(posts.length === before, "a picture is refused with a reason");
  // a row dragged over the list is not an upload
  await row(s, W[0]).evaluate((e) => { const d = new DataTransfer(); e.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: d })); e.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: d })); });
  ok(await hint.count() === 0, "dragging a row shows no upload hint");
  fs.rmSync(dir, { recursive: true, force: true });
  await page.goto(`${srv.base}/documents/trash`);
  await page.getByText("My Files").first().waitFor();
  ok(await button(s, "Upload").count() === 0, "no upload into the Trash");
}
cases["upload-mac"] = uploadCase;
cases["upload-phone"] = uploadCase;
const phone = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, colorScheme: "dark" };
const mac = { viewport: { width: 1280, height: 800 }, colorScheme: "dark" }, ipad = { viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true };
const views = { phone, "upload-mac": mac, "upload-phone": phone, "filter-narrow": { viewport: { width: 673, height: 760 } }, "series-phone": phone, "series-mac": mac, "series-ipad": ipad, "filter-phone": phone, "filter-mac": mac, "filter-ipad": ipad, mac, narrow: { viewport: { width: 673, height: 760 } }, ipad };
const only = process.env.ONLY?.split(",");
await Promise.all(Object.entries(views).filter(([n]) => !only || only.includes(n)).map(([n, o]) => session(n, o)));
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
