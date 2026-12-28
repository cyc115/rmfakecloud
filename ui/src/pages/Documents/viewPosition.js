// Last page shown per document. The server keeps it per user (and weighs it
// against the tablet's own last opened page); this browser keeps a copy in
// localStorage, so a document opens there at once, also without the server.

const key = (id) => `viewer-page:${id}`;

// readLocalPage {page, at} this browser last showed for the doc, or null; at
// (ms) is 0 when not known (a copy from before 2026-12-28 is a bare number)
export function readLocalPage(id, storage = globalThis.localStorage) {
  try {
    const v = JSON.parse(storage?.getItem(key(id)) ?? "null");
    const { page, at } = typeof v === "number" ? { page: v, at: 0 } : v || {};
    return Number.isInteger(page) && page >= 1 ? { page, at: Number(at) || 0 } : null;
  } catch {
    return null;
  }
}

export function writeLocalPage(id, page, storage = globalThis.localStorage, now = Date.now()) {
  try {
    storage?.setItem(key(id), JSON.stringify({ page, at: now }));
  } catch {
    // storage full or blocked: the server copy still works
  }
}

// resumePage the page to be on once the server answered: its page when it was
// looked at after this browser's copy (on the tablet, in another browser), else
// this browser's, else null (page 1)
export function resumePage(server, local) {
  const known = server && Number.isInteger(server.page) && server.page >= 1 && server.source !== "none";
  if (known && !(local && Date.parse(server.at) <= local.at)) return server.page;
  return local ? local.page : null;
}
