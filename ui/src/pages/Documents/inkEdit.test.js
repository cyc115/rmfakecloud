import { test } from "node:test";
import assert from "node:assert/strict";
import { canEdit, folderPath, withEditParam, editParam, afterSave, Saver, readPdfAccess, writePdfAccess, shiftPages } from "./inkEdit.js";

const node = (name, type, ...folders) => {
  let parent = { id: "__REACT_ARBORIST_INTERNAL_ROOT__", data: { name: "" }, parent: null };
  folders.forEach((f, i) => { parent = { id: `f${i}`, data: { name: f, isFolder: true }, parent }; });
  return { id: "d", data: { name, type }, parent };
};

test("the pen shows on Mike's inbox and Work notebooks and AI scratch notebooks only", () => {
  assert.equal(folderPath(node("inbox", "notebook", "Notebooks")), "Notebooks");
  assert.ok(canEdit(node("inbox", "notebook", "Notebooks")));
  assert.ok(canEdit(node("Work", "notebook", "Notebooks")));
  assert.ok(canEdit(node("Daily", "notebook", "Notebooks", "inbox")));
  assert.ok(canEdit(node("AI rm-edit test", "notebook")));
  assert.ok(!canEdit(node("Ideas", "notebook", "Notebooks")));
  assert.ok(!canEdit(node("inbox", "notebook")));
  assert.ok(!canEdit(node("AI in software engineering at Google", "pdf", "Papers")));
  assert.ok(!canEdit(node("inbox", "pdf", "Notebooks")));
  assert.ok(!canEdit(null));
});

test("?edit=1 is set and cleared without touching ?page", () => {
  assert.equal(withEditParam("?page=4", true), "?page=4&edit=1");
  assert.equal(withEditParam("?page=4&edit=1", false), "?page=4");
  assert.equal(withEditParam("?edit=1", false), "");
  assert.ok(editParam("?page=2&edit=1") && !editParam("?page=2"));
});

test("a save folds the changes it sent into one undo step", () => {
  const stack = [{ kind: "saved", editId: 1 }, { kind: "add" }, { kind: "erase" }, { kind: "add", late: true }];
  assert.deepEqual(afterSave(stack, 3, 2),
    [{ kind: "saved", editId: 1 }, { kind: "saved", editId: 2 }, { kind: "add", late: true }]);
  assert.deepEqual(afterSave([{ kind: "text" }], 1, 5), [{ kind: "saved", editId: 5 }]);
});

function fakeTimers() {
  const t = { now: 0, q: [], id: 0 };
  t.setTimeout = (fn, ms) => { t.q.push({ id: ++t.id, at: t.now + ms, fn }); return t.id; };
  t.clearTimeout = (id) => { t.q = t.q.filter((x) => x.id !== id); };
  t.advance = async (ms) => {
    t.now += ms;
    for (;;) {
      const due = t.q.filter((x) => x.at <= t.now).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      t.q = t.q.filter((x) => x !== due);
      due.fn();
      await new Promise((r) => setImmediate(r));
    }
  };
  return t;
}

test("the saver waits for the pen to rest, then saves once", async () => {
  const timers = fakeTimers();
  let saves = 0;
  const s = new Saver({ save: async () => { saves++; return true; }, delay: 1000, timers });
  s.poke(); await timers.advance(600);
  s.poke(); await timers.advance(600);  // a second stroke restarts the wait
  assert.equal(saves, 0);
  await timers.advance(400);
  assert.equal(saves, 1);
  await timers.advance(5000);
  assert.equal(saves, 1);
});

test("a change during a save is saved right after it; a failure retries", async () => {
  const timers = fakeTimers();
  let release, saves = 0, fail = false;
  const s = new Saver({
    save: () => { saves++; if (fail) return Promise.resolve(false); return new Promise((r) => { release = r; }); },
    delay: 1000, retryMs: 4000, timers,
  });
  const first = s.flush();
  assert.ok(s.busy);
  const second = s.flush();  // e.g. turning the page while a save is in flight
  release(true);
  await new Promise((r) => setImmediate(r));
  assert.equal(saves, 2);
  release(true);
  assert.equal(await first, true);
  assert.equal(await second, true);
  assert.ok(!s.busy);
  fail = true;
  assert.equal(await s.flush(), false);
  assert.equal(saves, 3);
  await timers.advance(4000);
  assert.equal(saves, 4);
});

test("the last yes for a PDF is remembered per document, a no is not", () => {
  const m = new Map();
  const st = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
  assert.equal(readPdfAccess("a", st), false);
  writePdfAccess("a", true, st);
  assert.equal(readPdfAccess("a", st), true);
  assert.equal(readPdfAccess("b", st), false);
  writePdfAccess("a", false, st);
  assert.equal(readPdfAccess("a", st), false);
  assert.equal(m.size, 0);
  const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
  writePdfAccess("a", true, broken);
  assert.equal(readPdfAccess("a", broken), false);
});

test("shiftPages keeps every page's entry under its new number", () => {
  const m = new Map([[1, "a"], [2, "b"], [4, "d"]]);
  shiftPages(m, 2, 1);
  assert.deepEqual([...m], [[1, "a"], [3, "b"], [5, "d"]]);
  shiftPages(m, 3, -1);
  assert.deepEqual([...m], [[1, "a"], [4, "d"]]);
});
