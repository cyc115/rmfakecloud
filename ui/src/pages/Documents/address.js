// The address says what is on screen, so Back, Forward, a reload and a copied link all show the same view:
//   /documents            My Files          /documents/trash    the Trash
//   /documents/<folder>   a folder          ?status=unread&tag=a&tag=b   its filter
//   /documents/<file>     a document        ?page=N             its page (pageParam.js); &edit=1 the pen (inkEdit.js)
// A history entry of a document also remembers, in its state, the folder view it was opened from and how many
// entries ago that was: {from: {id, search}, depth}. ‹ goes back there instead of stacking the folder on top.
import { NO_FILTER } from "./fileOps.js";

const STATES = ["unread", "reading", "finished"];

// itemPath the address of a folder or document
export const itemPath = (id) => (!id || id === "root" ? "/documents" : `/documents/${id}`);

// filterFrom the filter in a search string; NO_FILTER when there is none
export function filterFrom(search) {
  const q = new URLSearchParams(search || "");
  const status = STATES.includes(q.get("status")) ? q.get("status") : "";
  const tags = [...new Set(q.getAll("tag").filter(Boolean))];
  return status || tags.length ? { status, tags } : NO_FILTER;
}

// filterSearch the search string of a filter, "" for none
export function filterSearch({ status, tags }) {
  const q = new URLSearchParams();
  if (status) q.set("status", status);
  for (const t of tags || []) q.append("tag", t);
  const s = q.toString();
  return s && `?${s}`;
}

// openedFrom the state of a document's first entry, opened from the folder view {id, search}
export const openedFrom = (id, search) => ({ from: { id, search: search || "" }, depth: 1 });

// deeper the state of an entry pushed on top of one with this state, inside the same document
export const deeper = (state) => (state?.from ? { from: state.from, depth: state.depth + 1 } : { depth: (state?.depth || 0) + 1 });
