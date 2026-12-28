import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { dropSent, holdPage, keptKey, listKept, oneSave, readKept, sameStroke, saveBody, sendAll, unsaved, writeKept } from "./outbox.js";

// p as sent; the page view cuts a stroke into segments that share their joint
const P = [0, 0, 0.6, 10, 1, 0.6, 20, 0, 0.6, 30, 2, 0.6];
const asDrawn = (p, id = "2:1") => {
  const xy = []; for (let i = 0; i < p.length; i += 3) xy.push(p[i], p[i + 1]);
  return { id, seg: [{ p: xy.slice(0, 4) }, { p: xy.slice(2) }] };
};
const other = [5, 5, 0.6, 6, 6, 0.6];
const entry = (o = {}) => ({ added: [{ p: P, st: {} }], erased: [], texts: [], doc: "d", n: 2, pageId: "p2", ...o });

// a page as rm-pages keeps it: saves need the hash of what is there now
let pages, posts, down, lose;
beforeEach(() => {
  const m = new Map();
  globalThis.localStorage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i], get length() { return m.size; } };
  pages = [{ page_id: "p1", hash: "h1", strokes: [], editable: true }, { page_id: "p2", hash: "h2", strokes: [], editable: true }];
  posts = []; down = false; lose = 0; holdPage(null);
  globalThis.fetch = async (u, o = {}) => {
    if (down) throw new TypeError("Failed to fetch");
    const res = (status, j) => ({ ok: status === 200, status, json: async () => structuredClone(j) });
    if (u.endsWith("/tags")) return res(200, { pages: pages.map((p) => ({ id: p.page_id })) });
    const pg = pages[Number(u.match(/pages\/(\d+)$/)[1]) - 1];
    if (!pg) return res(404, { error: "no page" });
    if (o.method !== "POST") return res(200, pg);
    const b = JSON.parse(o.body);
    if (b.base_hash !== pg.hash) return res(409, { error: "changed" });
    posts.push({ u, b });
    pg.hash += "+";
    pg.strokes = [...pg.strokes.filter((s) => !b.erase.includes(s.id)), ...b.add.map((a, i) => asDrawn(a.p, `2:${posts.length}${i}`))];
    if (lose) { lose--; throw new TypeError("Failed to fetch"); }
    return res(200, { hash: pg.hash, edit_id: posts.length });
  };
});

test("a stroke is known again on the page it was saved to", () => {
  assert.ok(sameStroke(P, asDrawn(P)));
  assert.ok(!sameStroke(other, asDrawn(P)));
  assert.ok(!sameStroke(P.slice(0, 9), asDrawn(P)));
  assert.ok(sameStroke([5, 5, 0.6], { seg: [{ p: [5, 5, 5.5, 5] }] }) && !sameStroke([5, 5, 0.6], { seg: [{ p: [5, 7, 5.5, 7] }] }));  // a dot
  const v = { strokes: [asDrawn(P), { id: "1:7", seg: [] }] };
  const left = unsaved(entry({ added: [{ p: P }, { p: other }], erased: ["1:7", "1:8"] }), v);
  assert.deepEqual([left.added, left.erased], [[{ p: other }], ["1:7"]]);
});

test("what waits is sent on top of the page as it is now, and then gone", async () => {
  const key = keptKey("d", 2, "p2");
  writeKept(key, entry());
  await sendAll("/api");
  assert.equal(posts.length, 1);
  assert.deepEqual([posts[0].u, posts[0].b], ["/api/edit/docs/d/pages/2", { base_hash: "h2", add: [{ p: P }], erase: [], texts: [] }]);
  assert.equal(listKept().length, 0);
});

test("no connection keeps it; an answer that got lost is not sent twice", async () => {
  const key = keptKey("d", 2, "p2");
  writeKept(key, entry());
  down = true;
  await sendAll("/api");
  assert.equal(listKept().length, 1);
  down = false; lose = 1;  // the save arrives, its answer does not
  await sendAll("/api");
  assert.equal(listKept().length, 1);
  await sendAll("/api");
  assert.equal(listKept().length, 0);
  assert.equal(posts.length, 1);
  assert.equal(pages[1].strokes.length, 1);
});

test("the page moved: found by its id; removed or read-only: kept and marked, not sent again", async () => {
  writeKept(keptKey("d", 2, "p2"), entry());
  pages.unshift({ page_id: "new", hash: "h0", strokes: [], editable: true });
  await sendAll("/api");
  assert.equal(posts[0].u, "/api/edit/docs/d/pages/3");
  assert.equal(pages[1].strokes.length, 0);
  writeKept(keptKey("d", 9, "gone"), entry({ n: 9, pageId: "gone" }));
  pages[0].editable = false;
  writeKept(keptKey("d", 1, "new"), entry({ n: 1, pageId: "new" }));
  await sendAll("/api");
  assert.ok(!readKept(keptKey("d", 9, "gone")).error);  // not on the first look: the tablet may be syncing
  for (let i = 0; i < 20; i++) await sendAll("/api");
  assert.equal(posts.length, 1);
  assert.deepEqual(listKept().map((k) => k.entry.error).sort(), ["the page was removed", "this page is read-only"]);
});

test("the page on screen is the editor's own", async () => {
  writeKept(keptKey("d", 2, "p2"), entry());
  holdPage("d", 2, "p2");
  await sendAll("/api");
  assert.equal(posts.length, 0);
  holdPage("d", 2, "px");  // another page has that number now
  await sendAll("/api");
  assert.equal(posts.length, 1);
});

test("more than one save may carry goes in several", async () => {
  const many = Array.from({ length: 900 }, (_, i) => ({ p: [i, 0, 0.6, i, 9, 0.6, i + 1, 9, 0.6], st: {} }));
  writeKept(keptKey("d", 2, "p2"), entry({ added: many }));
  await sendAll("/api");
  assert.deepEqual(posts.map((p) => p.b.add.length), [400, 400, 100]);
  assert.equal(listKept().length, 0);
  assert.equal(oneSave({ added: many, erased: new Set(["1:1"]), texts: [] }).erased.length, 1);
});

test("strokes written while a save was on its way stay; entries from before 2026-12-28 still read", () => {
  const key = keptKey("d", 2, "p2");
  writeKept(key, entry({ added: [{ p: P }, { p: other }], erased: ["1:1"] }));
  dropSent(key, { added: [{ p: P }], erased: ["1:1"], texts: [] });
  assert.deepEqual(readKept(key).added, [{ p: other }]);
  localStorage.setItem("rmEdit.kept.v1:d:4", JSON.stringify({ added: [{ p: P }], texts: [] }));
  const old = readKept("rmEdit.kept.v1:d:4");
  assert.deepEqual([old.doc, old.n, old.erased], ["d", 4, []]);
  assert.deepEqual(saveBody("h", { added: [{ p: P, st: { c: "red" } }], erased: new Set(["a"]), texts: [] }), { base_hash: "h", add: [{ p: P, c: "red" }], erase: ["a"], texts: [] });
});
