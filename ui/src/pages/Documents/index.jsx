import DocumentTree from "./Tree";
import apiservice from "../../services/api.service"
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useHistory } from "react-router-dom";
import { Container, Row, Col } from "react-bootstrap";
import File from "./File";
import Folder from "./Folder";
import { findPseudoNode } from "./pseudoTree";
import { canDrop, parentIdOf } from "./move";
import { NO_FILTER, indexTree, itemsText, undoMoves } from "./fileOps";
import Navbar from 'react-bootstrap/Navbar';
import { BsSearch, BsFolder2Open } from "react-icons/bs";
import Form from 'react-bootstrap/Form';
import Button from 'react-bootstrap/Button';
import InputGroup from 'react-bootstrap/InputGroup';
import { toast } from "react-toastify";
import { useAuthState } from "../../common/useAuthContext";
import useIsMobile from "../../hooks/useIsMobile";
import { cacheGet, cachePut } from "../../common/pageCache";
import { CHANGED, listKept } from "./outbox";

import styles from "./Documents.module.scss";

export default function DocumentList() {
  const [selected, setSelected] = useState(null);
  const [term, setTerm] = useState("");
  const [showSearch, setShowSearch] = useState(false);
  const [undo, setUndo] = useState(null); // {text, moves}: the last move, for the Undo bar
  const [filter, setFilter] = useState(NO_FILTER); // of the folder shown; kept while one of its files is open
  const nextFilter = useRef(null); // the filter a folder is opened with
  const [saved, setSaved] = useState([]); // filters
  const [openSeries, setOpenSeries] = useState({}); // series rows unfolded, in any folder
  const [entries, setEntries] = useState([])
  const [initialSelectionSet, setInitialSelectionSet] = useState(false);
  const [treeHeight, setTreeHeight] = useState(700);

  const isMobile = useIsMobile();
  // On phones the tree and the folder pane stack; the tree starts hidden so the
  // folder pane (breadcrumbs + file list) is what you see first.
  const [showTree, setShowTree] = useState(!isMobile);
  const treeVisible = !isMobile || showTree;

  const { itemId } = useParams();
  const history = useHistory();
  const { state: { user } } = useAuthState();

  const treeRef = useRef(null);
  const treeContainerRef = useRef(null);
  const pageRef = useRef(null);
  const lastSelectedId = useRef(null);
  const index = useMemo(() => indexTree(entries), [entries]);

  useEffect(() => {
    lastSelectedId.current = selected?.id || null;
  }, [selected]);

  // another folder starts unfiltered; a file that was read or tagged has new
  // facts in the list, once its viewer has saved the page it closed on
  const lastFolderId = useRef(null);
  const wasFile = useRef(false);
  useEffect(() => {
    if (!selected) return undefined;
    const back = wasFile.current && !selected.isLeaf;
    wasFile.current = !!selected.isLeaf;
    if (!selected.isLeaf && lastFolderId.current !== selected.id) {
      lastFolderId.current = selected.id;
      setFilter(nextFilter.current || NO_FILTER);
    }
    nextFilter.current = null;
    if (!back) return undefined;
    const t = setTimeout(onUpdate, 1000);
    return () => clearTimeout(t);
  }, [selected?.id]);

  useEffect(() => {
    if (lastSelectedId.current && treeRef.current && typeof treeRef.current.get === 'function') {
      // a folder inside a closed one has no tree node: build it, or the list would stay as it was
      const node = treeRef.current.get(lastSelectedId.current) || findPseudoNode(entries, lastSelectedId.current);
      if (node && node !== selected) {
        setSelected(node);
      }
    }
  }, [entries]);

  const toggleNode = (node) => {
    if (node == null) {
      return
    }
    if (typeof node.toggle !== 'function') {
      return
    }

    node.toggle()
  }

  // select from tree. node must extend NodeApi from react-arborist
  const onSelect = (node) => {
    setSelected(node);
    toggleNode(node);

    // Update URL with selected item ID
    if (node && node.id) {
      // Don't add root and trash to URL, keep as /documents
      if (node.id === 'root' || node.id === 'trash') {
        history.push('/documents');
      } else {
        history.push(`/documents/${node.id}`);
      }
    }
  };

  // Tree selection: on phones, opening a file hides the tree so the viewer
  // is not pushed below the fold.
  const onTreeSelect = (node) => {
    onSelect(node);
    if (isMobile && node && node.isLeaf) {
      setShowTree(false);
    }
  };

  // On phones the whole page scrolls; bring a new selection into view.
  useEffect(() => {
    if (isMobile && pageRef.current) {
      pageRef.current.scrollIntoView({ block: "start" });
    }
  }, [selected?.id, isMobile]);

  // While hidden the tree has zero height, so react-arborist's scroll-to-selection
  // leaves the list offset. Re-align once it is visible again.
  useEffect(() => {
    if (treeVisible && treeHeight > 0 && treeRef.current) {
      treeRef.current.scrollTo(selected?.id || "root");
    }
  }, [treeVisible, treeHeight]);

  // The list as this browser last had it shows at once; the server's answer replaces it.
  const fresh = useRef(false);      // the server has answered
  const shownTree = useRef("");     // what is on screen, as JSON: the same answer again changes nothing
  const showTreeOf = (tree) => {
    const json = JSON.stringify(tree ?? {});
    if (json === shownTree.current) return false;
    shownTree.current = json;
    setEntries([
      { id: "root", name: "My Files", isFolder: true, icon: "device", children: tree?.Entries ?? [] },
      { id: "trash", name: "Trash", isFolder: true, icon: "trash", children: tree?.Trash ?? [] },
    ]);
    return true;
  };
  const [offline, setOffline] = useState(false);
  const loadDocs = async () => {
    const tree = await apiservice.listDocument();
    const first = !fresh.current;
    fresh.current = true;
    setOffline(false);
    if (showTreeOf(tree)) cachePut("tree", tree);
    else if (first) setEntries((e) => [...e]);  // a document missing from the saved list is now known to be missing
  };
  const onUpdate = () => loadDocs().catch(async (e) => {
    // no connection: the saved list shows, the bar says so
    if (e instanceof TypeError && (shownTree.current || await cacheGet("tree"))) setOffline(true);
    else toast.error(`Could not load the files: ${e.message || e}`);
  });

  // an item with its parent, for the drop checks; the tree has nodes of open folders only
  const findNode = (id) => {
    const at = index.get(id);
    return at && { id, data: at.item, parent: { id: at.parentId } };
  };

  // What the file list can do to items. Each change is one request, then the list reloads;
  // a refused one rejects, and nothing has changed.
  const ops = {
    reload: onUpdate,
    move: async (ids, toId, toName) => {
      const back = undoMoves(index, ids);
      await apiservice.moveDocuments(ids, parentIdOf(toId));
      setUndo({ text: `${itemsText(ids.length)} moved to ${toName}`, moves: back });
      await onUpdate();
    },
    // put trashed items back in their folders: [{ids, parentId}]
    restore: async (moves) => {
      const ids = moves.flatMap((m) => m.ids);
      try {
        for (const m of moves) await apiservice.moveDocuments(m.ids, m.parentId);
        setUndo({ text: `${itemsText(ids.length)} restored`, moves: [{ ids, parentId: "trash" }] });
      } finally {
        await onUpdate();
      }
    },
    rename: async (id, name) => {
      await apiservice.renameDocument(id, name, parentIdOf(index.get(id).parentId));
      await onUpdate();
    },
    purge: async (ids) => {
      await apiservice.purgeDocuments(ids);
      setUndo(null);
      toast.success(`Deleted ${itemsText(ids.length)} forever`);
      await onUpdate();
    },
    // drag and drop onto a folder, of the list or of the tree
    drop: (ids, target) => ops.move(ids, target.id, target.data?.name || target.id)
      .catch((e) => toast.error(`Could not move: ${e.message || e}`)),
    canDrop: (target, ids) => {
      for (let id = target.id; id; id = index.get(id)?.parentId) if (ids.includes(id)) return false;
      return canDrop(target, ids, findNode);
    },
    trashedFromName: (item) => {
      const from = item.trashedFrom;
      return typeof from === "string" ? index.get(from || "root")?.item.name : undefined;
    },
  };

  // no connection: the ones this browser last had
  const loadFilters = () => apiservice.getFilters().then((l) => { setSaved(l); cachePut("filters", l); }).catch(async (e) => {
    const kept = e instanceof TypeError ? await cacheGet("filters") : null;
    if (kept) setSaved(kept); else toast.error(`Could not load the saved filters: ${e.message || e}`);
  });
  useEffect(() => { loadFilters(); }, []);
  const filters = {
    saved,
    open: ({ folderId, status, tags }) => {
      const id = folderId || "root";
      if (id === selected?.id) { setFilter({ status, tags }); return; }
      nextFilter.current = { status, tags };
      onSelect(findPseudoNode(entries, id));
    },
    save: async (f) => { await apiservice.saveFilter(f); await loadFilters(); },
    remove: async (id) => { await apiservice.deleteFilter(id); await loadFilters(); },
  };

  const onUndo = async () => {
    const { moves } = undo;
    setUndo(null);
    try {
      for (const m of moves) await apiservice.moveDocuments(m.ids, m.parentId);
    } catch (e) {
      toast.error(`Undo failed: ${e.message || e}`);
    }
    onUpdate();
  };
  useEffect(() => {
    if (!undo) return undefined;
    const t = setTimeout(() => setUndo(null), 10000);
    return () => clearTimeout(t);
  }, [undo]);

  useEffect(() => {
    // Only auto-select first item if there's no itemId in URL
    if (
      !initialSelectionSet &&
      !itemId &&
      selected === null &&
      treeRef.current &&
      treeRef.current.root &&
      treeRef.current.root.children[0]
    ) {
      setSelected(treeRef.current.root.children[0]);
      setInitialSelectionSet(true);
    }
  }, [entries, selected, initialSelectionSet, itemId]);

  useEffect(() => {
    const resizeObserver = new ResizeObserver((event) => {
      setTreeHeight(event[0].contentBoxSize[0].blockSize);
    });

    if (treeContainerRef.current) {
      resizeObserver.observe(treeContainerRef.current);
    }

    return () => {
      resizeObserver.disconnect();
    };
  }, []);

  useEffect(() => {
    cacheGet("tree").then((tree) => { if (tree && !fresh.current) showTreeOf(tree); });
    onUpdate();
  }, []);
  useEffect(() => {
    if (!offline) return undefined;
    const again = () => { onUpdate(); loadFilters(); };
    const t = setInterval(again, 20000);
    window.addEventListener("online", again);
    return () => { clearInterval(t); window.removeEventListener("online", again); };
  }, [offline]);

  // pages with ink the server does not have yet (outbox.js); a save on its way is no news
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    let t;
    const look = () => {
      clearTimeout(t);
      const n = listKept().filter(({ entry }) => !entry.error).length;
      if (!n) setWaiting(0); else t = setTimeout(() => setWaiting(listKept().filter(({ entry }) => !entry.error).length), 4000);
    };
    look();
    window.addEventListener(CHANGED, look);
    return () => { clearTimeout(t); window.removeEventListener(CHANGED, look); };
  }, []);

  // Handle URL navigation: restore selection from URL parameter
  useEffect(() => {
    // Only proceed if we have entries and an itemId
    if (!entries.length || !itemId || initialSelectionSet) {
      return;
    }

    const pseudoNode = findPseudoNode(entries, itemId);

    if (!pseudoNode) {
      if (!fresh.current) return; // the saved list may be older than the document
      // Item doesn't exist in our data
      toast.warning(`Item not found, returning to root`);
      history.push('/documents');
      return;
    }

    // Set the selection directly
    setSelected(pseudoNode);
    setInitialSelectionSet(true);

    // Try to open parent folders in the tree if possible
    if (treeRef.current && typeof treeRef.current.openParents === 'function') {
      // Give tree a moment to render, then open parents
      setTimeout(() => {
        if (treeRef.current && typeof treeRef.current.openParents === 'function') {
          treeRef.current.openParents(itemId);
        }
      }, 100);
    }
  }, [entries, itemId, initialSelectionSet]);

  const toggleSearch = () => {
    setShowSearch(!showSearch);
    setTerm("");
    if (!showSearch) setShowTree(true);
  };

  return (
    <Container fluid ref={pageRef} className={styles.page}>
        <Row className={styles.row}>
          <Col md={4} className={styles.col}>
            <Navbar className={styles.toolbar}>
              <div className={`${styles.stretch} ${styles.userid}`}>{user.UserID}</div>
              <Button
                variant="outline"
                className="d-md-none"
                active={showTree}
                aria-pressed={showTree}
                aria-label={showTree ? "Hide folder tree" : "Show folder tree"}
                onClick={() => setShowTree(!showTree)}
              >
                <BsFolder2Open />
              </Button>
              <Button variant="outline" aria-label="Search" onClick={toggleSearch}><BsSearch/></Button>
            </Navbar>

            {showSearch && <div className={styles.toolbar}>
              <InputGroup className="mb-3">
                <InputGroup.Text>
                  <BsSearch />
                </InputGroup.Text>

                <Form.Control autoFocus size="sm" type="text" value={term} onChange={(e) => { setTerm(e.currentTarget.value); }} />
              </InputGroup>
            </div>}

            <div ref={treeContainerRef} className={`${styles.treeContainer} ${treeVisible ? "" : "d-none"}`}>
              <DocumentTree selection={selected} onSelect={onTreeSelect} treeRef={treeRef} term={term} entries={entries} height={treeHeight} onMove={ops.drop} canDrop={ops.canDrop} />
            </div>
          </Col>
          <Col md={8} className={styles.col}>
            <div className={styles.pane}>
              {selected && selected.isLeaf && <File key={selected.id} file={selected} onSelect={onSelect} />}
              {selected && !selected.isLeaf && <Folder selection={selected} onSelect={onSelect} onUpdate={onUpdate} entries={entries} index={index} ops={ops} filter={filter} onFilter={setFilter} filters={filters} openSeries={openSeries} onOpenSeries={setOpenSeries} />}
            </div>
          </Col>
        </Row>
        {(offline || waiting > 0) && !undo && (
          <div className="undo-bar" role="status" data-testid="offline-bar">
            <span>{[offline && "No connection home: showing the saved copy.",
              waiting > 0 && `Ink on ${waiting} page${waiting > 1 ? "s" : ""} waits to be sent.`].filter(Boolean).join(" ")}</span>
          </div>
        )}
        {undo && (
          <div className="undo-bar" role="status" data-testid="undo-bar">
            <span>{undo.text}</span>
            <button type="button" onClick={onUndo}>Undo</button>
          </div>
        )}
    </Container>
  );
}
