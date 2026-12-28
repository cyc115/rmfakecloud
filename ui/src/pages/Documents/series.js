// Series: documents whose names differ only in a date or a number, such as
// "Week of 2026-12-21" and "Week of 2026-12-14", become one row of the list.
const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const VARYING = new RegExp(`\\b${MONTH}\\.?\\s+(?=\\d)|\\d+(?:\\s?${MONTH}\\b\\.?)?`, "gi");

// MIN_SERIES documents before they fold
export const MIN_SERIES = 2;

// seriesOf the series a name belongs to: {key, label}, or null when the name has nothing that varies.
// label: the name up to where it varies, or all of its words when it starts there
export function seriesOf(fullName) {
  const name = fullName.replace(/\.(pdf|epub)$/i, "");
  const at = name.search(VARYING);
  if (at < 0) return null;
  const key = name.replace(VARYING, "0").replace(/0(?:[\s,._/:-]*0)+/g, "0").replace(/\s+/g, " ").trim().toLowerCase();
  const trim = (s) => s.replace(/^[\s,.:;_/#(\-–—]+|[\s,.:;_/#(\-–—]+$/g, "");
  const named = (s) => (s.match(/\p{L}/gu) || []).length > 1; // not just the "v" of 2408.13296v2
  const label = [trim(name.slice(0, at)), trim(name.replace(VARYING, " ").replace(/[\s,._/:-]{2,}/g, " "))].find(named);
  return label ? { key, label } : null;
}

// foldSeries the rows of a list: documents of one series become a node
// {id, series: true, data: {name, size, lastModified}, children}; the rest stays as it is.
// A filtered list has files of subfolders too, and folds a series across them.
// folderId: the folder shown, part of the row's id
export function foldSeries(nodes, folderId) {
  const groups = new Map();
  const keyOf = new Map();
  for (const n of nodes) {
    const s = n.isLeaf && seriesOf(n.data.name);
    if (!s) continue;
    const id = `series:${folderId}:${s.key}`;
    keyOf.set(n.id, id);
    if (!groups.has(id)) groups.set(id, { label: s.label, children: [] });
    groups.get(id).children.push(n);
  }
  const out = [], done = new Set();
  for (const n of nodes) {
    const id = keyOf.get(n.id), g = groups.get(id);
    if (!g || g.children.length < MIN_SERIES) { out.push(n); continue; }
    if (done.has(id)) continue;
    done.add(id);
    const newest = g.children.reduce((a, b) => (new Date(a.data.lastModified) >= new Date(b.data.lastModified) ? a : b));
    out.push({ id, series: true, isLeaf: false, children: g.children, data: {
      id, name: g.label, lastModified: newest.data.lastModified, size: g.children.reduce((sum, c) => sum + (c.data.size || 0), 0) } });
  }
  return out;
}
