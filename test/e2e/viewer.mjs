// End-to-end check of the web viewer against a live rmfakecloud: opens a
// document on an emulated phone over a throttled link, measures the time until
// the requested page is drawn and the bytes the browser fetched, saves a
// screenshot, then (RESUME=1) reopens the document without ?page= to check the
// viewer resumes on the last page.
//
//   RMFC_URL=http://remarkable.svc RMFC_JWT_SECRET=... RMFC_USER=admin \
//   DOC=<id> PAGE=60 OUT=/tmp/viewer node test/e2e/viewer.mjs
//
// RMFC_JWT_SECRET is the server's JWT_SECRET_KEY: the script signs a web login
// for RMFC_USER (admin, sync15) instead of typing a password.
import { chromium, devices } from "playwright";
import crypto from "node:crypto";
import fs from "node:fs";

const base = (process.env.RMFC_URL || "http://remarkable.svc").replace(/\/$/, "");
const secret = (process.env.RMFC_JWT_SECRET || "").trim();
const user = process.env.RMFC_USER || "admin";
const doc = process.env.DOC;
const page = Number(process.env.PAGE || 1);
const out = process.env.OUT || "/tmp/viewer";
const out_dir = out;
const runs = Number(process.env.RUNS || 2);
// LTE-ish link: 20 Mbit/s down, 5 up, 60 ms RTT
const net = { offline: false, latency: 60, downloadThroughput: 20e6 / 8, uploadThroughput: 5e6 / 8 };
if (!secret || !doc) { console.error("RMFC_JWT_SECRET and DOC are required"); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const claims = { UserID: user, BrowserID: crypto.randomUUID(), Email: "", scopes: "sync15", Roles: ["Admin"],
  exp: Math.floor(Date.now() / 1000) + 3600, iss: "rmFake WEB", aud: ["web"] };
const unsigned = `${b64({ alg: "HS256", typ: "JWT", kid: "1" })}.${b64(claims)}`;
// the server signs with a key derived from JWT_SECRET_KEY (internal/config)
const key = crypto.pbkdf2Sync(secret, "todo some salt", 10000, 32, "sha256");
const jwt = `${unsigned}.${crypto.createHmac("sha256", key).update(unsigned).digest("base64url")}`;

const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices["Pixel 7"], serviceWorkers: "block" });
const host = new URL(base).hostname;
await ctx.addCookies([{ name: ".Authrmfakecloud", value: jwt, domain: host, path: "/", httpOnly: true }]);
await ctx.addInitScript(() => {
  window.__shownPage = () => {
    const f = document.querySelector('input[aria-label="Page number"]');
    if (f) return Number(f.value);
    const r = document.querySelector('[data-testid="mobile-reader"]');
    return r ? Number(r.dataset.page) : null;
  };
});
await ctx.addInitScript(([c, t]) => {
  localStorage.setItem("currentUser", c);
  localStorage.setItem("authToken", t);
}, [JSON.stringify(claims), jwt]);

const results = [];
let failed = false;
async function open(label, search, expectPage) {
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", net);
  let bytes = 0, docReqs = 0;
  const statuses = [];
  cdp.on("Network.loadingFinished", (e) => { bytes += e.encodedDataLength; });
  const apiErrors = [];
  p.on("console", (m) => { if (m.type() === "error") apiErrors.push(`console: ${m.text().slice(0, 160)}`); });
  p.on("response", (r) => {
    if (r.url().includes("/ui/api/") && r.status() >= 400) apiErrors.push(`${r.status()} ${new URL(r.url()).pathname}`);
    if (r.url().includes(`/ui/api/documents/${doc}`) && !r.url().includes("/tags") && !r.url().includes("/position")) {
      docReqs++; statuses.push(r.status());
    }
  });
  const t0 = Date.now();
  await p.goto(`${base}/documents/${doc}${search}`);
  // drawn: the page canvas exists with a size and the page field shows the page
  let waitErr = null;
  try {
    await p.waitForFunction((want) => {
      const c = document.querySelector(".react-pdf__Page canvas");
      return !!(c && c.width > 0 && (!want || window.__shownPage() === want));
    }, expectPage, { timeout: Number(process.env.TIMEOUT_MS || 60000), polling: 100 });
  } catch (e) {
    waitErr = `not drawn: ${e.message.split("\n")[0]} (url ${p.url()}, text ${JSON.stringify((await p.innerText("body").catch(() => "")).slice(0, 200))})`;
  }
  // let the canvas paint
  await p.waitForTimeout(300);
  const ms = Date.now() - t0;
  const shown = await p.evaluate(() => window.__shownPage()).catch(() => null);
  const shot = `${out}/${label}.png`;
  await p.screenshot({ path: shot });
  const r = { label, apiErrors: apiErrors.slice(0, 8), ms, mb: +(bytes / 1e6).toFixed(2), docReqs, statuses: [...new Set(statuses)].join(","), shownPage: shown, shot };
  if (waitErr) { r.error = waitErr; failed = true; }
  else if (expectPage && shown !== expectPage) { r.error = `expected page ${expectPage}, viewer shows ${shown}`; failed = true; }
  // paging: Next, until the next page is drawn (its data was prefetched)
  if (!waitErr && label === "open-1" && shown && shown < 9999) {
    const t1 = Date.now();
    // Next: the arrow (desktop) or the next thumbnail (phone filmstrip)
    const nextBtn = p.locator('button[aria-label="Next page"]');
    if (await nextBtn.count()) await nextBtn.click();
    else {
      // the phone reader opens clean, page only: a tap on the page shows the filmstrip
      if (await p.locator('[data-testid="reader-top"]').count()) { r.error = "the reader opened with its bars showing"; failed = true; }
      await p.locator('[data-testid="page-area"]').click();
      await p.locator(`[data-testid="filmstrip"] [data-thumb="${shown + 1}"]`).click();
    }
    try {
      await p.waitForFunction((want) => {
        const c = document.querySelector(".react-pdf__Page canvas");
        return !!(c && c.width > 0 && window.__shownPage() === want);
      }, shown + 1, { timeout: 30000, polling: 50 });
      await p.waitForTimeout(150);
      r.nextMs = Date.now() - t1;
      lastShown = shown + 1;
      await p.screenshot({ path: `${out}/next.png` });
    } catch (e) { r.error = `next page not drawn: ${e.message.split("\n")[0]}`; failed = true; }
  }
  if (!r.error && label === "open-1" && process.env.TOUCH !== "0") {
    try { Object.assign(r, await touchChecks(p, cdp, lastShown)); lastShown = r.touchEndPage; }
    catch (e) { r.error = `touch: ${e.message.split("\n")[0]}`; failed = true; }
  }
  if (!r.error) lastShown = await field(p).catch(() => lastShown);
  // stay a moment, as a reader would, so the page is saved
  await p.waitForTimeout(1200);
  results.push(r);
  console.log(JSON.stringify(r));
  await p.close();
}

const field = (p) => p.evaluate(() => window.__shownPage());
const waitPage = (p, n) => p.waitForFunction((want) => {
  const c = document.querySelector(".react-pdf__Page canvas");
  return !!(c && c.width > 0 && window.__shownPage() === want);
}, n, { timeout: 30000, polling: 50 });

// swipe left/right on the page, then tap and drag the scrubber
async function touchChecks(p, cdp, start) {
  const out = {};
  // the bars shown for paging hide by themselves (phone reader)
  if (await p.locator('[data-testid="mobile-reader"]').count()) await p.locator('[data-bars="hidden"]').waitFor({ timeout: 8000 });
  const area = await p.locator('[data-testid="page-area"]').boundingBox();
  const y = area.y + Math.min(area.height, 600) / 2;
  const swipe = async (x0, x1) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y }] });
    for (let i = 1; i <= 5; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + ((x1 - x0) * i) / 5, y: y + i }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  // on the last page there is no next page to swipe to: start one page back
  const pages = await p.evaluate(() => Number(document.querySelector('[data-testid="mobile-reader"]')?.dataset.pages) || 0);
  if (pages && start >= pages && start > 1) {
    await swipe(area.x + area.width * 0.2, area.x + area.width * 0.8);
    await waitPage(p, --start);
  }
  // swiping changes the page in place: no reload, no scroll or layout jump
  const where = () => p.evaluate(() => ({
    marker: window.__e2eMarker || null, scrollY: window.scrollY,
    top: Math.round(document.querySelector('[data-testid="page-area"]').getBoundingClientRect().top),
  }));
  await p.evaluate(() => { window.__e2eMarker = "kept"; });
  const w0 = await where();
  let t = Date.now();
  await swipe(area.x + area.width * 0.8, area.x + area.width * 0.2); // left: next
  await waitPage(p, start + 1);
  out.swipeNextMs = Date.now() - t;
  const w1 = await where();
  if (w1.marker !== "kept") throw new Error("swiping reloaded the page");
  if (w1.scrollY !== w0.scrollY || w1.top !== w0.top) throw new Error(`swiping moved the view: ${JSON.stringify(w0)} -> ${JSON.stringify(w1)}`);
  out.swipeKeptPosition = true;
  await swipe(area.x + area.width * 0.2, area.x + area.width * 0.8); // right: previous
  await waitPage(p, start);
  await swipe(area.x + area.width * 0.5, area.x + area.width * 0.45); // too short: nothing
  await p.waitForTimeout(300);
  if (await field(p) !== start) throw new Error("a short swipe changed the page");

  if (await p.locator('[data-testid="mobile-reader"]').count()) {
    const tapAt = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
    // a tap shows the bars, they hide by themselves
    await p.screenshot({ path: `${out_dir}/immersive.png` });
    await p.touchscreen.tap(tapAt.x, tapAt.y);
    await p.waitForTimeout(300);
    if (!(await p.locator('[data-testid="reader-top"]').count())) throw new Error("a tap did not show the bars");
    await p.waitForTimeout(4500);
    if (await p.locator('[data-testid="reader-top"]').count()) throw new Error("the bars did not hide by themselves");
    await p.touchscreen.tap(tapAt.x, tapAt.y);
    await p.waitForTimeout(300);
    if (!(await p.locator('[data-testid="reader-top"]').count())) throw new Error("a second tap did not show the bars");
    // filmstrip: only thumbnails near view are drawn; scrolling it pages nothing; a tap opens that page
    const strip = p.locator('[data-testid="filmstrip"]');
    if (await strip.count()) {
      await p.waitForTimeout(800);
      const drawn = await p.evaluate(() => document.querySelectorAll('[data-testid="filmstrip"] canvas').length);
      out.thumbsDrawn = drawn;
      if (drawn === 0 || drawn > 20) throw new Error(`filmstrip drew ${drawn} thumbnails`);
      await strip.evaluate((s) => { s.scrollLeft += 300; });
      await p.waitForTimeout(400);
      if (await field(p) !== start) throw new Error("scrolling the filmstrip changed the page");
      const target = pages && start + 2 > pages ? (start > 1 ? start - 1 : start) : start + 2;
      const thumb = p.locator(`[data-testid="filmstrip"] [data-thumb="${target}"]`);
      await thumb.scrollIntoViewIfNeeded();
      t = Date.now();
      await thumb.click();
      await waitPage(p, target);
      out.thumbJumpMs = Date.now() - t;
      await p.waitForTimeout(500);
      await p.screenshot({ path: `${out_dir}/filmstrip.png` });
      await p.locator('[data-testid="filmstrip"] [data-thumb="' + start + '"]').click();
      await waitPage(p, start);
    }
  }
  // the scrubber checks page several steps: a short document cannot show them
  if (pages && pages < 8) { out.scrubSkipped = `${pages} pages`; out.touchEndPage = await field(p); return out; }
  if (await p.locator('[data-bars="hidden"]').count()) await p.locator('[data-testid="page-area"]').click();
  const bar = await p.locator('[data-testid="page-scrubber"]').boundingBox();
  const by = bar.y + bar.height / 2, bx = bar.x + bar.width / 2;
  await p.mouse.click(bar.x + 30, by); // tap: nothing
  await p.waitForTimeout(300);
  if (await field(p) !== start) throw new Error("a tap on the scrubber changed the page");
  // coarse drag: the page does not change until release
  await p.mouse.move(bx, by);
  await p.mouse.down();
  for (let i = 1; i <= 8; i++) await p.mouse.move(bx + i * 8, by);
  const bubble = await p.locator('[data-testid="scrub-bubble"]').innerText();
  await p.screenshot({ path: `${out_dir}/scrub-drag.png` });
  if (await field(p) !== start) throw new Error("page changed during the drag");
  await p.mouse.up();
  const target = Number(bubble.split("/")[0]);
  t = Date.now();
  await waitPage(p, target);
  out.scrubTo = target; out.scrubMs = Date.now() - t;
  // fine drag: finger 100 px above the bar, 48 px = 2 pages
  await p.mouse.move(bx, by);
  await p.mouse.down();
  await p.mouse.move(bx + 4, by - 100);
  await p.mouse.move(bx, by - 100);
  for (let i = 1; i <= 6; i++) await p.mouse.move(bx + i * 8, by - 100);
  await p.mouse.up();
  await waitPage(p, target + 2);
  out.fineStep = 2;
  await p.screenshot({ path: `${out_dir}/after-scrub.png` });
  out.touchEndPage = target + 2;
  return out;
}

// the phone lands on the documents, not the About page
{
  const p = await ctx.newPage();
  await p.goto(`${base}/`);
  let landed = null;
  try {
    await p.waitForURL(/\/documents/, { timeout: 15000 });
    await p.waitForSelector(".breadcrumbs, [class*=breadcrumb]", { timeout: 15000 });
    landed = new URL(p.url()).pathname;
  } catch (e) { landed = `stayed on ${p.url()}`; failed = true; }
  await p.screenshot({ path: `${out}/landing.png` });
  const about = await p.locator("text=Welcome to your own reMarkable Cloud").count();
  const r = { label: "landing", landed, aboutShown: about > 0, shot: `${out}/landing.png` };
  if (about > 0) { r.error = "About page shown on the phone"; failed = true; }
  results.push(r);
  console.log(JSON.stringify(r));
  await p.close();
}

// the run moves this document's remembered page: put it back afterwards
const api = await ctx.newPage();
await api.goto(`${base}/documents`);
const before = await api.evaluate((d) => fetch(`/ui/api/documents/${d}/position`).then((r) => r.json()), doc);

// last page shown, for the resume check (Next moves it on)
let lastShown = page;
for (let i = 1; i <= runs; i++) await open(`open-${i}`, `?page=${page}`, page);
if (process.env.RESUME === "1") await open("resume", "", lastShown);
if (before && before.source !== "none") {
  await api.evaluate(([d, n]) => fetch(`/ui/api/documents/${d}/position`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ page: n }) }), [doc, before.page]);
}
await browser.close();
fs.writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2));
process.exit(failed ? 1 : 0);
