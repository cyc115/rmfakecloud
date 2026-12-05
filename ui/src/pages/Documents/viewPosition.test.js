// Run: cd ui && npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readLocalPage, writeLocalPage, resumePage } from "./viewPosition.js";

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}

test("local page round trip, per document", () => {
  const s = memStorage();
  assert.equal(readLocalPage("a", s), null);
  writeLocalPage("a", 12, s);
  assert.equal(readLocalPage("a", s), 12);
  assert.equal(readLocalPage("b", s), null);
});

test("junk or blocked storage reads as nothing", () => {
  const s = memStorage();
  s.setItem("viewer-page:a", "x");
  assert.equal(readLocalPage("a", s), null);
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); } };
  assert.equal(readLocalPage("a", broken), null);
  assert.doesNotThrow(() => writeLocalPage("a", 3, broken));
});

test("server position wins over the local copy", () => {
  assert.equal(resumePage({ page: 40, source: "tablet" }, 7), 40);
  assert.equal(resumePage({ page: 0, source: "none" }, 7), 7);
  assert.equal(resumePage(null, 7), 7);
  assert.equal(resumePage(null, null), null);
});
