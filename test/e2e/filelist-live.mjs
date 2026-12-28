// Read-only check of the live file list: opens a folder, unfolds a series, tries the filter, ticks files, opens the Move and Tag sheets, on a phone and
// a Mac window. Every request that would change something is answered here and counted as a failure; the
// tag sheet's POST documents/tags without add/remove only reads and goes through.
//   RMFC_URL=https://remarkable.svc.mikechen.info RMFC_JWT_SECRET=... FOLDER=<folder id> node test/e2e/filelist-live.mjs
import { chromium } from "playwright";
import crypto from "node:crypto";
import fs from "node:fs";

const base = process.env.RMFC_URL.replace(/\/$/, ""), out = process.env.OUT || "/tmp/filelist-live";
fs.mkdirSync(out, { recursive: true });
let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? "ok  " : "FAIL"} ${what}`); if (!cond) failed++; };
const claims = { UserID: "admin", BrowserID: "e2e", Email: "", scopes: "sync15", Roles: ["Admin"], exp: Math.floor(Date.now() / 1000) + 600, iss: "rmFake WEB", aud: ["web"] };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const unsigned = `${b64({ alg: "HS256", typ: "JWT", kid: "1" })}.${b64(claims)}`;
const key = crypto.pbkdf2Sync(process.env.RMFC_JWT_SECRET.trim(), "todo some salt", 10000, 32, "sha256");
const jwt = `${unsigned}.${crypto.createHmac("sha256", key).update(unsigned).digest("base64url")}`;

for (const [name, opts] of [["phone", { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true }], ["mac", { viewport: { width: 1280, height: 800 } }]]) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ colorScheme: "dark", serviceWorkers: "block", ...opts });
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
    if (p.endsWith("/documents/tags")) { const b = q.postDataJSON(); if (!(b.add || []).length && !(b.remove || []).length) return r.continue(); }
    writes.push(`${q.method()} ${p}`);
    return r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  try {
    const t0 = Date.now();
    await page.goto(`${base}/documents/${process.env.FOLDER}`);
    const rows = page.locator(".filelist-item");
    await rows.first().waitFor();
    console.log(`     ${name}: list in ${Date.now() - t0} ms, ${await rows.count()} rows`);
    // a series row: what folds, and it unfolds
    const series = page.locator(".filelist-series");
    console.log(`     ${name}: series ${(await series.allInnerTexts()).map((t) => t.replace(/\n/g, " ")).join(" | ") || "none"}`);
    if (await series.count()) {
      const before = await rows.count(), size = Number((await series.first().locator("small").innerText()).match(/\d+/)[0]);
      await series.first().click();
      ok(await rows.count() === before + size, `${name}: the first series unfolds ${size} files`);
      await page.screenshot({ path: `${out}/${name}-series.png` });
      await series.first().click();
    }
    // the filter, one row: the count on a choice is the number of files it gives
    const bar = page.getByTestId("filter-bar");
    const high = await bar.evaluate((e) => e.clientHeight);
    ok(high < 60, `${name}: the filter is one row (${high}px): ${(await bar.innerText()).replace(/\s+/g, " ")}`);
    const check = async (t, want) => {
      await page.waitForTimeout(200);
      const folded = (await series.locator("small").allInnerTexts()).reduce((n, x) => n + Number(x.match(/\d+/)[0]) - 1, 0);
      ok(await rows.count() + folded === want, `${name}: ${t} shows ${await rows.count()} rows for ${want} files`);
      await page.screenshot({ path: `${out}/${name}-filter-${t}.png` });
    };
    for (const t of ["Unread", "Reading", "Finished"]) {
      const b = bar.getByRole("button", { name: t });
      if (!(await b.count())) continue;
      await b.click();
      await check(t, Number(await b.locator("small").innerText()));
      ok(await bar.getByRole("button", { name: "Save filter" }).isVisible() || await bar.getByRole("button", { name: "Saved filters" }).isVisible(), `${name}: ${t} can be saved`);
    }
    if (await bar.getByRole("button", { name: "All" }).count()) await bar.getByRole("button", { name: "All" }).click();
    if (await bar.getByRole("button", { name: "Tags" }).count()) {
      await bar.getByRole("button", { name: "Tags" }).click();
      const tag = page.locator(".filter-tags label:not(.none)").first();
      await tag.waitFor();
      const want = Number(await tag.locator("small").innerText());
      await page.waitForTimeout(350);
      await page.screenshot({ path: `${out}/${name}-tags-menu.png` });
      await tag.click();
      const show = page.getByRole("dialog").getByRole("button", { name: /^Show/ });
      if (await show.count()) await show.click(); else await page.keyboard.press("Escape");
      await page.locator(".filter-tags").waitFor({ state: "hidden" });
      await check("tag", want);
      await bar.locator(".picked").click();
    }
    const files = rows.filter({ has: page.locator(".filelist-metadata", { hasText: /Bytes|KB|MB/ }), hasNot: page.locator(".filelist-series") });
    const n = Math.min(3, await files.count());
    for (let i = 0; i < n; i++) await files.nth(i).locator(".filelist-tick").click();
    ok(await page.getByText(`${n} selected`).isVisible(), `${name}: ${n} selected`);
    await page.screenshot({ path: `${out}/${name}-selected.png` });
    await page.getByRole("button", { name: "Move", exact: true }).click();
    ok(await page.getByRole("option").count() > 3, `${name}: the Move sheet lists the folders`);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/${name}-move.png` });
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    const t1 = Date.now();
    await page.getByRole("button", { name: "Tag", exact: true }).click();
    await page.getByTestId("tags-now").locator("span, em:not(:text('Loading'))").first().waitFor();
    console.log(`     ${name}: tags of ${n} files in ${Date.now() - t1} ms`);
    await page.getByRole("dialog").getByLabel("Add").fill("read");
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${out}/${name}-tag.png` });
    ok(await page.getByRole("alert").count() === 0, `${name}: the Tag sheet has no error`);
  } catch (e) { ok(false, `${name}: ${e.message.split("\n")[0]}`); await page.screenshot({ path: `${out}/${name}-stopped.png` }).catch(() => {}); }
  ok(writes.length === 0, `${name}: nothing tried to write ${writes}`);
  ok(errors.length === 0, `${name}: no page errors ${JSON.stringify(errors.slice(0, 4))}`);
  await browser.close();
}
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
