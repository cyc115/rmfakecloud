// The highlighter on a PDF's own text: which printed words a stroke covers, like selecting text. Lines come from
// rm-pages (…/pages/{n}/text): [{y, h, w: [[x0, x1, "word ", i], ...]}] in page units, in reading order; y and h are
// the band the tablet draws on that line, i the word's first character on the page. What is picked is saved as the tablet's own snapping highlighter saves it, one piece per printed line.

const gap = (v, a, b) => (v < a ? a - v : v > b ? v - b : 0);
const ends = (l) => [l.w[0][0], l.w[l.w.length - 1][1]];

// startAt(lines, x, y) the line a stroke that starts there is on, or null: beside the text, a freehand stroke
export function startAt(lines, x, y) {
  let best = null, near = Infinity;
  lines.forEach((l, i) => {
    const [x0, x1] = ends(l), dx = gap(x, x0, x1), dy = gap(y, l.y, l.y + l.h);
    if (dx > l.h || dy > l.h * 0.35) return;
    const d = Math.hypot(dx, dy) + Math.abs(y - l.y - l.h / 2) * 0.01;  // where two lines overlap, the closer middle
    if (d < near) { near = d; best = i; }
  });
  return best;
}

// the line the stroke has come to; the one it started on holds it a little, as a hand is never quite level
function lineTo(lines, from, x, y) {
  let best = from, near = Infinity;
  lines.forEach((l, i) => {
    const [x0, x1] = ends(l), dx = gap(x, x0, x1), dy = gap(y, l.y, l.y + l.h);
    const d = Math.hypot(dx, dy * 2) + Math.abs(y - l.y - l.h / 2) * 0.01 - (i === from ? l.h * 0.7 : 0);
    if (d < near) { near = d; best = i; }
  });
  return best;
}

// index of the word at x; `side` +1 = the first word of what is picked, -1 = its last: one that is only just
// touched (less than a quarter of it) is left out, unless it is all there is
function wordAt(l, x, side) {
  let best = 0, near = Infinity;
  l.w.forEach(([a, b], i) => { const d = gap(x, a, b); if (d < near) { near = d; best = i; } });
  const [a, b] = l.w[best], part = (x - a) / Math.max(1, b - a);
  if (side > 0 && part > 0.75 && best < l.w.length - 1) return best + 1;
  if (side < 0 && part < 0.25 && best > 0) return best - 1;
  return best;
}

// pick(lines, from, [x0, y0], [x1, y1]) the words between where the stroke started (on line `from`) and where it is:
// [{l: line, w: its picked words}]
export function pick(lines, from, [x0], [x1, y1]) {
  const to = lineTo(lines, from, x1, y1);
  if (to === from) {
    const l = lines[from], a = Math.min(x0, x1), b = Math.max(x0, x1);
    const i = wordAt(l, a, 1), j = wordAt(l, b, -1);
    return [{ l, w: i <= j ? l.w.slice(i, j + 1) : [l.w[wordAt(l, (a + b) / 2, 0)]] }];
  }
  const down = to > from, [i, j] = down ? [from, to] : [to, from], [xi, xj] = down ? [x0, x1] : [x1, x0];
  const mid = (l) => l.y + l.h / 2, top = Math.min(mid(lines[i]), mid(lines[j])), bottom = Math.max(mid(lines[i]), mid(lines[j]));
  const [a0, a1] = ends(lines[i]), [b0, b1] = ends(lines[j]);
  const out = [];
  for (let k = i; k <= j; k++) {
    const l = lines[k];
    if (k === i) out.push({ l, w: l.w.slice(wordAt(l, xi, 1)) });
    else if (k === j) out.push({ l, w: l.w.slice(0, wordAt(l, xj, -1) + 1) });
    // between them in the file, but only what also stands between them on the page, in their column(s)
    else if (mid(l) > top && mid(l) < bottom && ends(l)[1] > Math.min(a0, b0) && ends(l)[0] < Math.max(a1, b1)) out.push({ l, w: l.w });
  }
  return out;
}

// pieces(picked, rects) what to save of it: [{s: words, r: [x, y, w, h], i}], reaching a sixth of the band's height
// past the first and last letter as the tablet's do, without words a highlight in `rects`
// ([x, y, w, h]) already covers
export function pieces(picked, rects = []) {
  const out = [];
  for (const { l, w } of picked) {
    let run = null;
    for (const [a, b, s, i] of w) {
      const m = (a + b) / 2, y = l.y + l.h / 2;
      if (rects.some(([x, t, rw, rh]) => m > x && m < x + rw && y > t && y < t + rh)) { run = null; continue; }
      if (!run) { run = { s: "", a, b, l, i }; out.push(run); }
      run.s += s; run.b = b;
    }
  }
  const r2 = (v) => Math.round(v * 100) / 100;
  return out.map(({ s, a, b, l, i }) => ({ s: s.trimEnd(), r: [r2(a - l.h / 6), l.y, r2(b - a + l.h / 3), l.h], i })).filter((p) => p.s);
}

// the stroke entry of one piece: its middle line as points, the words in its style (outbox.js sends both)
export const entryOf = (g) => {
  const y = Math.round((g.r[1] + g.r[3] / 2) * 100) / 100;
  return { p: [g.r[0], y, 1, Math.round((g.r[0] + g.r[2]) * 100) / 100, y, 1], st: { t: "highlighter", g } };
};
