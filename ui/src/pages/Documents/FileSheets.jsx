import { useEffect, useMemo, useState } from "react";
import { Button, Form, Modal } from "react-bootstrap";
import { BsFolder } from "react-icons/bs";
import apiservice from "../../services/api.service";
import { sentenceText, tagSuggestions } from "../Automation/rules";
import { folderRows, itemsText, rulesForTag, tagCounts } from "./fileOps";
import { parentIdOf } from "./move";

// The dialogs of the file list's action bar. On phones they are sheets at the
// bottom of the screen (App.scss .file-sheet), elsewhere ordinary dialogs.
export function Sheet({ title, onClose, children }) {
  return (
    <Modal show onHide={onClose} dialogClassName="file-sheet" centered scrollable aria-labelledby="file-sheet-title">
      <Modal.Header closeButton closeVariant="white"><Modal.Title id="file-sheet-title" as="h3">{title}</Modal.Title></Modal.Header>
      {children}
    </Modal>
  );
}

// useAction run once at a time; an error stays in the sheet, so nothing typed or picked is lost
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (fn) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}
const Problem = ({ text }) => (text ? <p role="alert" className="file-sheet-error">{text}</p> : null);

// MoveSheet pick the folder the items go to, or make one. hereId: the folder they are in
export function MoveSheet({ ids, entries, hereId, verb = "Move", onMove, onClose, onFolderCreated }) {
  const [term, setTerm] = useState("");
  const [picked, setPicked] = useState(null);
  const [newName, setNewName] = useState(null); // null: not making a folder
  const { busy, error, run } = useAction();
  const t = term.trim().toLowerCase();
  const rows = useMemo(() => folderRows(entries, ids), [entries, ids]);
  const shown = rows.filter((f) => !t || f.path.toLowerCase().includes(t));
  const target = rows.find((f) => f.id === picked);
  const parent = target || rows.find((f) => f.id === hereId) || rows[0];

  const createFolder = (e) => {
    e.preventDefault();
    const name = (newName || "").trim();
    if (!name) return;
    run(async () => {
      const doc = await apiservice.createFolder({ name, parentId: parentIdOf(parent.id) });
      await onFolderCreated();
      setNewName(null);
      setTerm("");
      setPicked(doc.ID);
    });
  };

  return (
    <Sheet title={`${verb} ${itemsText(ids.length)} to`} onClose={onClose}>
      <Modal.Body>
        <Form.Control type="search" placeholder="Search folders" aria-label="Search folders" value={term} onChange={(e) => setTerm(e.target.value)} />
        <ul className="file-sheet-folders" role="listbox" aria-label="Folders">
          {shown.map((f) => (
            <li key={f.id} role="presentation">
              <button type="button" role="option" aria-selected={picked === f.id} disabled={f.id === hereId}
                style={{ paddingLeft: `${12 + (t ? 0 : f.depth * 22)}px` }} onClick={() => setPicked(f.id)}>
                <BsFolder aria-hidden="true" /><span>{t ? f.path : f.name}</span>{f.id === hereId && <small>you are here</small>}
              </button>
            </li>
          ))}
          {shown.length === 0 && <li className="file-sheet-none">No folder matches</li>}
        </ul>
        <Problem text={error} />
      </Modal.Body>
      <Modal.Footer>
        {newName === null
          ? <Button variant="outline-secondary" onClick={() => setNewName("")}>New folder</Button>
          : (
            <form className="file-sheet-new" onSubmit={createFolder}>
              <Form.Control autoFocus placeholder={`New folder in ${parent?.name}`} aria-label="New folder name" value={newName}
                onChange={(e) => setNewName(e.target.value)} />
              <Button type="submit" variant="outline-secondary" disabled={busy || !newName.trim()}>Create</Button>
            </form>
          )}
        <Button disabled={!target || busy} onClick={() => run(() => onMove(target))}>{target ? `${verb} to ${target.name}` : "Pick a folder"}</Button>
      </Modal.Footer>
    </Sheet>
  );
}

// TagSheet the document tags of the selected documents (folders have none)
export function TagSheet({ ids, entries, onClose }) {
  const [docs, setDocs] = useState(null);
  const [draft, setDraft] = useState("");
  const [known, setKnown] = useState([]);
  const [config, setConfig] = useState(null);
  const { busy, error, run } = useAction();

  const edit = (change) => run(async () => {
    const res = await apiservice.tagDocuments(ids, change);
    setDocs(res.docs);
    const failed = Object.values(res.failed || {});
    if (failed.length) throw new Error(`${itemsText(failed.length)} not changed: ${failed[0]}`);
    setDraft("");
  });
  useEffect(() => {
    edit({});
    // suggestions and rule warnings are extras: tagging works without them
    apiservice.getPageTags().then((r) => setKnown(tagSuggestions(r?.tags)), () => {});
    apiservice.getAutomation().then(setConfig, () => {});
  }, []); // the sheet opens anew for every selection

  const tag = draft.trim();
  const counts = tagCounts(docs);
  const has = new Set(counts.filter((c) => c.count === ids.length).map((c) => c.tag.toLowerCase()));
  const suggest = known.filter((k) => !has.has(k) && k.includes(tag.toLowerCase()) && k !== tag.toLowerCase()).slice(0, 8);
  const folders = useMemo(() => folderRows(entries).map((f) => (f.id === "root" ? { ...f, id: "" } : f)), [entries]);
  const rules = rulesForTag(config, tag);

  return (
    <Sheet title={`Tags on ${itemsText(ids.length)}`} onClose={onClose}>
      <Modal.Body>
        <div className="file-sheet-label">On these files</div>
        <div className="file-sheet-chips" data-testid="tags-now">
          {docs && counts.map(({ tag: t, count }) => (
            <span key={t} className={count < ids.length ? "part" : ""}>
              {t}{count < ids.length && ` · ${count} of ${ids.length}`}
              <button type="button" aria-label={`Remove tag ${t}`} disabled={busy} onClick={() => edit({ remove: [t] })}>✕</button>
            </span>
          ))}
          {docs && counts.length === 0 && <em>No tags yet</em>}
          {!docs && !error && <em>Loading…</em>}
        </div>
        <form id="file-tag-form" onSubmit={(e) => { e.preventDefault(); if (tag) edit({ add: [tag] }); }}>
          <label className="file-sheet-label" htmlFor="file-tag-input">Add</label>
          <Form.Control id="file-tag-input" placeholder="Tag name" enterKeyHint="done" autoCapitalize="none" autoCorrect="off" autoComplete="off"
            value={draft} onChange={(e) => setDraft(e.target.value)} />
        </form>
        <div className="file-sheet-chips">
          {suggest.map((k) => <button key={k} type="button" className="add" onClick={() => setDraft(k)}>+ {k}</button>)}
        </div>
        {rules.length > 0 && (
          <div className="file-sheet-warn" role="status">
            <strong>#{tag} starts {rules.length === 1 ? "a rule" : `${rules.length} rules`}</strong>
            {rules.map((r) => <div key={r.id}>{sentenceText(r, { folders })}</div>)}
          </div>
        )}
        <Problem text={error} />
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" onClick={onClose}>Done</Button>
        <Button type="submit" form="file-tag-form" disabled={!tag || busy}>{tag ? `Add #${tag}` : "Add tag"}</Button>
      </Modal.Footer>
    </Sheet>
  );
}

export function RenameSheet({ name, onRename, onClose }) {
  const [value, setValue] = useState(name);
  const { busy, error, run } = useAction();
  const next = value.trim();
  return (
    <Sheet title="Rename" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (next && next !== name) run(() => onRename(next)); }}>
        <Modal.Body>
          <Form.Control autoFocus aria-label="New name" value={value} onChange={(e) => setValue(e.target.value)} />
          <Problem text={error} />
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline-secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !next || next === name}>Save</Button>
        </Modal.Footer>
      </form>
    </Sheet>
  );
}

// FilterSheet names a filter: a new one, or one that is saved
export function FilterSheet({ title, name, detail, onSave, onClose }) {
  const [value, setValue] = useState(name);
  const { busy, error, run } = useAction();
  const next = value.trim();
  return (
    <Sheet title={title} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (next) run(() => onSave(next)); }}>
        <Modal.Body>
          <Form.Control autoFocus aria-label="Filter name" maxLength={60} value={value} onChange={(e) => setValue(e.target.value)} />
          <p className="file-sheet-label">{detail}</p>
          <Problem text={error} />
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline-secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !next}>Save</Button>
        </Modal.Footer>
      </form>
    </Sheet>
  );
}

// GoneFilterSheet a saved filter whose folder was deleted
export function GoneFilterSheet({ name, onRemove, onClose }) {
  const { busy, error, run } = useAction();
  return (
    <Sheet title={`Remove “${name}”?`} onClose={onClose}>
      <Modal.Body>The folder of this filter is gone or in the Trash.<Problem text={error} /></Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" onClick={onClose}>Keep</Button>
        <Button disabled={busy} onClick={() => run(onRemove)}>Remove filter</Button>
      </Modal.Footer>
    </Sheet>
  );
}

export function PurgeSheet({ count, onPurge, onClose }) {
  const { busy, error, run } = useAction();
  return (
    <Sheet title={`Delete ${itemsText(count)} forever?`} onClose={onClose}>
      <Modal.Body>
        This also removes {count === 1 ? "it" : "them"} from the tablet. It can&apos;t be undone.
        <Problem text={error} />
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" onClick={onClose}>Cancel</Button>
        <Button variant="danger" disabled={busy} onClick={() => run(onPurge)}>Delete forever</Button>
      </Modal.Footer>
    </Sheet>
  );
}
