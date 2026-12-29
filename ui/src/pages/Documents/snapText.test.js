import test from "node:test";
import assert from "node:assert/strict";
import { startAt, pick, pieces, entryOf } from "./snapText.js";
import { sameStroke, saveBody } from "./outbox.js";

// two columns, each three lines of 50-wide words, 10 apart; the file has the left column first
const line = (x, y, words) => ({ y, h: 42, w: words.map((s, i) => [x + i * 60, x + i * 60 + 50, s + (i < words.length - 1 ? " " : ""), y + i]) });
const L = [line(0, 0, ["gold", "may", "recover"]), line(0, 50, ["said", "the", "bank"]), line(0, 100, ["on", "friday"]),
  line(400, 0, ["right", "side"]), line(400, 50, ["more", "text"])];
const words = (p) => pieces(p).map((g) => g.s);

test("a stroke on a line takes the words it covers, whole", () => {
  assert.equal(startAt(L, 20, 22), 0);
  assert.deepEqual(pieces(pick(L, 0, [20, 22], [80, 25])), [{ s: "gold may", r: [-7, 0, 124, 42], i: 0 }]);  // a sixth of the height past the letters
  assert.deepEqual(words(pick(L, 0, [80, 22], [20, 25])), ["gold may"]);  // right to left
  assert.deepEqual(words(pick(L, 0, [20, 22], [20, 22])), ["gold"]);      // a tap: that word
  assert.deepEqual(words(pick(L, 0, [48, 22], [122, 22])), ["may"]);      // neighbours only just touched stay out
});

test("a hand that is not level stays on its line; a real move down goes on", () => {
  assert.deepEqual(words(pick(L, 0, [20, 20], [140, 52])), ["gold may recover"]);
  assert.deepEqual(words(pick(L, 0, [80, 20], [80, 72])), ["may recover", "said the"]);
  assert.deepEqual(words(pick(L, 1, [80, 72], [80, 20])), ["may recover", "said the"]);
  assert.deepEqual(words(pick(L, 0, [80, 20], [20, 120])), ["may recover", "said the bank", "on"]);
});

test("only what stands between the two ends is taken, whatever the file's order", () => {
  const odd = [L[0], line(0, 900, ["footer"]), L[1]];
  assert.deepEqual(words(pick(odd, 0, [80, 20], [80, 72])), ["may recover", "said the"]);
  const mixed = [L[0], L[3], L[1], L[4], L[2]];  // columns stored row by row
  assert.deepEqual(words(pick(mixed, 0, [20, 20], [80, 120])), ["gold may recover", "said the bank", "on friday"]);
});

test("beside the text there is nothing to snap to", () => {
  assert.equal(startAt(L, 250, 20), null);
  assert.equal(startAt(L, 20, 300), null);
  assert.equal(startAt([], 20, 20), null);
});

test("words already highlighted are not highlighted twice", () => {
  assert.deepEqual(pieces(pick(L, 0, [5, 20], [165, 20]), [[60, 0, 50, 40]]).map((g) => g.s), ["gold", "recover"]);
  assert.deepEqual(pieces(pick(L, 0, [5, 20], [100, 20]), [[0, 0, 110, 40]]), []);
});

test("an entry is sent with its words, and known again on the page", () => {
  const e = entryOf({ s: "gold may", r: [0, 0, 110, 40] });
  assert.deepEqual(saveBody("h", { added: [e], erased: [], texts: [] }).add, [{ p: [0, 20, 1, 110, 20, 1], t: "highlighter", g: { s: "gold may", r: [0, 0, 110, 40] } }]);
  assert.ok(sameStroke(e.p, { seg: [{ p: [0, 20, 110, 20] }] }));
});
