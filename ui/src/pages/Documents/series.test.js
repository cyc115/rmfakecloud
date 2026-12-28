// Run: cd ui && npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { foldSeries, seriesOf } from "./series.js";

const same = (...names) => new Set(names.map((n) => seriesOf(n)?.key)).size === 1;

test("seriesOf: names that differ in a date or number are one series", () => {
  assert.ok(same("Week of 2026-12-21", "Week of 2026-12-07", "Week  of 2026.1.5"));
  assert.ok(same("Digest Dec 21, 2026", "Digest January 3 2027"));
  assert.ok(same("Notes 3 Dec", "Notes 14 November"));
  assert.ok(!same("Week of 2026-12-21", "Week of 2026-12-21 (draft)"));
  assert.equal(seriesOf("Week of 2026-12-21").label, "Week of");
  assert.equal(seriesOf("2026-12-21 Market report").label, "Market report");
  assert.equal(seriesOf("第3期").label, "第 期");
  assert.equal(seriesOf("March of progress"), null);
  assert.equal(seriesOf("2026-12-21"), null);
  assert.equal(seriesOf("2408.13296v2.pdf"), null);
  assert.ok(!same("Backtest (2026-10-11)", "Handwriting - 2026-10-24"));
});

test("foldSeries folds three or more of one folder, and keeps the rest in place", () => {
  const n = (id, name, folder = "a", isLeaf = true) => ({ id, isLeaf, folder, data: { name, size: 10, lastModified: `2026-12-0${id}T00:00:00Z` } });
  const list = [n(1, "Week of 2026-12-21"), n(2, "Paper"), n(3, "Week of 2026-12-14"), n(4, "Week of 2026-12-07"), n(5, "Week of 2026-11-30", "b"),
    n(6, "Report 1"), n(7, "Report 2"), n(8, "Week of 1", "a", false)];
  const rows = foldSeries(list, (x) => x.folder);
  assert.deepEqual(rows.map((r) => r.data.name), ["Week of", "Paper", "Week of 2026-11-30", "Report 1", "Report 2", "Week of 1"]);
  assert.deepEqual(rows[0].children.map((c) => c.id), [1, 3, 4]);
  assert.deepEqual([rows[0].data.size, rows[0].data.lastModified], [30, "2026-12-04T00:00:00Z"]);
});
