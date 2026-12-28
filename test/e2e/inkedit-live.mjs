// The built viewer (ui/dist, before any deploy) against the live server: draws a stroke in the scratch
// notebook "AI rm-edit test" with the pen, waits for Saved, undoes it with the Undo button, and checks
// that the page's strokes are what they were before.
//
// The only writes that can leave this test are a save and an undo on that one notebook: a local proxy
// holds the login (the browser never gets it) and answers every other write itself.
//   RMFC_URL=https://remarkable.svc.mikechen.info RMFC_JWT_SECRET=... PAGE=1 node test/e2e/inkedit-live.mjs
import { chromium } from "playwright";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Mike had "AI rm-edit test" moved to Trash on 2026-12-28. Before the next run, make a new scratch notebook
// (one page, one pen stroke) and put its id here.
const SCRATCH = "cedf9f43-6882-4c8b-a060-92d6f835b19d";  // not an option on purpose
const MAY_WRITE = new RegExp(`^/ui/api/edit/docs/${SCRATCH}/pages/\\d+(/undo)?$`);
const n = process.env.PAGE || "1";
if (!/^\d+$/.test(n)) throw new Error("PAGE must be a page number");
const up = process.env.RMFC_URL.replace(/\/$/, "");
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../ui/dist");
const out = process.env.OUT || "/tmp/inkedit-live";
fs.mkdirSync(out, { recursive: true });
let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? "ok  " : "FAIL"} ${what}`); if (!cond) failed++; };

const claims = { UserID: "admin", BrowserID: "e2e", Email: "", scopes: "sync15", Roles: ["Admin"],
  exp: Math.floor(Date.now() / 1000) + 600, iss: "rmFake WEB", aud: ["web"] };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const unsigned = `${b64({ alg: "HS256", typ: "JWT", kid: "1" })}.${b64(claims)}`;
const key = crypto.pbkdf2Sync(process.env.RMFC_JWT_SECRET.trim(), "todo some salt", 10000, 32, "sha256");
delete process.env.RMFC_JWT_SECRET;  // the browser process inherits the environment
const cookie = `.Authrmfakecloud=${unsigned}.${crypto.createHmac("sha256", key).update(unsigned).digest("base64url")}`;

const pageUrl = `/ui/api/edit/docs/${SCRATCH}/pages/${n}`;
const writes = [], refused = [];
let inFlight = 0;
async function call(method, p, body) {
  if (method !== "GET" && method !== "HEAD" && !(method === "POST" && MAY_WRITE.test(p.split("?")[0]))) throw new Error("refused: " + method);
  return fetch(up + p, { method, body, headers: { Cookie: cookie, ...(body ? { "Content-Type": "application/json" } : {}) } });
}
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, "http://x"), p = u.pathname;
    if (!p.startsWith("/ui/api/")) {
      let f = path.join(dist, decodeURIComponent(p));
      if (!f.startsWith(dist) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(dist, "index.html");
      const type = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml",
        ".webmanifest": "application/manifest+json", ".png": "image/png", ".ico": "image/x-icon" }[path.extname(f)];
      res.writeHead(200, type ? { "Content-Type": type } : {});
      fs.createReadStream(f).pipe(res);
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const write = req.method !== "GET" && req.method !== "HEAD";
    if (write && !(req.method === "POST" && MAY_WRITE.test(p))) {  // e.g. the viewer's reading position
      refused.push(`${req.method} ${p}`);
      res.writeHead(200, { "Content-Type": "application/json" }); res.end("{}");
      return;
    }
    if (write) inFlight++;
    let r, body;
    try { r = await call(req.method, p + u.search, write ? Buffer.concat(chunks) : undefined); body = Buffer.from(await r.arrayBuffer()); }
    finally { if (write) inFlight--; }
    if (write) writes.push({ path: p, status: r.status, sent: JSON.parse(Buffer.concat(chunks)), got: JSON.parse(body) });
    res.writeHead(r.status, { "Content-Type": r.headers.get("content-type") || "application/octet-stream" });
    res.end(body);
  } catch (e) { if (!res.headersSent) res.writeHead(502); res.end(); console.log("     proxy: " + e.message); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const state = async () => {
  const r = await call("GET", pageUrl);
  if (r.status !== 200) throw new Error("page: HTTP " + r.status);
  return r.json();
};
const ink = (v) => JSON.stringify(v.strokes);
const until = async (fn, ms) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await new Promise((r) => setTimeout(r, 100))) if (await fn()) return true; return false; };

const before = await state();
if (!before.editable) throw new Error("the scratch page is not editable");
console.log(`     before: ${before.strokes.length} strokes`);
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: "dark", serviceWorkers: "block" });
  await ctx.addInitScript((c) => { localStorage.setItem("currentUser", c); localStorage.setItem("authToken", "e2e"); }, JSON.stringify(claims));
  const page = await ctx.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  page.on("response", (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${new URL(r.url()).pathname}`); });
  const R = (r) => page.locator(`.ink-ed [data-r="${r}"]`).first();

  const t0 = Date.now();
  await page.goto(`${base}/documents/${SCRATCH}?page=${n}`);
  await page.locator(".ink-ed.unified").waitFor({ timeout: 20000 });
  ok(await until(async () => !(await R("toolErase").isDisabled()), 20000), `the ink landed, ${Date.now() - t0} ms after opening`);
  await R("toolPen").click();
  const b = await R("live").boundingBox(), y = b.y + Math.min(b.height, 600) * 0.5;
  await page.mouse.move(b.x + b.width * 0.3, y);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(b.x + b.width * (0.3 + i * 0.01), y + Math.sin(i / 3) * 12);
  const t1 = Date.now();
  await page.mouse.up();
  ok(await until(() => writes.length >= 1, 15000) && writes[0].status === 200, `the stroke was saved, ${Date.now() - t1} ms after the pen went up`);
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/live-drawn.png` });
  const drawn = await state();
  ok(drawn.strokes.length === before.strokes.length + 1, `the live page has one stroke more (${drawn.strokes.length})`);
  await R("undo").click();
  ok(await until(async () => ink(await state()) === ink(before), 15000), "after Undo the live page's strokes are exactly what they were");
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/live-undone.png` });
  ok(errors.length === 0, `no JS/console errors or HTTP >= 400 ${errors.length ? JSON.stringify(errors.slice(0, 5)) : ""}`);
} catch (e) { ok(false, e.message.split("\n")[0]); } finally {
  await browser.close();
  await until(() => !inFlight, 60000);
  // whatever went wrong above, take back what this run saved, newest first
  const undone = new Set(writes.filter((w) => w.path.endsWith("/undo") && w.status === 200).map((w) => w.sent.edit_id));
  if (ink(await state()) !== ink(before)) {
    for (const w of writes.filter((x) => !x.path.endsWith("/undo") && x.status === 200).reverse()) {
      if (undone.has(w.got.edit_id)) continue;
      const r = await call("POST", pageUrl + "/undo", JSON.stringify({ edit_id: w.got.edit_id, base_hash: (await state()).hash }));
      console.log(`     took back edit ${w.got.edit_id}: HTTP ${r.status}`);
    }
  }
  const after = await state();
  ok(ink(after) === ink(before) && after.hash === before.hash, `the page is as it was before: ${after.strokes.length} strokes, same page hash ${after.hash === before.hash}`);
  console.log(`     writes sent: ${writes.map((w) => `${w.path.endsWith("/undo") ? "undo" : "save"} ${w.status}`).join(", ") || "none"}; kept back: ${refused.join(", ") || "none"}`);
  server.close();
}
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
