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
  writeLocalPage("a", 12, s, 1000);
  assert.deepEqual(readLocalPage("a", s), { page: 12, at: 1000 });
  s.setItem("viewer-page:old", "7");  // as stored before 2026-12-28
  assert.deepEqual(readLocalPage("old", s), { page: 7, at: 0 });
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

test("the page looked at last wins", () => {
  const at = "2026-12-28T10:00:00Z", t = Date.parse(at);
  assert.equal(resumePage({ page: 40, source: "tablet", at }, { page: 7, at: t - 1 }), 40);
  assert.equal(resumePage({ page: 40, source: "web", at }, { page: 7, at: t + 1 }), 7);
  assert.equal(resumePage({ page: 40, source: "tablet", at }, { page: 7, at: 0 }), 40);
  assert.equal(resumePage({ page: 0, source: "none" }, { page: 7, at: 0 }), 7);
  assert.equal(resumePage(null, { page: 7, at: 0 }), 7);
  assert.equal(resumePage({ page: 40, source: "tablet", at }, null), 40);
  assert.equal(resumePage(null, null), null);
});
