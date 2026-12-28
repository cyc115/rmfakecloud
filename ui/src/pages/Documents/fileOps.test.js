// Run: cd ui && npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { NO_FILTER, docsUnder, filterChoices, folderRows, indexTree, itemsText, matchesFilter, readingPercent, readingState, restoreMoves, rulesForTag, tagCounts, undoMoves } from "./fileOps.js";

const entries = [
  { id: "root", name: "My Files", isFolder: true, children: [
    { id: "a", name: "A", isFolder: true, children: [
      { id: "b", name: "B", isFolder: true, children: [{ id: "f", name: "f" }] },
      { id: "g", name: "g" },
    ] },
    { id: "h", name: "h" },
  ] },
  { id: "trash", name: "Trash", isFolder: true, children: [
    { id: "t1", name: "t1", trashedFrom: "a" },
    { id: "t2", name: "t2", trashedFrom: "" },
    { id: "t3", name: "t3" },
    { id: "td", name: "td", isFolder: true, trashedFrom: "a", children: [{ id: "in", name: "in" }] },
  ] },
];

test("indexTree knows the parent of items in closed folders and what is in the Trash", () => {
  const ix = indexTree(entries);
  assert.equal(ix.get("f").parentId, "b");
  assert.equal(ix.get("h").parentId, "root");
  assert.equal(ix.get("f").inTrash, false);
  assert.equal(ix.get("in").inTrash, true);
  assert.equal(ix.get("trash").inTrash, true);
});

test("folderRows lists the folders, without the moved ones and their insides", () => {
  assert.deepEqual(folderRows(entries).map((r) => [r.id, r.depth, r.path]), [["root", 0, "My Files"], ["a", 1, "A"], ["b", 2, "A / B"]]);
  assert.deepEqual(folderRows(entries, ["a"]).map((r) => r.id), ["root"]);
});

test("undoMoves puts every item back, one move per folder", () => {
  assert.deepEqual(undoMoves(indexTree(entries), ["f", "g", "b", "h"]),
    [{ ids: ["f"], parentId: "b" }, { ids: ["g", "b"], parentId: "a" }, { ids: ["h"], parentId: "" }]);
});

test("restoreMoves asks only for items without a known folder", () => {
  assert.deepEqual(restoreMoves(indexTree(entries), ["t1", "t2", "t3", "td", "in"]), {
    moves: [{ ids: ["t1", "td"], parentId: "a" }, { ids: ["t2"], parentId: "" }],
    unknown: ["t3", "in"],
  });
});

test("tagCounts merges spellings of one tag", () => {
  assert.deepEqual(tagCounts({ 1: ["To-Do", "x"], 2: ["to do"], 3: [] }), [{ tag: "To-Do", count: 2 }, { tag: "x", count: 1 }]);
});

test("rulesForTag finds live rules by any spelling, and none when automation is off or dry", () => {
  const rules = [
    { id: "1", enabled: true, when: { trigger: { type: "finished_reading" }, orTriggers: [{ type: "tag_is", tag: "Read" }] } },
    { id: "2", enabled: false, when: { trigger: { type: "tag_is", tag: "read" } } },
    { id: "3", enabled: true, when: { subject: "page", trigger: { type: "page_tagged", tag: "extract" } } },
    { id: "4", enabled: true, when: { trigger: { type: "not_opened_for_days" } }, conditions: [{ type: "tag_is_not", tag: "read" }] },
  ];
  const live = { settings: { enabled: true, mode: "live" }, rules };
  assert.deepEqual(rulesForTag(live, " READ").map((r) => r.id), ["1"]);
  assert.deepEqual(rulesForTag(live, "extract").map((r) => r.id), ["3"]);
  assert.deepEqual(rulesForTag(live, ""), []);
  assert.deepEqual(rulesForTag({ settings: { enabled: true, mode: "dry" }, rules }, "read"), []);
  assert.deepEqual(rulesForTag(null, "read"), []);
});

test("itemsText", () => {
  assert.equal(itemsText(1), "1 item");
  assert.equal(itemsText(3), "3 items");
});

const doc = (id, page, pages, ...tags) => ({ id, name: id, reading: { page, pages }, ...(tags.length ? { tags } : {}) });
const shelf = [doc("a", 0, 0, "Paper"), doc("b", 1, 300, "paper", "AI"), doc("c", 10, 10, "ai"), { id: "nb", name: "nb" }, doc("e", 5, 10)];

test("readingState and readingPercent", () => {
  assert.deepEqual(shelf.map(readingState), ["unread", "reading", "finished", null, "reading"]);
  assert.equal(readingPercent({ page: 1, pages: 300 }), 1);
  assert.equal(readingPercent({ page: 299, pages: 300 }), 99);
});

test("matchesFilter wants the state and every tag", () => {
  const ids = (f) => shelf.filter((d) => matchesFilter(d, { ...NO_FILTER, ...f })).map((d) => d.id);
  assert.equal(ids({}).length, 5);
  assert.deepEqual(ids({ status: "reading" }), ["b", "e"]);
  assert.deepEqual(ids({ tags: ["paper", "ai"] }), ["b"]);
  assert.deepEqual(ids({ status: "finished", tags: ["paper"] }), []);
});

test("filterChoices counts what a tap would show, and keeps every choice in place", () => {
  assert.deepEqual(filterChoices(shelf, NO_FILTER), { total: 5,
    statuses: [{ status: "unread", count: 1 }, { status: "reading", count: 2 }, { status: "finished", count: 1 }],
    tags: [{ key: "ai", tag: "AI", count: 2 }, { key: "paper", tag: "Paper", count: 2 }] });
  const f = filterChoices(shelf, { status: "finished", tags: ["paper"] });
  assert.deepEqual(f.statuses.map((s) => [s.status, s.count]), [["unread", 1], ["reading", 1], ["finished", 0]]);
  assert.deepEqual(f.tags.map((t) => [t.key, t.count]), [["ai", 0], ["paper", 0]]);
  assert.equal(f.total, 2);
  assert.deepEqual(filterChoices([{ id: "nb" }], NO_FILTER), { total: 1, statuses: [], tags: [] });
});

test("docsUnder finds documents in subfolders", () => {
  const leaf = (id) => ({ id, isLeaf: true });
  assert.deepEqual(docsUnder({ children: [leaf("x"), { children: [leaf("y"), { children: [] }] }] }).map((d) => d.id), ["x", "y"]);
  assert.deepEqual(docsUnder(null), []);
});
