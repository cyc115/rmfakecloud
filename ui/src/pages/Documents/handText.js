// Typed text as rm-pages writes it: its hand font's widths and word wrap (homelab scripts/rm-pages handfont.py,
// ink.wrap_rows), so what is on screen while typing breaks where the ink will. And the ruled lines printed on a
// PDF page, so that the text stands on them.
// ADV: how far each letter moves on, in x-heights (printed from handfont._advance / x-height).
const ADV = {" ":1.353,"!":0.247,"\"":0.626,"#":1.893,"$":1.639,"%":1.787,"&":2.036,"'":0.397,"(":0.836,")":0.987,"*":1.499,"+":1.541,",":0.467,"-":0.889,".":0.308,"/":1.365,"0":1.806,"1":0.668,"2":1.541,"3":1.463,"4":1.446,"5":1.532,"6":1.876,"7":1.586,"8":1.84,"9":1.488,":":0.45,";":0.255,"<":1.409,"=":1.393,">":1.393,"?":1.446,"@":3.18,"A":1.885,"B":2.114,"C":2.089,"D":1.913,"E":1.737,"F":2.053,"G":2.089,"H":1.683,"I":0.299,"J":1.532,"K":1.692,"L":1.725,"M":2.352,"N":1.832,"O":1.938,"P":1.893,"Q":2.131,"R":1.938,"S":1.885,"T":1.823,"U":1.622,"V":1.77,"W":2.845,"X":1.787,"Y":1.499,"Z":1.84,"[":1.258,"\\":1.446,"]":1.611,"^":0.819,"_":2.069,"`":0.397,"a":1.488,"b":1.647,"c":1.683,"d":1.56,"e":1.488,"f":1.683,"g":1.541,"h":1.446,"i":0.705,"j":0.467,"k":1.401,"l":0.565,"m":2.369,"n":1.356,"o":1.549,"p":1.446,"q":1.446,"r":1.463,"s":1.303,"t":1.172,"u":1.401,"v":1.507,"w":2.167,"x":1.356,"y":1.647,"z":1.409,"{":0.979,"|":0.389,"}":1.155,"~":1.258,"¡":0.247,"¢":0.389,"£":1.725,"¥":1.499,"¦":0.116,"¨":1.586,"©":1.938,"ª":0.744,"«":0.845,"®":1.938,"°":0.696,"±":1.233,"²":0.772,"³":0.73,"´":1.057,"·":0.369,"¸":2.089,"¹":0.336,"º":0.696,"»":0.836,"¼":2.03,"½":2.122,"¾":2.791,"¿":1.446,"À":1.885,"Á":1.885,"Â":1.885,"Ã":1.885,"Ä":1.885,"Å":1.885,"Æ":2.964,"Ç":2.089,"È":1.737,"É":1.737,"Ê":1.737,"Ë":1.737,"Ì":0.299,"Í":0.299,"Î":0.299,"Ï":0.299,"Ð":1.913,"Ñ":1.832,"Ò":1.938,"Ó":1.938,"Ô":1.938,"Õ":1.938,"Ö":1.938,"×":1.356,"Ø":1.938,"Ù":1.622,"Ú":1.622,"Û":1.622,"Ü":1.622,"Ý":1.499,"ß":2.114,"à":1.488,"á":1.488,"â":1.488,"ã":1.488,"ä":1.488,"å":1.488,"æ":2.824,"ç":1.683,"è":1.488,"é":1.488,"ê":1.488,"ë":1.488,"ì":0.705,"í":0.705,"î":0.705,"ï":0.705,"ñ":1.356,"ò":1.549,"ó":1.549,"ô":1.549,"õ":1.549,"ö":1.549,"÷":2.268,"ø":1.549,"ù":1.401,"ú":1.401,"û":1.401,"ü":1.401,"ý":1.647,"ÿ":1.647};
const SAME = { "\u2019": "'", "\u2018": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": "-" };

export const TEXT_MAX = 2000;    // edit.MAX_TEXT
export const NOTE_PITCH = 104;   // a notebook: one row every two rules
export const PLAIN_PITCH = 62;   // a PDF without lines
export const MIN_ROOM = 12;      // x-heights: less room than this to the edge, and the text starts further left
// textXh: the letters' x-height for rows this far apart (edit.TEXT_XH, ink.AI_XH)
export const textXh = (pitch) => Math.min(24, 0.34 * pitch);

export function textWidth(s, xh) {
  let w = 0;
  for (const c of s) w += /\s/.test(c) ? ADV[" "] : ADV[c] ?? ADV[SAME[c]] ?? ADV["?"];
  return w * xh;
}

function wrap(s, xh, room) {
  const rows = [];
  let cur = "";
  for (const word of s.trim().split(/\s+/)) {
    const next = cur ? cur + " " + word : word;
    if (cur && textWidth(next, xh) > room) { rows.push(cur); cur = word; } else cur = next;
  }
  return cur ? [...rows, cur] : rows;
}

// textRows the rows of a text `room` wide: [{s, dx}], dx = how far a wrapped row hangs under a list marker
export function textRows(s, xh, room) {
  const out = [];
  for (const line of s.replace(/\s+$/, "").split("\n")) {
    const rows = wrap(line, xh, room);
    if (!rows.length) { out.push({ s: "", dx: 0 }); continue; }
    const mark = ["- [ ] ", "- [x] ", "- [X] ", "- "].find((m) => line.startsWith(m));
    const dx = mark ? textWidth(mark, xh) : 0;
    out.push({ s: rows[0], dx: 0 });
    if (rows.length > 1) for (const r of wrap(rows.slice(1).join(" "), xh, room - dx)) out.push({ s: r, dx });
  }
  return out;
}

// ruledLines the evenly spaced ruled lines printed around x on a page picture, or null: {ys, x0, x1, pitch}.
// read(x, y, w, h) = the RGBA bytes of a part of it (as getImageData); W, H its size and x in its pixels;
// k = pixels per page unit.
export function ruledLines(read, W, H, x, k) {
  const half = Math.max(4, Math.round(20 * k));
  const left = Math.max(0, Math.min(W - 2 * half, Math.round(x) - half)), n = 2 * half;
  if (left + n > W) return null;
  const d = read(left, 0, n, H);
  const count = new Map();  // the paper: the commonest colour
  for (let i = 0; i < d.length; i += 4 * 7) { const c = (d[i] >> 3) << 10 | (d[i + 1] >> 3) << 5 | d[i + 2] >> 3; count.set(c, (count.get(c) || 0) + 1); }
  let paper = 0, most = 0;
  for (const [c, m] of count) if (m > most) { most = m; paper = c; }
  const bg = [(paper >> 10 << 3) + 4, ((paper >> 5 & 31) << 3) + 4, ((paper & 31) << 3) + 4];
  const off = (a, i) => Math.abs(a[i] - bg[0]) + Math.abs(a[i + 1] - bg[1]) + Math.abs(a[i + 2] - bg[2]);
  // rows of the strip that are drawn on from side to side, neighbours taken together: thin ones are lines
  const lines = [];
  for (let y = 0, from = -1, best = 0, at = 0; y <= H; y++) {
    let hit = y < H ? 0 : -1, sum = 0;
    if (y < H) for (let i = 0; i < n; i++) { const v = off(d, (y * n + i) * 4); if (v > 36) hit++; sum += v; }
    if (hit >= n * 0.97) { if (from < 0) { from = y; best = 0; } if (sum > best) { best = sum; at = y; } }
    else if (from >= 0) { if (y - from <= Math.max(3, 8 * k)) lines.push({ y: at, end: y }); from = -1; }
  }
  // how far each goes to the left and right
  const c = Math.min(W - 1, Math.max(0, Math.round(x)));
  for (const l of lines) {
    const r = read(0, l.y, W, 1), gap = Math.max(2, Math.round(3 * k));
    const run = (step) => { let e = c, miss = 0; for (let i = c; i >= 0 && i < W && miss <= gap; i += step) if (off(r, i * 4) > 36) { e = i; miss = 0; } else miss++; return e; };
    l.x0 = run(-1); l.x1 = run(1);
  }
  // a family: three or more of the same extent, evenly apart
  const near = 12 * k, families = [];
  for (const l of lines) {
    if (l.x1 - l.x0 < 150 * k) continue;
    const f = families.find((g) => Math.abs(g[0].x0 - l.x0) <= near && Math.abs(g[0].x1 - l.x1) <= near);
    if (f) f.push(l); else families.push([l]);
  }
  const f = families.sort((a, b) => b.length - a.length)[0];
  if (!f || f.length < 3) return null;
  const gaps = f.slice(1).map((l, i) => l.y - f[i].y).sort((a, b) => a - b), pitch = gaps[gaps.length >> 1];
  if (pitch < 30 * k || pitch > 160 * k || gaps.filter((g) => Math.abs(g - pitch) <= Math.max(1.5, 0.12 * pitch)).length < gaps.length * 0.6) return null;
  // the mean over even gaps: a picture's whole pixels would add up to half a row down a long page
  const even = gaps.filter((g) => Math.abs(g - pitch) <= Math.max(1.5, 0.12 * pitch));
  return { ys: f.map((l) => l.y), x0: f[0].x0, x1: f[0].x1, pitch: even.reduce((a, b) => a + b, 0) / even.length };
}

// onLine the line to write on for a tap at y: the bottom of the row that was tapped; null outside the lines
export function onLine({ ys, pitch }, y) {
  const at = ys.find((v) => v >= y - 0.15 * pitch);
  return at !== undefined && at - y <= 1.2 * pitch ? at : null;
}
