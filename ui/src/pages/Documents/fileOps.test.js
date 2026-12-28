// Run: cd ui && npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { folderRows, indexTree, itemsText, restoreMoves, rulesForTag, tagCounts, undoMoves } from "./fileOps.js";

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
