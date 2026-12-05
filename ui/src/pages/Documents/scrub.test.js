// Run: cd ui && npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { swipeStep, scrubMove, pageFraction, FINE_PX_PER_PAGE } from "./scrub.js";

test("swipe left is next, right is previous", () => {
  assert.equal(swipeStep(-120, 10), 1);
  assert.equal(swipeStep(120, -10), -1);
});

test("short, vertical or two-finger gestures do not page", () => {
  assert.equal(swipeStep(-40, 0), 0);
  assert.equal(swipeStep(-100, 90), 0);
  assert.equal(swipeStep(-200, 0, 2), 0);
});

test("scrubbing is relative: no jump on touch, the whole track spans the doc", () => {
  assert.equal(scrubMove(10, 0, 0, 132, 300), 10);
  assert.equal(scrubMove(1, 300, 0, 132, 300), 132);
  assert.equal(scrubMove(132, 500, 0, 132, 300), 132);
  assert.equal(scrubMove(5, -999, 0, 132, 300), 1);
});

test("away from the bar a long doc scrubs one page per FINE_PX_PER_PAGE", () => {
  const coarse = scrubMove(50, 24, 0, 500, 300);
  const fine = scrubMove(50, FINE_PX_PER_PAGE, 60, 500, 300);
  assert.ok(coarse - 50 > 30);
  assert.equal(fine, 51);
  // a short doc keeps its own (already fine) speed
  assert.equal(scrubMove(2, 30, 60, 4, 300), scrubMove(2, 30, 0, 4, 300));
});

test("page fraction", () => {
  assert.equal(pageFraction(1, 132), 0);
  assert.equal(pageFraction(132, 132), 1);
  assert.equal(pageFraction(1, 1), 0);
});
