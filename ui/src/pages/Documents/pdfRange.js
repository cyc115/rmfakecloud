// Opens a PDF of the server piece by piece: the first request asks for the first piece only, whose answer
// says how long the file is. Given just an address, pdf.js asks for the whole file, reads the headers and
// hangs up; what the server had sent by then (megabytes of a long notebook) still had to come through the
// connection first, and over a slow link home the page's ink, the thumbnails and even the answer to "remove
// this page" waited behind it: everything stayed blank for up to a minute (2026-12-28).

export const FIRST_BYTES = 65536;
const TRIES = 3, PIECE_TRIES = 8;  // the document's opening; a piece of it later (a wifi gap must not cost every page its picture)

// Every request of one opening carries the same id: the server answers all of them from the file the first
// one saw, also after a page changed (internal/ui/pdfview.go).
const newId = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

// the whole length in "bytes 0-65535/1234567"; null when it does not say
export function totalLength(contentRange) {
  const m = /^bytes \d+-\d+\/(\d+)$/.exec(contentRange || "");
  return m ? +m[1] : null;
}

// {promise (of {data} or {range}: what pdf.js or react-pdf opens it from), destroy()}. onFail(e): a piece
// could not be had, or the file changed: the pages asked for would wait forever
export function pdfPieces(pdfjs, url, onFail, { fetch: get = (...a) => fetch(...a), retryMs = 1000 } = {}) {
  const view = newId(), ac = new AbortController();
  // bytes begin..end-1; tried again when the connection drops, since pdf.js would wait for them forever
  async function piece(begin, end, tries) {
    for (let i = 1; ; i++) {
      try {
        const r = await get(url, { headers: { Range: `bytes=${begin}-${end - 1}`, "X-Pdf-View": view }, signal: ac.signal });
        if (r.status !== 206 && r.status !== 200) throw new Error("HTTP " + r.status);
        return { r, data: new Uint8Array(await r.arrayBuffer()) };
      } catch (e) {
        if (ac.signal.aborted || i >= tries) throw e;
        await new Promise((done) => setTimeout(done, Math.min(i, 5) * retryMs));
      }
    }
  }
  async function open() {
    const { r, data } = await piece(0, FIRST_BYTES, TRIES);
    if (ac.signal.aborted) throw new Error("closed");
    const length = r.status === 206 ? totalLength(r.headers.get("Content-Range")) : null;
    if (r.status === 206 && !length) throw new Error("no length");
    if (r.status === 200 || length <= data.length) return { data };  // that was all of it
    const etag = r.headers.get("ETag");
    const range = new pdfjs.PDFDataRangeTransport(length, data);
    range.requestDataRange = (begin, end) => {
      piece(begin, end, PIECE_TRIES).then((p) => {
        // another file under the same address: its bytes at these offsets are garbage
        if (p.r.status !== 206 || p.r.headers.get("ETag") !== etag) throw new Error("the document changed");
        range.onDataRange(begin, p.data);
      }).catch((e) => { if (!ac.signal.aborted) onFail(e); });
    };
    return { range };
  }
  return { promise: open(), destroy: () => ac.abort() };
}

// {promise (of the pdf.js document), destroy()}. params: more for getDocument (its worker)
export function openPdf(pdfjs, url, params = {}, net) {
  let task = null, closed = false;
  const pieces = pdfPieces(pdfjs, url, () => destroy(), net);
  function destroy() {
    closed = true;
    pieces.destroy();
    return task ? task.destroy() : Promise.resolve();
  }
  const promise = pieces.promise.then((from) => {
    if (closed) throw new Error("closed");
    task = pdfjs.getDocument({ ...params, ...from, ...(from.range && { disableStream: true, disableAutoFetch: true }) });
    return task.promise;
  });
  return { promise, destroy };
}
