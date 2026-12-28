import { test } from "node:test";
import assert from "node:assert/strict";
import { FIRST_BYTES, openPdf, totalLength } from "./pdfRange.js";

const file = (n, fill) => new Uint8Array(n).fill(fill);
// a server of one file; drop: how many requests fail first; seen: the ranges and ids asked for
function server(state) {
  state.seen = [];
  return async (url, { headers }) => {
    state.seen.push([headers.Range, headers["X-Pdf-View"]]);
    if (state.drop) { state.drop--; throw new TypeError("Failed to fetch"); }
    const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range), end = Math.min(+b + 1, state.data.length);
    return new Response(state.data.slice(+a, end), { status: 206, headers: { "Content-Range": `bytes ${a}-${end - 1}/${state.data.length}`, ETag: state.etag } });
  };
}
class PDFDataRangeTransport {
  constructor(length, initial) { Object.assign(this, { length, initial, got: [] }); }
  onDataRange(begin, chunk) { this.got.push([begin, chunk.length]); }
}
const fakePdfjs = () => {
  const p = { PDFDataRangeTransport, destroyed: 0 };
  p.getDocument = (o) => { p.opts = o; return { promise: Promise.resolve("doc"), destroy: async () => { p.destroyed++; } }; };
  return p;
};
const soon = () => new Promise((r) => setTimeout(r, 30));

test("the length comes from Content-Range", () => {
  assert.equal(totalLength("bytes 0-65535/9760000"), 9760000);
  assert.equal(totalLength("bytes 0-65535/*"), null);
  assert.equal(totalLength(null), null);
});

test("never asks for the whole file; every piece under one id; a dropped piece is asked for again", async () => {
  const s = { data: file(1e6, 1), etag: '"a"', drop: 1 }, pdfjs = fakePdfjs();
  const t = openPdf(pdfjs, "/doc", { worker: "w" }, { fetch: server(s), retryMs: 1 });
  assert.equal(await t.promise, "doc");
  assert.equal(pdfjs.opts.worker, "w");
  assert.equal(pdfjs.opts.range.length, 1e6);
  assert.equal(pdfjs.opts.range.initial.length, FIRST_BYTES);
  pdfjs.opts.range.requestDataRange(131072, 196608);
  await soon();
  assert.deepEqual(pdfjs.opts.range.got, [[131072, 65536]]);
  assert.deepEqual(s.seen.map((x) => x[0]), ["bytes=0-65535", "bytes=0-65535", "bytes=131072-196607"]);
  assert.equal(new Set(s.seen.map((x) => x[1])).size, 1);
});

test("a small file is opened from its first piece", async () => {
  const s = { data: file(1000, 1), etag: '"a"' }, pdfjs = fakePdfjs();
  await openPdf(pdfjs, "/doc", {}, { fetch: server(s) }).promise;
  assert.equal(pdfjs.opts.data.length, 1000);
  assert.equal(pdfjs.opts.range, undefined);
});

test("pieces of another file are not used, and the document closes", async () => {
  const s = { data: file(1e6, 1), etag: '"a"' }, pdfjs = fakePdfjs();
  await openPdf(pdfjs, "/doc", {}, { fetch: server(s), retryMs: 1 }).promise;
  s.etag = '"b"';
  pdfjs.opts.range.requestDataRange(131072, 196608);
  await soon();
  assert.deepEqual(pdfjs.opts.range.got, []);
  assert.equal(pdfjs.destroyed, 1);
});
