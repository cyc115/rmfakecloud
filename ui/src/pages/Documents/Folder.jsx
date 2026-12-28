import { useEffect, useMemo, useState } from "react";
import Navbar from 'react-bootstrap/Navbar';
import { Button, InputGroup, Form } from "react-bootstrap";
import Modal from 'react-bootstrap/Modal';
import { BsArrowCounterclockwise, BsFillGridFill, BsFolderSymlink, BsPencil, BsTag, BsTrash } from "react-icons/bs";
import { FaList } from "react-icons/fa";
import { ToggleButton, ToggleButtonGroup } from "react-bootstrap";
import { toast } from "react-toastify";

import apiservice from "../../services/api.service"
import useIsMobile from "../../hooks/useIsMobile";
import styles from "./Documents.module.scss"

import useUpload from "./Upload"
import FileList from "./FileList";
import FilterBar from "./FilterBar";
import NameTag from "../../components/NameTag"
import { FilterSheet, GoneFilterSheet, MoveSheet, PurgeSheet, RenameSheet, TagSheet } from "./FileSheets";
import { NO_FILTER, docsUnder, filterText, isFiltering, matchesFilter, restoreMoves, sameFilter } from "./fileOps";
import { parentIdOf } from "./move";
import { findPseudoNode } from "./pseudoTree";

// Folder one folder: its toolbar and file list. Ticking files swaps the
// toolbar for the selection bar; ops (index.jsx) does the changes. A filter
// lists the matching documents of the folder and its subfolders instead.
export default function Folder({ selection, onSelect, onUpdate, entries, index, ops, filter, onFilter, filters, openSeries, onOpenSeries }) {
  const [listStyle, setListStyle] = useState("list");
  const [folderName, setFolderName] = useState("");
  const [showCreateFileModal, setShowCreateFolder] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [sheet, setSheet] = useState(null); // move | tag | rename | purge | filter | {restore: ids} | {gone: a saved filter}
  const [busy, setBusy] = useState(false);
  const isMobile = useIsMobile();

  const folder = selection
  const inTrash = !!index.get(folder?.id)?.inTrash;

  const upload = useUpload({ filesUploaded: onUpdate, uploadFolder: folder?.id, disabled: !folder || inTrash });

  // the tree's own nodes can lack children (closed folders, a tree search), so the documents
  // come from the entries; from: where closing the file leads back to
  const docs = useMemo(
    () => (folder && !inTrash ? docsUnder(findPseudoNode(entries, folder.id)).map((d) => ({ ...d, from: folder })) : []),
    [entries, folder, inTrash]);
  const filtering = !inTrash && isFiltering(filter);
  const items = useMemo(
    () => (filtering ? docs.filter((d) => matchesFilter(d.data, filter)) : folder?.children || []),
    [filtering, filter, docs, folder, folder?.children]);

  // ids that left the list (moved, deleted, filtered out) must not stay selected: the actions would hit them
  useEffect(() => {
    setSelectedIds((prev) => prev.filter((id) => items.some((c) => c.id === id)));
  }, [items]);

  const onCreateFolderClick = async () => {
    try {
      await apiservice.createFolder({ name: folderName, parentId: parentIdOf(selection.id) });
      setFolderName("");
      setShowCreateFolder(false);
      onUpdate();
    } catch (e) {
      toast.error(`Could not create the folder: ${e.message || e}`);
    }
  }

  const handleSelectItem = (id) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };
  // the box of a series: all of it, or none when all is ticked
  const handleSelectSeries = (ids) => {
    setSelectedIds((prev) => {
      const rest = prev.filter((x) => !ids.includes(x));
      return prev.length - rest.length === ids.length ? rest : [...rest, ...ids];
    });
  };

  // this should generally not happen, but just in case
  if (!folder) {
    return "nothing selected"
  }

  const n = selectedIds.length;
  const noteOf = (item) => {
    if (inTrash) { const from = ops.trashedFromName(item); return from && `from ${from}`; }
    const at = index.get(item.id)?.parentId;
    return at !== folder.id && `in ${index.get(at)?.item.name}`;
  };
  const savedAs = filters.saved.find((f) => (f.folderId || "root") === folder.id && sameFilter(f, filter));
  const removeFilter = () => filters.remove(savedAs.id).catch((e) => toast.error(`Could not remove the filter: ${e.message || e}`));
  const all = n > 0 && n === items.length;
  const taggable = selectedIds.filter((id) => !index.get(id)?.item.isFolder);
  const selectAll = () => setSelectedIds(all ? [] : items.map((c) => c.id));
  const finish = () => { setSheet(null); setSelectedIds([]); };
  // the bar's own actions report trouble in a toast; the sheets show it themselves
  const act = async (what, fn) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(`${what} failed: ${e.message || e}`);
    } finally {
      setBusy(false);
    }
  };
  const trash = () => act("Moving to Trash", async () => { await ops.move(selectedIds, "trash", "Trash"); finish(); });
  const restore = () => act("Restore", async () => {
    const { moves, unknown } = restoreMoves(index, selectedIds);
    if (moves.length) await ops.restore(moves);
    if (unknown.length) setSheet({ restore: unknown }); // trashed on the tablet: nobody noted the folder
    else finish();
  });

  const actions = inTrash
    ? [["Restore", BsArrowCounterclockwise, restore], ["Delete forever", BsTrash, () => setSheet("purge"), false, true]]
    : [
      ["Move", BsFolderSymlink, () => setSheet("move")],
      ["Tag", BsTag, () => setSheet("tag"), taggable.length === 0],
      ["Rename", BsPencil, () => setSheet("rename"), n !== 1],
      ["Trash", BsTrash, trash, false, true],
    ];
  const actionBar = (
    <div className="file-actions" role="toolbar" aria-label="Actions on the selected files">
      {actions.map(([label, Icon, onClick, disabled, danger]) => (
        <button key={label} type="button" className={danger ? "danger" : ""} disabled={disabled || busy} onClick={onClick}>
          <Icon aria-hidden="true" />{label}
        </button>
      ))}
    </div>
  );

  return (
    <div {...upload.paneProps} className={`file-pane${n > 0 && isMobile ? " selecting" : ""}${upload.dragging ? " dropping" : ""}`}>
      {upload.input}
      {upload.dragging && <div className="file-drop" role="status">Drop to upload to {folder.data.name}</div>}
      <Navbar style={{ marginLeft: '-12px' }}>
        { folder && (<div className="breadcrumbs"><NameTag node={folder} onSelect={onSelect} /></div>) }
      </Navbar>

      {n > 0 ? (
        <div className="file-toolbar selection" data-testid="selection-bar">
          <strong aria-live="polite">{n} selected</strong>
          {!isMobile && actionBar}
          <button type="button" className="cancel" onClick={() => setSelectedIds([])}>Cancel</button>
        </div>
      ) : (
        <div className="file-toolbar">
          {!inTrash && <Button size="sm" variant="outline-secondary" onClick={() => setShowCreateFolder(true)}>Create Folder</Button>}
          {!inTrash && upload.button}
          <div className={styles.stretch}></div>
          <ToggleButtonGroup type="radio" value={listStyle} onChange={(v) => setListStyle(v)} name="liststyle">
            <ToggleButton id="grid" size="sm" value="grid" variant="outline" aria-label="Grid">
              <BsFillGridFill />
            </ToggleButton>
            <ToggleButton id="list" size="sm" value="list" variant="outline" aria-label="List">
              <FaList />
            </ToggleButton>
          </ToggleButtonGroup>
        </div>
      )}

      {!inTrash && (
        <FilterBar items={docs.map((d) => d.data)} filter={filter} onChange={onFilter} saved={filters.saved} savedAs={savedAs} index={index}
          onOpen={(f, on) => (on ? onFilter(NO_FILTER) : filters.open(f))} onGone={(f) => setSheet({ gone: f })}
          onSave={() => setSheet("filter")} onRemove={removeFilter} />
      )}
      <FileList
        listStyle={listStyle}
        files={items}
        // on a phone, while files are ticked, a tap on a row ticks it too
        onSelect={isMobile && n > 0 ? (file) => handleSelectItem(file.id) : onSelect}
        selectedIds={selectedIds}
        onSelectItem={handleSelectItem}
        onSelectSeries={handleSelectSeries}
        folderId={folder.id}
        openSeries={openSeries}
        onOpenSeries={onOpenSeries}
        allSelected={all}
        onSelectAll={selectAll}
        onMove={ops.drop}
        canDrop={ops.canDrop}
        noteOf={inTrash || filtering ? noteOf : undefined}
      />
      {filtering && items.length === 0 && (
        <p className="file-filter-none">No file matches. <button type="button" onClick={() => onFilter(NO_FILTER)}>Show all</button></p>
      )}
      {n > 0 && isMobile && actionBar}

      {sheet === "move" && (
        <MoveSheet ids={selectedIds} entries={entries} hereId={folder.id} onClose={() => setSheet(null)} onFolderCreated={ops.reload}
          onMove={async (to) => { await ops.move(selectedIds, to.id, to.name); finish(); }} />
      )}
      {sheet?.restore && (
        <MoveSheet ids={sheet.restore} entries={entries} verb="Restore" onClose={finish} onFolderCreated={ops.reload}
          onMove={async (to) => { await ops.move(sheet.restore, to.id, to.name); finish(); }} />
      )}
      {sheet === "tag" && <TagSheet ids={taggable} entries={entries} onClose={() => { finish(); onUpdate(); }} />}
      {sheet === "rename" && n === 1 && (
        <RenameSheet name={index.get(selectedIds[0])?.item.name || ""} onClose={() => setSheet(null)}
          onRename={async (name) => { await ops.rename(selectedIds[0], name); finish(); }} />
      )}
      {sheet === "filter" && (
        <FilterSheet title={savedAs ? "Rename filter" : "Save filter"} onClose={() => setSheet(null)}
          name={savedAs?.name || filterText(filter)} detail={`${filterText(filter)} in ${folder.data.name}, subfolders included`}
          onSave={async (name) => { await filters.save({ name, folderId: parentIdOf(folder.id), ...filter }); setSheet(null); }} />
      )}
      {sheet?.gone && (
        <GoneFilterSheet name={sheet.gone.name} onClose={() => setSheet(null)}
          onRemove={async () => { await filters.remove(sheet.gone.id); setSheet(null); }} />
      )}
      {sheet === "purge" && (
        <PurgeSheet count={n} onClose={() => setSheet(null)} onPurge={async () => { await ops.purge(selectedIds); finish(); }} />
      )}

      <Modal show={showCreateFileModal} onHide={() => setShowCreateFolder(false)}>
        <Modal.Header closeButton>
          Create a new folder
        </Modal.Header>

        <Modal.Body>
          <InputGroup className="mb-3">
            <Form.Control autoFocus={true} type="text" aria-label="Folder name" value={folderName} onChange={(e) => setFolderName(e.currentTarget.value)} />

            <Button variant="primary" disabled={!folderName.trim()} onClick={onCreateFolderClick}>Create</Button>

          </InputGroup>
        </Modal.Body>
      </Modal>
    </div>
  );
}
