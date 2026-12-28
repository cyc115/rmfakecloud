import { BsStar, BsStarFill } from "react-icons/bs";
import { NO_FILTER, STATE_LABEL, docItems, filterChoices, isFiltering, itemsText, matchesFilter, sameFilter } from "./fileOps";

const Chip = ({ on, count, onClick, className, children }) => (
  <button type="button" aria-pressed={on} className={className} onClick={onClick}>{children} <small>{count}</small></button>
);

// SavedFilters the filters saved in any folder; a tap opens the folder with the filter on.
// One whose folder is gone stays, to be removed.
export function SavedFilters({ saved, index, folderId, filter, onOpen, onGone }) {
  if (!saved.length) return null;
  return (
    <div className="file-filter saved" role="group" aria-label="Saved filters" data-testid="saved-filters">
      {saved.map((f) => {
        const at = index.get(f.folderId || "root");
        const gone = !at || at.inTrash;
        const on = !gone && (f.folderId || "root") === folderId && sameFilter(f, filter);
        return (
          <Chip key={f.id} on={on} className={gone ? "gone" : ""} count={gone ? "folder gone" : docItems(at.item).filter((d) => matchesFilter(d, f)).length}
            onClick={() => (gone ? onGone(f) : onOpen(f, on))}><BsStarFill aria-hidden="true" /> {f.name}</Chip>
        );
      })}
    </div>
  );
}

// FilterBar chips that narrow the list to the documents (subfolders included)
// with a reading state and tags; tapping a chip again takes it off. One row
// that scrolls sideways on a phone. Nothing to choose from: nothing shown.
// While a filter is on, a line under the chips saves it, or edits the saved one.
export default function FilterBar({ items, filter, onChange, savedAs, onSave, onRemove }) {
  const { total, statuses, tags } = filterChoices(items, filter);
  if (!statuses.length && !tags.length) return null;
  const filtering = isFiltering(filter);
  return (
    <>
      <div className="file-filter" role="group" aria-label="Filter" data-testid="filter-bar">
        <Chip on={!filtering} count={total} onClick={() => onChange(NO_FILTER)}>All</Chip>
        {statuses.map(({ status, count }) => {
          const on = filter.status === status;
          return <Chip key={status} on={on} count={count} onClick={() => onChange({ ...filter, status: on ? "" : status })}>{STATE_LABEL[status]}</Chip>;
        })}
        {tags.map(({ key, tag, count }) => {
          const on = filter.tags.includes(key);
          return (
            <Chip key={`#${key}`} on={on} count={count}
              onClick={() => onChange({ ...filter, tags: on ? filter.tags.filter((t) => t !== key) : [...filter.tags, key] })}>#{tag}</Chip>
          );
        })}
      </div>
      {filtering && (
        <div className="file-filter-line">
          <span>{itemsText(items.filter((d) => matchesFilter(d, filter)).length)}</span>
          {savedAs
            ? <><button type="button" onClick={onSave}>Rename filter</button><button type="button" onClick={onRemove}>Remove filter</button></>
            : <button type="button" onClick={onSave}><BsStar aria-hidden="true" /> Save filter</button>}
        </div>
      )}
    </>
  );
}
