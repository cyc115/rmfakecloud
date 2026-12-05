// Last page shown per document. The server keeps it per user (and weighs it
// against the tablet's own last opened page); this browser keeps a copy in
// localStorage so a resume still works when the server cannot be asked.

const key = (id) => `viewer-page:${id}`;

// readLocalPage the page this browser last showed for the doc, or null
export function readLocalPage(id, storage = globalThis.localStorage) {
  try {
    const n = Number(storage?.getItem(key(id)));
    return Number.isInteger(n) && n >= 1 ? n : null;
  } catch {
    return null;
  }
}

export function writeLocalPage(id, page, storage = globalThis.localStorage) {
  try {
    storage?.setItem(key(id), String(page));
  } catch {
    // storage full or blocked: the server copy still works
  }
}

// resumePage the page to open: the server's answer when it knows one, else
// this browser's copy, else null (page 1)
export function resumePage(server, local) {
  if (server && Number.isInteger(server.page) && server.page >= 1 && server.source !== "none") {
    return server.page;
  }
  return local ?? null;
}
