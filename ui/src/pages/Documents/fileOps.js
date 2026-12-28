// What the file list needs to know to act on several items: where each item
// is, which folders can take them, how to undo a move, and what a tag starts.
// Everything works on the entries of GET documents ([My Files, Trash]), not on
// tree nodes: the tree only hands out nodes of folders that are open.
import { normalizePageTag, pageTagsOf } from "../Automation/rules.js";
import { parentIdOf } from "./move.js";

// indexTree id -> {item, parentId, inTrash} of every item; parentId is the UI's
// ("root", "trash" or a folder id)
export function indexTree(entries) {
  const index = new Map();
  const walk = (item, parentId, inTrash) => {
    index.set(item.id, { item, parentId, inTrash });
    for (const c of item.children || []) walk(c, item.id, inTrash);
  };
  for (const top of entries || []) walk(top, null, top.id === "trash");
  return index;
}

// folderRows My Files and every folder in it, depth first: {id, name, depth, path}.
// The moved ids and what is inside them are left out: a folder cannot go inside itself.
export function folderRows(entries, movedIds = []) {
  const rows = [];
  const walk = (item, depth, path) => {
    if (!item.isFolder || movedIds.includes(item.id)) return;
    rows.push({ id: item.id, name: item.name, depth, path });
    for (const c of item.children || []) walk(c, depth + 1, depth ? `${path} / ${c.name}` : c.name);
  };
  const root = (entries || []).find((e) => e.id === "root");
  if (root) walk(root, 0, root.name);
  return rows;
}

// undoMoves the moves that put the ids back where they are now, one per folder:
// [{ids, parentId}], parentId the server's
export function undoMoves(index, ids) {
  const byParent = new Map();
  for (const id of ids) {
    const at = index.get(id);
    if (!at || !at.parentId) continue;
    const p = parentIdOf(at.parentId);
    byParent.set(p, [...(byParent.get(p) || []), id]);
  }
  return [...byParent].map(([parentId, group]) => ({ ids: group, parentId }));
}

// restoreMoves where trashed items go back to: the moves for those whose
// folder is known, and the ids that need one picked
export function restoreMoves(index, ids) {
  const byParent = new Map(), unknown = [];
  for (const id of ids) {
    const from = index.get(id)?.item.trashedFrom;
    if (typeof from !== "string") unknown.push(id);
    else byParent.set(from, [...(byParent.get(from) || []), id]);
  }
  return { moves: [...byParent].map(([parentId, group]) => ({ ids: group, parentId })), unknown };
}

// tagCounts the tags of several documents ({id: [tags]}): [{tag, count}], most used first
export function tagCounts(docs) {
  const by = new Map();
  for (const tags of Object.values(docs || {})) {
    for (const t of tags) {
      const k = normalizePageTag(t);
      const hit = by.get(k);
      if (hit) hit.count++;
      else by.set(k, { tag: t, count: 1 });
    }
  }
  return [...by.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

// readingState where a document stands: "unread", "reading" or "finished"
// (left on its last page); null for notebooks and folders
export function readingState(item) {
  const r = item.reading;
  if (!r) return null;
  if (!r.page) return "unread";
  return r.page >= r.pages ? "finished" : "reading";
}

// readingPercent 1..99 while reading
export function readingPercent({ page, pages }) {
  return Math.min(99, Math.max(1, Math.round((page / pages) * 100)));
}

// A filter of the file list: {status: "" or a readingState, tags: [normalised]}.
// A document has to match the status and every tag.
export const NO_FILTER = { status: "", tags: [] };
export const isFiltering = (f) => !!f.status || f.tags.length > 0;
export function matchesFilter(item, { status, tags }) {
  if (status && readingState(item) !== status) return false;
  if (!tags.length) return true;
  const has = (item.tags || []).map(normalizePageTag);
  return tags.every((t) => has.includes(t));
}

// docsUnder every document of a folder node, those of its subfolders too
export function docsUnder(node) {
  return (node?.children || []).flatMap((c) => (c.isLeaf ? [c] : docsUnder(c)));
}

// docItems the same for an entry of GET documents
export function docItems(item) {
  return (item?.children || []).flatMap((c) => (c.isFolder ? docItems(c) : [c]));
}

export const STATE_LABEL = { unread: "Unread", reading: "Reading", finished: "Finished" };
export const sameFilter = (a, b) => a.status === b.status && [...a.tags].sort().join("\n") === [...b.tags].sort().join("\n");
// filterText "Unread #security"
export const filterText = ({ status, tags }) => [STATE_LABEL[status], ...tags.map((t) => `#${t}`)].filter(Boolean).join(" ");

const STATES = ["unread", "reading", "finished"];
// filterChoices what the documents can be filtered by: {total, statuses: [{status, count}],
// tags: [{key, tag, count}]}. A count is what the list shows once it is tapped, on top of the
// filter that is on; choices that would show nothing are left out, except those that are on.
export function filterChoices(items, filter) {
  const taggedOnly = items.filter((d) => matchesFilter(d, { ...filter, status: "" }));
  const statuses = STATES.map((status) => ({ status, count: taggedOnly.filter((d) => readingState(d) === status).length }))
    .filter((s) => s.count > 0 || s.status === filter.status);
  const shown = items.filter((d) => matchesFilter(d, filter));
  // the order is by use in the whole folder, so chips do not jump about while tapping
  const tags = tagCounts(Object.fromEntries(items.map((d) => [d.id, d.tags || []]))).map(({ tag }) => {
    const key = normalizePageTag(tag);
    return { key, tag, count: shown.filter((d) => (d.tags || []).some((t) => normalizePageTag(t) === key)).length };
  }).filter((t) => t.count > 0 || filter.tags.includes(t.key));
  return { total: items.length, statuses, tags };
}

// rulesForTag the automation rules that adding the tag can start: on, live,
// and looking for this tag. config: GET automation
export function rulesForTag(config, tag) {
  const want = normalizePageTag(tag);
  const { settings, rules } = config || {};
  if (!want || !settings || !settings.enabled || settings.mode !== "live") return [];
  return (rules || []).filter((r) => r.enabled && (
    [r.when?.trigger, ...(r.when?.orTriggers || []), ...(r.conditions || [])]
      .some((t) => t && t.type === "tag_is" && normalizePageTag(t.tag) === want)
    || pageTagsOf(r).includes(want)));
}

// itemsText "1 item", "3 items"
export function itemsText(n) {
  return `${n} item${n === 1 ? "" : "s"}`;
}
