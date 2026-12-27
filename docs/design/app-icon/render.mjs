// icon.svg -> ui/public/*.png. Run from the repo: node docs/design/app-icon/render.mjs (playwright from test/e2e)
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, "../../..");
const { chromium } = createRequire(path.join(root, "test/e2e/"))("playwright");
const svg = fs.readFileSync(path.join(here, "icon.svg"), "utf8");
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
for (const [name, size] of [["apple-touch-icon", 180], ["icon-192", 192], ["icon-512", 512], ["icon-maskable-512", 512]]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await page.screenshot({ path: path.join(root, "ui/public", `${name}.png`) });
  await page.close();
}
await browser.close();
