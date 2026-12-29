// Read-only check that Back works on the live web UI: folder, file, two pages on, then Back, Back, Back to the
// folder, on a phone (a PDF) and an iPad window (Notebooks / inbox). Requests that would change something (the
// saved reading position too) are answered here; anything but the position counts as a failure.
//   RMFC_URL=https://remarkable.svc.mikechen.info RMFC_JWT_SECRET=... node test/e2e/navigation-live.mjs
import { chromium, devices } from "playwright";
import crypto from "node:crypto";
import fs from "node:fs";

const base = process.env.RMFC_URL.replace(/\/$/, ""), out = process.env.OUT || "/tmp/navigation-live";
fs.mkdirSync(out, { recursive: true });
let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? "ok  " : "FAIL"} ${what}`); if (!cond) failed++; };
const claims = { UserID: "admin", BrowserID: "e2e", Email: "", scopes: "sync15", Roles: ["Admin"], exp: Math.floor(Date.now() / 1000) + 600, iss: "rmFake WEB", aud: ["web"] };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const unsigned = `${b64({ alg: "HS256", typ: "JWT", kid: "1" })}.${b64(claims)}`;
const key = crypto.pbkdf2Sync(process.env.RMFC_JWT_SECRET.trim(), "todo some salt", 10000, 32, "sha256");
const jwt = `${unsigned}.${crypto.createHmac("sha256", key).update(unsigned).digest("base64url")}`;

const tree = await (await fetch(`${base}/ui/api/documents`, { headers: { Authorization: `Bearer ${jwt}` } })).json();
const all = [];
const walk = (l, dir) => { for (const e of l || []) { all.push({ ...e, dir }); walk(e.children, e); } };
walk(tree.Entries, null);
const targets = {
  phone: all.find((e) => e.dir && e.type === "pdf" && e.reading?.pages > 5),
  ipad: all.find((e) => e.name === "inbox" && e.dir?.name === "Notebooks"),
};

for (const [name, opts] of [["phone", devices["Pixel 7"]], ["ipad", { ...devices["iPad Pro 11"], defaultBrowserType: undefined }]]) {
  const doc = targets[name], dir = doc.dir;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ serviceWorkers: "block", ...opts });
  await ctx.addCookies([{ name: ".Authrmfakecloud", value: jwt, domain: new URL(base).hostname, path: "/", httpOnly: true }]);
  await ctx.addInitScript(([c, t]) => { localStorage.setItem("currentUser", c); localStorage.setItem("authToken", t); }, [JSON.stringify(claims), jwt]);
  const page = await ctx.newPage(), errors = [], writes = [];
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("response", (r) => { if (r.status() >= 400 && !r.url().includes("/glitchtip")) errors.push(`HTTP ${r.status()} ${r.url()}`); });
  await page.route("**/*", (r) => {
    const q = r.request(), p = new URL(q.url()).pathname;
    if (q.method() === "GET" || q.method() === "HEAD") return r.continue();
    if (!p.endsWith("/position")) writes.push(`${q.method()} ${p}`);
    return r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  const shown = () => page.evaluate(() => {
    const no = document.querySelector('.ink-ed [data-r="pageNo"]')?.textContent.match(/\d+/), reader = document.querySelector('[data-testid="mobile-reader"]');
    return no ? +no[0] : reader ? +reader.dataset.page : document.querySelector(".file-pane") ? "list" : null;
  });
  const is = async (want, search, what) => {
    let v, u;
    for (let i = 0; i < 150; i++) {
      v = await shown().catch(() => null); u = new URL(page.url());
      if (v === want && u.pathname === `/documents/${want === "list" ? dir.id : doc.id}` && (search === null || u.search === search)) return ok(true, `${name}: ${what}`);
      await page.waitForTimeout(100);
    }
    ok(false, `${name}: ${what}: shows ${v} at ${u.pathname}${u.search}`);
  };
  const back = () => page.evaluate(() => history.back());
  try {
    await page.goto(`${base}/documents/${dir.id}`);
    const row = page.locator(".filelist-item .filelist-name").getByText(doc.name, { exact: true }).first();
    if (!(await row.waitFor({ timeout: 8000 }).then(() => true, () => false))) await page.locator(".filelist-series").first().click();  // folded into its series
    await row.click();
    for (let i = 0; i < 150 && !/page=\d/.test(page.url()); i++) await page.waitForTimeout(100);
    const from = Number(new URL(page.url()).searchParams.get("page")), step = from > 2 ? -1 : 1;
    await is(from, `?page=${from}`, `opens on page ${from}`);
    const turn = async (n) => {
      if (name === "ipad") await page.locator(`.ink-ed [data-r="${step > 0 ? "next" : "prev"}"]:visible, .ink-ed [data-r="${step > 0 ? "fwd" : "back"}"]:visible`).first().click();
      else {
        await page.locator('[data-testid="page-now"] canvas').waitFor();
        const cdp = await ctx.newCDPSession(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 206, y: 400 }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 206 - 180 * step, y: 400 }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      }
      await is(n, `?page=${n}`, `turned to page ${n}`);
    };
    await turn(from + step);
    await turn(from + 2 * step);
    await back();
    await is(from + step, `?page=${from + step}`, `Back: page ${from + step}`);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${out}/${name}-back-page.png` });
    await back();
    await is(from, `?page=${from}`, `Back: page ${from}`);
    await back();
    await is("list", null, "Back: the folder's list");
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/${name}-back-folder.png` });
  } catch (e) { ok(false, `${name}: ${e.message.split("\n")[0]}`); await page.screenshot({ path: `${out}/${name}-stopped.png` }).catch(() => {}); }
  ok(writes.length === 0, `${name}: nothing tried to write ${writes}`);
  ok(errors.length === 0, `${name}: no page errors ${JSON.stringify(errors.slice(0, 4))}`);
  await browser.close();
}
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
