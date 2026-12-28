import { NO_FILTER, filterChoices, isFiltering } from "./fileOps";

const LABEL = { unread: "Unread", reading: "Reading", finished: "Finished" };

// FilterBar chips that narrow the list to the documents (subfolders included)
// with a reading state and tags; tapping a chip again takes it off. One row
// that scrolls sideways on a phone. Nothing to choose from: nothing shown.
export default function FilterBar({ items, filter, onChange }) {
  const { total, statuses, tags } = filterChoices(items, filter);
  if (!statuses.length && !tags.length) return null;
  const Chip = (key, on, text, count, next) => (
    <button key={key} type="button" aria-pressed={on} onClick={() => onChange(next)}>{text} <small>{count}</small></button>
  );
  return (
    <div className="file-filter" role="group" aria-label="Filter" data-testid="filter-bar">
      {Chip("all", !isFiltering(filter), "All", total, NO_FILTER)}
      {statuses.map(({ status, count }) =>
        Chip(status, filter.status === status, LABEL[status], count, { ...filter, status: filter.status === status ? "" : status }))}
      {tags.map(({ key, tag, count }) => {
        const on = filter.tags.includes(key);
        return Chip(`#${key}`, on, `#${tag}`, count, { ...filter, tags: on ? filter.tags.filter((t) => t !== key) : [...filter.tags, key] });
      })}
    </div>
  );
}
