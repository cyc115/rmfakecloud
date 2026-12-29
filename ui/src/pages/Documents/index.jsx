import DocumentTree from "./Tree";
import apiservice from "../../services/api.service"
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useParams, useHistory, useLocation } from "react-router-dom";
import { Container, Row, Col } from "react-bootstrap";
import File from "./File";
import Folder from "./Folder";
import { findPseudoNode } from "./pseudoTree";
import { canDrop, parentIdOf } from "./move";
import { filterFrom, filterSearch, itemPath, openedFrom } from "./address";
import { indexTree, itemsText, undoMoves } from "./fileOps";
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
  const [term, setTerm] = useState("");
  const [showSearch, setShowSearch] = useState(false);
  const [undo, setUndo] = useState(null); // {text, moves}: the last move, for the Undo bar
  const [saved, setSaved] = useState([]); // filters
  const [openSeries, setOpenSeries] = useState({}); // series rows unfolded, in any folder
  const [entries, setEntries] = useState([])
  const [treeHeight, setTreeHeight] = useState(700);

  const isMobile = useIsMobile();
  // On phones the tree and the folder pane stack; the tree starts hidden so the
  // folder pane (breadcrumbs + file list) is what you see first.
  const [showTree, setShowTree] = useState(!isMobile);
  const treeVisible = !isMobile || showTree;

  // What is shown is what the address says (address.js), nothing else: opening something is a change of
  // address, and so are Back and Forward.
  const { itemId = "root" } = useParams();
  const history = useHistory();
  const location = useLocation();
  const fromId = location.state?.from?.id;
  const selected = useMemo(() => {
    const node = entries.length ? findPseudoNode(entries, itemId) : null;
    // from: the folder view a file was opened from, a filtered one can be above the file's own folder
    return node?.isLeaf && fromId ? { ...node, from: findPseudoNode(entries, fromId) || undefined } : node;
  }, [entries, itemId, fromId]);
  const filter = useMemo(() => filterFrom(location.search), [location.search]);
  // a filter narrows the view, it is not another one: Back leaves the folder
  const setFilter = (f) => history.replace({ search: filterSearch(f), state: location.state });
  const { state: { user } } = useAuthState();

  const treeRef = useRef(null);
  const treeContainerRef = useRef(null);
  const pageRef = useRef(null);
  const paneRef = useRef(null);
  const index = useMemo(() => indexTree(entries), [entries]);

  // a file that was read or tagged has new facts in the list, once its viewer
  // has saved the page it closed on
  const wasFile = useRef(false);
  useEffect(() => {
    if (!selected) return undefined;
    const back = wasFile.current && !selected.isLeaf;
    wasFile.current = !!selected.isLeaf;
    if (!back) return undefined;
    const t = setTimeout(onUpdate, 1000);
    return () => clearTimeout(t);
  }, [selected?.id]);

  // open a folder or a file: `node` of the list or of the tree
  const onSelect = (node, search = "") => {
    if (!node?.id || node.id === itemId) return;
    // a file opened from the folder on screen: ‹ goes back to that view
    const here = node.isLeaf && selected && !selected.isLeaf && (node.from || node.parent)?.id === selected.id;
    history.push({ pathname: itemPath(node.id), search, state: here ? openedFrom(selected.id, location.search) : undefined });
  };

  // Tree rows: the folder on screen folds and unfolds; on phones, opening a file
  // hides the tree so the viewer is not pushed below the fold.
  const onTreeOpen = (node) => {
    if (node.id === itemId) { node.toggle(); return; }
    onSelect(node);
    if (isMobile && node.isLeaf) setShowTree(false);
  };

  // the tree unfolds down to what is shown
  useEffect(() => {
    if (!selected || !treeRef.current) return;
    treeRef.current.openParents(selected.id);
    if (!selected.isLeaf) treeRef.current.open(selected.id);
  }, [selected?.id]);

  // Back to a folder finds its list where it was: each history entry's scroll offsets
  const scrolls = useRef(new Map());
  const entryKey = useRef(null);
  entryKey.current = selected && !selected.isLeaf ? location.key || "first" : null;
  useEffect(() => {
    const note = (e) => {
      const el = e.target, page = pageRef.current;
      if (!entryKey.current || !page || !(el.contains?.(page) || el === paneRef.current)) return;
      const at = scrolls.current.get(entryKey.current) || new Map();
      scrolls.current.set(entryKey.current, at.set(el, el.scrollTop));
    };
    window.addEventListener("scroll", note, true);
    return () => window.removeEventListener("scroll", note, true);
  }, []);

  // On phones the whole page scrolls; bring a new selection into view.
  useLayoutEffect(() => {
    const kept = history.action === "POP" && selected && !selected.isLeaf && scrolls.current.get(location.key || "first");
    if (kept) { for (const [el, top] of [...kept]) el.scrollTop = top; return; }
    if (paneRef.current) paneRef.current.scrollTop = 0;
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
      onSelect(findPseudoNode(entries, id), filterSearch({ status, tags }));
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

  // an address of something that is not there (any more)
  useEffect(() => {
    if (!entries.length || selected || !fresh.current) return; // the saved list may be older than the document
    toast.warning(`Item not found, returning to root`);
    history.replace("/documents");
  }, [entries, selected]);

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
              <DocumentTree selection={selected} onOpen={onTreeOpen} treeRef={treeRef} term={term} entries={entries} height={treeHeight} onMove={ops.drop} canDrop={ops.canDrop} />
            </div>
          </Col>
          <Col md={8} className={styles.col}>
            <div className={styles.pane} ref={paneRef}>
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
