import test from "node:test";
import assert from "node:assert/strict";
import { deeper, filterFrom, filterSearch, itemPath, openedFrom } from "./address.js";
import { NO_FILTER } from "./fileOps.js";

test("each folder, and the Trash, has its own address", () => {
  assert.equal(itemPath("root"), "/documents");
  assert.equal(itemPath("trash"), "/documents/trash");
  assert.equal(itemPath("a1"), "/documents/a1");
});

test("a filter survives the address, whatever is in its tags", () => {
  for (const f of [{ status: "unread", tags: [] }, { status: "", tags: ["a&b", "读书", "to do"] }, { status: "reading", tags: ["x"] }]) {
    assert.deepEqual(filterFrom(filterSearch(f)), f);
  }
  assert.equal(filterSearch(NO_FILTER), "");
  assert.equal(filterFrom(""), NO_FILTER);
  assert.equal(filterFrom("?status=nonsense&tag=&page=3"), NO_FILTER);
  assert.deepEqual(filterFrom("?tag=a&tag=a").tags, ["a"]);
});

test("the way back to the folder grows with every page turned", () => {
  const s = openedFrom("f", "?tag=a");
  assert.deepEqual(deeper(deeper(s)), { from: { id: "f", search: "?tag=a" }, depth: 3 });
  assert.deepEqual(deeper(undefined), { depth: 1 });  // a link opened directly: no folder underneath
});
