import { useState } from "react";
import { Button, Dropdown, Modal } from "react-bootstrap";
import { BsStar, BsStarFill } from "react-icons/bs";
import useIsMobile from "../../hooks/useIsMobile";
import { STATE_LABEL, docItems, filterChoices, isFiltering, itemsText, matchesFilter } from "./fileOps";
import { Sheet } from "./FileSheets";

// fixed: the pane scrolls and would cut the menu off
// (.filter-menu is fixed in the style sheet too, or the first placement is off)
const FLOAT = { strategy: "fixed" };

// SavedMenu the filters saved in any folder; picking one opens its folder with the filter on, picking
// it again takes it off. One whose folder is gone stays, to be removed.
function SavedMenu({ saved, savedAs, index, onOpen, onGone, onSave, onRemove }) {
  return (
    <Dropdown>
      <Dropdown.Toggle as="button" type="button" className={savedAs ? "on" : ""} aria-label="Saved filters"><BsStarFill aria-hidden="true" /></Dropdown.Toggle>
      <Dropdown.Menu className="filter-menu" popperConfig={FLOAT}>
        {saved.map((f) => {
          const at = index.get(f.folderId || "root");
          const gone = !at || at.inTrash;
          return (
            <Dropdown.Item key={f.id} as="button" type="button" active={f === savedAs} onClick={() => (gone ? onGone(f) : onOpen(f, f === savedAs))}>
              <span>{f.name}</span><small>{gone ? "folder gone" : docItems(at.item).filter((d) => matchesFilter(d, f)).length}</small>
            </Dropdown.Item>
          );
        })}
        {savedAs && (
          <>
            <Dropdown.Divider />
            <Dropdown.Item as="button" type="button" onClick={onSave}>Rename filter</Dropdown.Item>
            <Dropdown.Item as="button" type="button" onClick={onRemove}>Remove filter</Dropdown.Item>
          </>
        )}
      </Dropdown.Menu>
    </Dropdown>
  );
}

function TagList({ tags, filter, onToggle }) {
  return (
    <div className={tags.length > 6 ? "filter-tags two" : "filter-tags"} role="group" aria-label="Tags">
      {tags.map(({ key, tag, count }) => {
        const on = filter.tags.includes(key);
        return (
          <label key={key} className={on ? "on" : count ? "" : "none"}>
            <input type="checkbox" className="filelist-checkbox" checked={on} disabled={!on && !count} onChange={() => onToggle(key)} />
            <span>#{tag}</span><small>{count}</small>
          </label>
        );
      })}
    </div>
  );
}

// FilterBar one row that narrows the list to the documents (subfolders included) with a reading
// state and tags: a switch for the state, a menu for the tags (a sheet on a phone), the saved
// filters. What is picked follows, with Save. Nothing to choose from: nothing shown.
export default function FilterBar({ items, filter, onChange, saved, savedAs, index, onOpen, onGone, onSave, onRemove }) {
  const [sheet, setSheet] = useState(false);
  const isMobile = useIsMobile();
  const { total, statuses, tags } = filterChoices(items, filter);
  if (!statuses.length && !tags.length && !saved.length) return null;
  const toggleTag = (key) => onChange({ ...filter, tags: filter.tags.includes(key) ? filter.tags.filter((t) => t !== key) : [...filter.tags, key] });
  const list = <TagList tags={tags} filter={filter} onToggle={toggleTag} />;
  const state = (status, label, count) => (
    <button key={status} type="button" aria-pressed={filter.status === status} onClick={() => onChange({ ...filter, status })}>
      {label} <small>{count}</small>
    </button>
  );
  return (
    <div className="file-filter" role="group" aria-label="Filter" data-testid="filter-bar">
      {statuses.length > 0 && (
        <div className="filter-states" role="group" aria-label="Reading state">
          {state("", "All", total)}
          {statuses.map(({ status, count }) => state(status, STATE_LABEL[status], count))}
        </div>
      )}
      {tags.length > 0 && (isMobile
        ? <button type="button" className="dropdown-toggle" aria-haspopup="dialog" onClick={() => setSheet(true)}>Tags</button>
        : (
          <Dropdown autoClose="outside">
            <Dropdown.Toggle as="button" type="button">Tags</Dropdown.Toggle>
            <Dropdown.Menu className="filter-menu" popperConfig={FLOAT}>{list}</Dropdown.Menu>
          </Dropdown>
        ))}
      {saved.length > 0 && <SavedMenu {...{ saved, savedAs, index, onOpen, onGone, onSave, onRemove }} />}
      {tags.filter((t) => filter.tags.includes(t.key)).map(({ key, tag }) => (
        <button key={key} type="button" className="on picked" aria-label={`Remove #${tag} from the filter`} onClick={() => toggleTag(key)}>#{tag} <span aria-hidden="true">✕</span></button>
      ))}
      {isFiltering(filter) && !savedAs && <button type="button" className="save" aria-label="Save filter" onClick={onSave}><BsStar aria-hidden="true" /> Save</button>}
      {sheet && (
        <Sheet title="Tags" onClose={() => setSheet(false)}>
          <Modal.Body>{list}</Modal.Body>
          <Modal.Footer><Button onClick={() => setSheet(false)}>Show {itemsText(items.filter((d) => matchesFilter(d, filter)).length)}</Button></Modal.Footer>
        </Sheet>
      )}
    </div>
  );
}
