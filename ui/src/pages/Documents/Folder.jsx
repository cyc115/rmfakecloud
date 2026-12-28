import { useEffect, useState } from "react";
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

import Upload from "./Upload"
import FileList from "./FileList";
import NameTag from "../../components/NameTag"
import { MoveSheet, PurgeSheet, RenameSheet, TagSheet } from "./FileSheets";
import { restoreMoves } from "./fileOps";
import { parentIdOf } from "./move";

// Folder one folder: its toolbar and file list. Ticking files swaps the
// toolbar for the selection bar; ops (index.jsx) does the changes.
export default function Folder({ selection, onSelect, onUpdate, entries, index, ops }) {
  const [listStyle, setListStyle] = useState("list");
  const [folderName, setFolderName] = useState("");
  const [showCreateFileModal, setShowCreateFolder] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [sheet, setSheet] = useState(null); // move | tag | rename | purge | {restore: ids}
  const [busy, setBusy] = useState(false);
  const isMobile = useIsMobile();

  const folder = selection
  const inTrash = !!index.get(folder?.id)?.inTrash;

  // ids that left this folder (moved, deleted) must not stay selected: the actions would hit them
  useEffect(() => {
    setSelectedIds((prev) => prev.filter((id) => folder?.children?.some((c) => c.id === id)));
  }, [folder, folder?.children]);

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

  // this should generally not happen, but just in case
  if (!folder) {
    return "nothing selected"
  }

  const items = folder.children || [];
  const n = selectedIds.length;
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
    <div className={n > 0 && isMobile ? "file-pane selecting" : "file-pane"}>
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
          {!inTrash && isMobile && <Upload filesUploaded={onUpdate} uploadFolder={selection.id} />}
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

      {!inTrash && !isMobile && <Upload filesUploaded={onUpdate} uploadFolder={selection.id} />}
      <FileList
        listStyle={listStyle}
        files={items}
        // on a phone, while files are ticked, a tap on a row ticks it too
        onSelect={isMobile && n > 0 ? (file) => handleSelectItem(file.id) : onSelect}
        selectedIds={selectedIds}
        onSelectItem={handleSelectItem}
        allSelected={all}
        onSelectAll={selectAll}
        onMove={ops.drop}
        canDrop={ops.canDrop}
        fromName={inTrash ? ops.trashedFromName : undefined}
      />
      {n > 0 && isMobile && actionBar}

      {sheet === "move" && (
        <MoveSheet ids={selectedIds} entries={entries} hereId={folder.id} onClose={() => setSheet(null)} onFolderCreated={ops.reload}
          onMove={async (to) => { await ops.move(selectedIds, to.id, to.name); finish(); }} />
      )}
      {sheet?.restore && (
        <MoveSheet ids={sheet.restore} entries={entries} verb="Restore" onClose={finish} onFolderCreated={ops.reload}
          onMove={async (to) => { await ops.move(sheet.restore, to.id, to.name); finish(); }} />
      )}
      {sheet === "tag" && <TagSheet ids={taggable} entries={entries} onClose={finish} />}
      {sheet === "rename" && n === 1 && (
        <RenameSheet name={index.get(selectedIds[0])?.item.name || ""} onClose={() => setSheet(null)}
          onRename={async (name) => { await ops.rename(selectedIds[0], name); finish(); }} />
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
