// Read-only check of the live viewer on a long notebook over a slow connection: adding and then removing a
// page must leave every other thumbnail and the page's picture on screen (2026-12-28: all went blank).
// Nothing is written: every write is answered here, in the browser; the add and the remove get made-up answers.
//   RMFC_URL=https://remarkable.svc.mikechen.info RMFC_JWT_SECRET=... DOC=<writable notebook> PAGE=146 node test/e2e/pageops-live.mjs
import { chromium } from "playwright";
import crypto from "node:crypto";

const base = process.env.RMFC_URL.replace(/\/$/, ""), doc = process.env.DOC, at = Number(process.env.PAGE);
let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? "ok  " : "FAIL"} ${what}`); if (!cond) failed++; };
const claims = { UserID: "admin", BrowserID: "e2e", Email: "", scopes: "sync15", Roles: ["Admin"],
  exp: Math.floor(Date.now() / 1000) + 600, iss: "rmFake WEB", aud: ["web"] };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const unsigned = `${b64({ alg: "HS256", typ: "JWT", kid: "1" })}.${b64(claims)}`;
const key = crypto.pbkdf2Sync(process.env.RMFC_JWT_SECRET.trim(), "todo some salt", 10000, 32, "sha256");
delete process.env.RMFC_JWT_SECRET;  // the browser process inherits the environment
const jwt = `${unsigned}.${crypto.createHmac("sha256", key).update(unsigned).digest("base64url")}`;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.addCookies([{ name: ".Authrmfakecloud", value: jwt, domain: new URL(base).hostname, path: "/", httpOnly: true }]);
await ctx.addInitScript(([c, t]) => { localStorage.setItem("currentUser", c); localStorage.setItem("authToken", t); }, [JSON.stringify(claims), jwt]);
const page = await ctx.newPage();
const errors = [], whole = [];
let count = 0, writes = 0;
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("response", (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()}`); });
page.on("request", (r) => { if (new URL(r.url()).pathname.endsWith(`/ui/api/documents/${doc}`) && !r.headers().range) whole.push(r.method()); });
await page.route("**/*", async (route) => {
  const req = route.request(), p = new URL(req.url()).pathname;
  if (req.method() === "GET" || req.method() === "HEAD") return route.continue();
  const answer = (o) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(o) });
  const m = p.match(/\/pages\/(\d+)\/(insert|remove)$/);
  if (!m) return answer({});
  writes++;
  return answer(m[2] === "insert" ? { n: +m[1] + 1, page_id: "made-up", page_count: ++count } : { removed: "made-up", n: +m[1], page_count: --count });
});
const R = (r) => page.locator(`.ink-ed [data-r="${r}"]`);
// thumbnails in view: [with a picture, all]
const thumbs = () => page.evaluate(() => {
  const s = document.querySelector('.ink-ed [data-r="strip"]'), b = s.getBoundingClientRect();
  const l = [...s.querySelectorAll("a")].filter((a) => { const r = a.getBoundingClientRect(); return r.bottom > b.top && r.top < b.bottom; });
  return [l.filter((a) => a.querySelector("img").naturalWidth).length, l.length];
});
const until = async (fn, ms) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await page.waitForTimeout(100)) if (await fn()) return Date.now() - t0; return null; };
const full = async () => { const [a, b] = await thumbs(); return b > 0 && a === b; };
try {
  await page.goto(`${base}/documents/${doc}?page=${at}`);
  await R("strip").waitFor({ state: "attached" });
  ok(await until(full, 30000) !== null, "opened: every thumbnail in view has its picture");
  await until(async () => /^\d+\/\d+$/.test(await R("pageNo").textContent()), 10000);
  count = Number((await R("pageNo").textContent()).split("/")[1]);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 300, downloadThroughput: 140000, uploadThroughput: 140000 });
  const op = async (act, no, all) => {
    await R("pageBtn").click();
    await page.locator(`.ink-ed [data-r="menu"] [data-act="${act}"]`).click();
    if (act === "remove") await Promise.race([R("dlgOk").click({ timeout: 3000 }).catch(() => {}), page.waitForTimeout(1000)]);
    const ms = await until(async () => (await R("pageNo").textContent()) === `${no}/${all}`, 8000);
    const [a, b] = await thumbs();
    ok(ms !== null, `${act}: the page number is right (${ms} ms)`);
    ok(b > 0 && a >= b - 1, `${act}: thumbnails stay (${a} of ${b} at once)`);
    await until(async () => !/loading|…/.test(await R("msg").textContent()), 20000);
  };
  const total = count;
  await op("add-after", at + 1, total + 1);
  await op("remove", at + 1, total);
  ok(count === total && writes === 2, "one add, one remove, both answered here");
  ok(await until(full, 15000) !== null, "after both: every thumbnail in view has its picture");
  ok(whole.length === 0, `the notebook's PDF was never asked for whole (${whole.length})`);
  ok(errors.length === 0, `no errors ${JSON.stringify(errors.slice(0, 3))}`);
} catch (e) { ok(false, e.message.split("\n")[0]); }
await browser.close();
process.exit(failed ? 1 : 0);
