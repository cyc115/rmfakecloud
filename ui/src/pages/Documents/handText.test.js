import test from "node:test";
import assert from "node:assert/strict";
import { onLine, ruledLines, textRows, textWidth, textXh } from "./handText.js";

// a white page picture with lines [x0, x1, y, colour]
function picture(W, H, lines) {
  const a = new Uint8ClampedArray(W * H * 4).fill(255);
  for (const [x0, x1, y, c] of lines) for (let x = x0; x <= x1; x++) a.set([...c, 255], (y * W + x) * 4);
  return (x, y, w, h) => {
    const o = new Uint8ClampedArray(w * h * 4);
    for (let r = 0; r < h; r++) o.set(a.subarray(((y + r) * W + x) * 4, ((y + r) * W + x + w) * 4), r * w * 4);
    return o;
  };
}
const BLUE = [120, 150, 210], column = (n) => Array.from({ length: n }, (_, i) => [400, 560, 100 + 20 * i, BLUE]);

test("the widths are the hand font's", () => {
  assert.ok(Math.abs(textWidth("the quick brown fox jumps over", 24) - 1038) < 3);
  assert.ok(Math.abs(textWidth("Type, then Enter", 24) - 534) < 3);
  assert.equal(textWidth("\u2019", 24), textWidth("'", 24));
});

test("text wraps at the edge, keeps new lines and blank ones, hangs under a list marker", () => {
  const rows = textRows("one two three four\n\nend  \n", 20, 200).map((r) => r.s);
  assert.deepEqual(rows.slice(-2), ["", "end"]);
  assert.equal(rows.slice(0, -2).join(" "), "one two three four");
  assert.ok(rows.length > 3 && rows.every((r) => textWidth(r, 20) <= 200));
  const list = textRows("- [ ] call the bank about it", 20, 300);
  assert.ok(list.length > 1 && list[0].dx === 0 && Math.abs(list[1].dx - textWidth("- [ ] ", 20)) < 1e-9);
  assert.deepEqual(textRows("incomprehensibilities", 20, 50).map((r) => r.s), ["incomprehensibilities"]);
});

test("the letters fit the row", () => {
  assert.equal(textXh(104), 24);
  assert.ok(textXh(40) < 14);
});

test("the ruled lines of the tapped column are found, not those of the text beside it", () => {
  const read = picture(600, 800, [...column(20), [20, 380, 60, [0, 0, 0]], [20, 380, 300, [0, 0, 0]]]);
  const l = ruledLines(read, 600, 800, 450, 0.4);
  assert.equal(l.ys.length, 20);
  assert.deepEqual([l.x0, l.x1, l.pitch], [400, 560, 20]);
  assert.equal(ruledLines(read, 600, 800, 200, 0.4), null);  // two lines are no ruled paper
  assert.equal(ruledLines(picture(600, 800, []), 600, 800, 200, 0.4), null);
});

test("faint lines, a coloured page's edge and uneven rounding are fine", () => {
  const read = picture(600, 800, Array.from({ length: 20 }, (_, i) => [400, 560, Math.round(100 + 20.4 * i), [225, 230, 240]]));
  const l = ruledLines(read, 600, 800, 590, 0.4);
  assert.equal(l, null);
  assert.ok(Math.abs(ruledLines(read, 600, 800, 500, 0.4).pitch - 20.4) < 0.2);
});

test("a tap writes on the line under it", () => {
  const l = { ys: [100, 120, 140], pitch: 20 };
  assert.equal(onLine(l, 112), 120);
  assert.equal(onLine(l, 122), 120);  // on the line itself
  assert.equal(onLine(l, 40), null);
  assert.equal(onLine(l, 180), null);
});
