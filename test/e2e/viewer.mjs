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
const ctx = await browser.newContext({ ...devices["Pixel 7"] });
const host = new URL(base).hostname;
await ctx.addCookies([{ name: ".Authrmfakecloud", value: jwt, domain: host, path: "/", httpOnly: true }]);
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
      const f = document.querySelector('input[aria-label="Page number"]');
      return !!(c && c.width > 0 && (!want || (f && f.value === String(want))));
    }, expectPage, { timeout: Number(process.env.TIMEOUT_MS || 60000), polling: 100 });
  } catch (e) {
    waitErr = `not drawn: ${e.message.split("\n")[0]} (url ${p.url()}, text ${JSON.stringify((await p.innerText("body").catch(() => "")).slice(0, 200))})`;
  }
  // let the canvas paint
  await p.waitForTimeout(300);
  const ms = Date.now() - t0;
  const shown = await p.$eval('input[aria-label="Page number"]', (e) => Number(e.value)).catch(() => null);
  const shot = `${out}/${label}.png`;
  await p.screenshot({ path: shot });
  const r = { label, apiErrors: apiErrors.slice(0, 8), ms, mb: +(bytes / 1e6).toFixed(2), docReqs, statuses: [...new Set(statuses)].join(","), shownPage: shown, shot };
  if (waitErr) { r.error = waitErr; failed = true; }
  else if (expectPage && shown !== expectPage) { r.error = `expected page ${expectPage}, viewer shows ${shown}`; failed = true; }
  // paging: Next, until the next page is drawn (its data was prefetched)
  if (!waitErr && label === "open-1" && shown && shown < 9999) {
    const t1 = Date.now();
    await p.click('button[aria-label="Next page"]');
    try {
      await p.waitForFunction((want) => {
        const c = document.querySelector(".react-pdf__Page canvas");
        const f = document.querySelector('input[aria-label="Page number"]');
        return !!(c && c.width > 0 && f && f.value === String(want) && !document.querySelector(".react-pdf__Page__canvas + .react-pdf__message"));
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

const field = (p) => p.$eval('input[aria-label="Page number"]', (e) => Number(e.value));
const waitPage = (p, n) => p.waitForFunction((want) => {
  const c = document.querySelector(".react-pdf__Page canvas");
  const f = document.querySelector('input[aria-label="Page number"]');
  return !!(c && c.width > 0 && f && f.value === String(want));
}, n, { timeout: 30000, polling: 50 });

// swipe left/right on the page, then tap and drag the scrubber
async function touchChecks(p, cdp, start) {
  const out = {};
  const area = await p.locator('[data-testid="page-area"]').boundingBox();
  const y = area.y + Math.min(area.height, 600) / 2;
  const swipe = async (x0, x1) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y }] });
    for (let i = 1; i <= 5; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + ((x1 - x0) * i) / 5, y: y + i }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  let t = Date.now();
  await swipe(area.x + area.width * 0.8, area.x + area.width * 0.2); // left: next
  await waitPage(p, start + 1);
  out.swipeNextMs = Date.now() - t;
  await swipe(area.x + area.width * 0.2, area.x + area.width * 0.8); // right: previous
  await waitPage(p, start);
  await swipe(area.x + area.width * 0.5, area.x + area.width * 0.45); // too short: nothing
  await p.waitForTimeout(300);
  if (await field(p) !== start) throw new Error("a short swipe changed the page");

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
