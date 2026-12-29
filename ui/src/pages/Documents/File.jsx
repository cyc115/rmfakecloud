import { useState, useEffect, useLayoutEffect, useRef, useMemo } from "react";
import { useHistory, useLocation } from "react-router-dom";
import { parsePageParam, clampPage, withPageParam, parsePageInput } from "./pageParam";
import { deeper } from "./address";
import { pageTagsAt, taggedPages } from "./docTags";
import { readLocalPage, writeLocalPage, resumePage } from "./viewPosition";
import { swipeStep } from "./scrub";
import MobileReader from "./MobileReader";
import InkEditor from "./InkEditor";
import TagPanel from "./TagPanel";
import { canEdit, editParam, folderPath, readPdfAccess, withEditParam, writePdfAccess } from "./inkEdit";
import { Button, ButtonGroup, Dropdown } from "react-bootstrap";
import { toast } from "react-toastify";
import TagRow from "./TagRow";
import PagePeek, { keepPeek } from "./PagePeek";
import { cacheGet, cachePut, viewKey } from "../../common/pageCache";
import Navbar from 'react-bootstrap/Navbar';
import { FaChevronRight, FaChevronLeft, } from "react-icons/fa6";
import { AiOutlineDownload } from "react-icons/ai";
import constants from "../../common/constants";
import useIsMobile, { useIsPhone, useTouchReader } from "../../hooks/useIsMobile";

import apiservice from "../../services/api.service"
import NameTag from "../../components/NameTag"

import { pdfjs, Document, Page } from "react-pdf";
import { openPdf, pdfPieces } from "./pdfRange";
// import 'react-pdf/dist/Page/AnnotationLayer.css';
// import 'react-pdf/dist/Page/TextLayer.css';
// import 'react-pdf/dist/Page/TextLayer.css';
//pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.js"
// pdfjs.GlobalWorkerOptions.workerSrc = new URL(
//   'pdfjs-dist/build/pdf.worker.min.mjs',
//   import.meta.url,
// ).toString(); 


const STAY_MS = 5000;

export default function FileViewer({ file, onSelect }) {
  const { data } = file;

  const downloadUrl = `${constants.ROOT_URL}/documents/${file.id}`;

  const history = useHistory();
  const location = useLocation();
  // the URL's ?page=N; read through a ref so onLoadSuccess sees the current one
  const wantedPage = useRef(null);
  wantedPage.current = parsePageParam(location.search);

  const [page, setPage] = useState(() => wantedPage.current || 1);
  const [pages, setPages] = useState(1);
  // Page renders only once numPages is known, so a ?page=99 is clamped first
  const [loaded, setLoaded] = useState(false);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(100);
  // Desktop fits the page to the pane's height; on phones the page scrolls,
  // so fit to the width instead.
  const isMobile = useIsMobile();
  // phones and iPads: the clean full-screen reader
  const touchReader = useTouchReader();
  // the notebooks Mike may write in: read and written on one screen (InkEditor unified), except on a phone
  // and the PDFs rm-pages lets him write on; a phone only reads those
  const phone = useIsPhone();
  const isPdf = data.type === "pdf";
  const [pdfOk, setPdfOk] = useState(() => isPdf && readPdfAccess(file.id));
  const writable = canEdit(file) || (isPdf && pdfOk && !phone);
  const editing = writable && editParam(location.search);
  const [unified, setUnified] = useState(writable && !phone);
  // a window made narrow keeps the screen it is on (strokes may be waiting there); a phone's reader in a
  // window made wide moves over, unless its editor is open
  useEffect(() => { if (writable && !phone && !editing) setUnified(true); }, [writable, phone, editing]);
  useEffect(() => {
    if (!isPdf || phone) return;
    let live = true;
    apiservice.editAccess(file.id).then((a) => {
      if (!live) return;
      writePdfAccess(file.id, !!a.editable);
      setPdfOk(!!a.editable);
      if (!a.editable) setUnified(false);
      if (a.hint) toast.info(a.hint, { toastId: `pdf-hint-${file.id}` });
    }).catch(() => {});  // no answer: the reader stays as it is; rm-pages refuses a write it does not allow
    return () => { live = false; };
  }, [file.id, isPdf, phone]);
  const editor = useRef(null);
  // the page shown, before and after the document's page count is known
  const shownNow = useRef(page);
  // Every page turned is an entry of the browser's history, so Back shows the page before, and the folder
  // after the first one. auto: nobody turned it (the resume page, a page that is gone): the entry is corrected.
  const setAddress = (n, auto) => {
    const at = history.location;
    if (!at.pathname.endsWith(`/${file.id}`)) return;  // a late answer: Mike is somewhere else by now
    const was = parsePageParam(at.search);
    if (was === n) return;
    if (!auto && was === null) history.replace({ search: withPageParam(at.search, shownNow.current), state: at.state });
    const to = { search: withPageParam(at.search, n) };
    if (auto) history.replace({ ...to, state: at.state });
    else history.push({ ...to, state: deeper(at.state) });
  };
  const paged = useRef(null);  // the page turned to before the document was here
  const goTo = (n, auto) => {
    if (!loaded) paged.current = n;
    if (unified) { if (editor.current) editor.current.go(n, auto); return; }
    setPage(n);
    setAddress(n, auto);
  };
  // Back and Forward: show the page the address names
  const viaBack = useRef(null);  // the page they led to
  useEffect(() => {
    const want = parsePageParam(location.search);
    if (history.action !== "POP" || want === null) return;
    const n = loaded ? clampPage(want, pages) : want;
    if (n !== want) setAddress(n, true);
    if (n === page) return;
    viaBack.current = n;
    if (!loaded) paged.current = n;
    if (!unified) setPage(n);
    else if (editor.current) {
      // strokes that can be neither sent nor kept hold the page; the address stays with it
      editor.current.go(n).then((went) => { if (went === false) setAddress(page); });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
  // Without ?page= the viewer resumes where this document was last looked at
  // (web viewer on any browser, or the tablet, whichever is newer).
  // This browser's own copy opens at once; if the document was looked at
  // elsewhere since, it moves there when the server says so, unless Mike has
  // touched anything by then.
  // resume: undefined while asking, then a page or null (page 1).
  const fromUrl = useRef(wantedPage.current !== null);
  const [local] = useState(() => (fromUrl.current ? null : readLocalPage(file.id)));
  const [resume, setResume] = useState(fromUrl.current ? null : local ? local.page : undefined);
  const [asked, setAsked] = useState(fromUrl.current);  // the server's answer is in, or not coming
  const jump = useRef(null);
  jump.current = (n) => { if (loaded || unified) goTo(n, true); };
  useEffect(() => {
    if (fromUrl.current) return;
    let live = true, touched = false;
    const touch = () => { touched = true; };
    window.addEventListener("pointerdown", touch, true);
    window.addEventListener("keydown", touch, true);
    const settle = (server) => {
      clearTimeout(timer);  // or it would settle again on page 1 while a slow file still loads
      if (!live) return;
      const n = resumePage(server, local);
      setResume((r) => (r === undefined || !touched ? n : r));
      if (local && !touched && n !== local.page) jump.current(n);
      setAsked(true);
    };
    // a slow answer must not hold the page back for long
    const timer = setTimeout(() => (local ? setAsked(true) : settle(null)), local ? 5000 : 2000);
    apiservice.getViewPosition(file.id).then(settle).catch(() => settle(null));
    return () => {
      live = false; clearTimeout(timer);
      window.removeEventListener("pointerdown", touch, true);
      window.removeEventListener("keydown", touch, true);
    };
  }, [file.id, local]);
  // bumped after an edit, so the PDF is fetched again with the new ink
  const [rev, setRev] = useState(0);
  const pdfRef = useRef(null);
  const [numPages, setNumPages] = useState(null);
  // the one-screen reader opens on the resume page and reports the page count itself
  useEffect(() => {
    if (!unified || resume === undefined || loaded) return;
    const n = fromUrl.current ? wantedPage.current : resume || 1;
    if (n === wantedPage.current) return;
    setPage(n);
    setAddress(n, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unified, resume, loaded, history]);
  const onInfo = ({ pages: count }) => {
    if (loaded && count !== pages) loadTags();  // pages were added or removed: the page tags moved
    setPages(count);
    setLoaded(true);
  };
  const onLoadSuccess = (pdf) => {
    pdfRef.current = pdf;
    setNumPages(pdf.numPages);
  };
  // first page once both the page count and the resume page are known
  useEffect(() => {
    if (loaded || numPages === null || resume === undefined) return;
    const want = paged.current ?? (fromUrl.current ? wantedPage.current : resume);
    const n = clampPage(want ?? 1, numPages);
    setPages(numPages);
    setPage(n);
    setLoaded(true);
    setAddress(n, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [numPages, resume, loaded, history]);
  // remember the page shown: here at once, on the server after a pause, and
  // right away when the viewer closes or the tab goes away
  const pendingSave = useRef(null);
  const pagesNow = useRef(0);
  pagesNow.current = pages;
  useEffect(() => {
    if (!loaded || !asked) return;  // before that, the server's copy may be the newer one
    // on the way back to the folder, page by page: where he had got to stays the place to resume,
    // unless he stays on a page
    if (viaBack.current === page) {
      const stays = setTimeout(() => {
        pendingSave.current = null;
        writeLocalPage(file.id, page);
        apiservice.putViewPosition(file.id, page, pages).catch(() => {});
      }, STAY_MS);
      return () => clearTimeout(stays);
    }
    viaBack.current = null;
    writeLocalPage(file.id, page);
    pendingSave.current = page;
    const timer = setTimeout(() => {
      pendingSave.current = null;
      apiservice.putViewPosition(file.id, page, pages).catch(() => {});
    }, 800);
    return () => clearTimeout(timer);
  }, [file.id, page, pages, loaded, asked]);
  useEffect(() => {
    const flush = () => {
      const p = pendingSave.current;
      pendingSave.current = null;
      if (p) apiservice.putViewPosition(file.id, p, pagesNow.current, true).catch(() => {});
    };
    window.addEventListener("pagehide", flush);
    return () => { window.removeEventListener("pagehide", flush); flush(); };
  }, [file.id]);
  // fetch the neighbours' data ahead of time (range requests), so paging is instant
  useEffect(() => {
    if (!loaded || !pdfRef.current) return;
    for (const n of [page + 1, page - 1]) {
      if (n >= 1 && n <= pages) pdfRef.current.getPage(n).catch(() => {});
    }
  }, [page, pages, loaded]);
  // on the phone the pen is behind Write: have the page's strokes here by then
  useEffect(() => {
    if (!loaded || !writable || unified || editing) return undefined;
    const t = setTimeout(async () => {
      const v = await apiservice.pageInk(file.id, page).catch(() => null);
      if (v) cachePut(viewKey(file.id, page), v);
    }, 600);
    return () => clearTimeout(t);
  }, [file.id, page, loaded, writable, unified, editing, rev]);
  // no connection: the pages this browser has pictures of, until it is back
  const [offline, setOffline] = useState(false);
  const onLoadError = () => { if (!pdfRef.current) setOffline(true); };
  // the page on screen, also before the document's page count is known
  const shown = loaded ? page : paged.current ?? (fromUrl.current ? wantedPage.current : resume || 1);
  shownNow.current = shown;
  useEffect(() => {
    if (!offline) return undefined;
    const again = () => { setOffline(false); setRev((r) => r + 1); };
    const t = setInterval(again, 20000);
    window.addEventListener("online", again);
    return () => { clearInterval(t); window.removeEventListener("online", again); };
  }, [offline]);
  const onDrawn = (canvas) => keepPeek(file.id, page, pages, canvas);
  // the page field: a draft while typing, committed on Enter or blur
  const [draft, setDraft] = useState(String(page));
  useEffect(() => { setDraft(String(page)); }, [page]);
  const commitDraft = () => {
    const n = parsePageInput(draft, pages);
    if (n === null || n === page) { setDraft(String(page)); return; }
    goTo(n);
  };
  const onDraftKey = (e) => {
    if (e.key === "Enter") { e.preventDefault(); commitDraft(); e.currentTarget.blur(); }
    else if (e.key === "Escape") { setDraft(String(page)); e.currentTarget.blur(); }
  };
  // document and page tags; null until loaded, or when they cannot be read
  const [docTags, setDocTags] = useState(null);
  const tagsAsk = useRef(0);
  const loadTags = () => {
    const ask = ++tagsAsk.current;
    apiservice.documentTags(file.id)
      .then((t) => { if (ask === tagsAsk.current) setDocTags(t); })
      .catch(() => {});
  };
  useEffect(() => {
    setDocTags(null);
    loadTags();
    return () => { tagsAsk.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.id]);
  // suggestions for the "+ tag" fields: every tag in use (page tags, document tags)
  const [suggest, setSuggest] = useState([]);
  useEffect(() => {
    apiservice.getPageTags().then((r) => setSuggest((r.tags || []).map((t) => t.name))).catch(() => {});
  }, []);
  const [busy, setBusy] = useState(false);
  const editTags = (change) => {
    setBusy(true);
    apiservice.editDocumentTags(file.id, change)
      .then((t) => setDocTags(t))
      .catch((e) => toast.error(`Could not change tags: ${e.message || e}`))
      .finally(() => setBusy(false));
  };
  const pageTags = loaded ? pageTagsAt(docTags, page, pages) : null;
  const pageId = pageTags && docTags.pages[page - 1].id;
  const tagged = loaded ? taggedPages(docTags, pages) : [];
  const docTagList = (docTags && docTags.tags) || [];

  const onPrev = () => goTo(Math.max(page - 1, 1));
  const onNext = () => goTo(Math.min(page + 1, pages));
  // swipe left/right on the page: next/previous (one finger, clearly sideways)
  const touch = useRef(null);
  const onTouchStart = (e) => {
    touch.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, fingers: 1 } : null;
  };
  const onTouchMove = (e) => {
    if (touch.current && e.touches.length > 1) touch.current.fingers = e.touches.length;
  };
  const onTouchEnd = (e) => {
    const t = touch.current;
    touch.current = null;
    if (!t || !loaded) return;
    const c = e.changedTouches[0];
    const step = swipeStep(c.clientX - t.x, c.clientY - t.y, t.fingers);
    if (step === 1 && page < pages) onNext();
    else if (step === -1 && page > 1) onPrev();
  };
  const parent = useRef(null);
  useEffect(() => {
    const resizeObserver = new ResizeObserver((event) => {
      setWidth(event[0].contentBoxSize[0].inlineSize);
      setHeight(event[0].contentBoxSize[0].blockSize);
    });

    if (!parent.current) return;
    resizeObserver.observe(parent.current);
    return () => resizeObserver.disconnect();
  }, [isMobile]);

  // the phone's Write is an entry of its own (wrote), so Back closes the editor
  const setEditing = (on) => {
    const at = history.location, search = withEditParam(at.search, on);
    if (on) history.push({ search, state: { ...deeper(at.state), wrote: true } });
    else history.replace({ search, state: at.state });
  };
  const onEditPage = (n, auto) => {
    setPage(n);
    setAddress(n, auto);
  };
  // Removed pages and Version history are an entry over the page, so Back closes them. Closed by their own
  // button: resolves once the address is the page's again
  const onEditPanel = (open) => {
    const at = history.location;
    if (open) { if (!at.state?.panel) history.push({ search: at.search, state: { ...deeper(at.state), panel: true } }); return; }
    if (!at.state?.panel) return;
    return new Promise((done) => { const stop = history.listen(() => { stop(); done(); }); history.goBack(); });
  };
  useEffect(() => {
    if (history.action === "POP" && !location.state?.panel && editor.current) editor.current.closePanel(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
  const onEditClose = (changed) => {
    if (changed) setRev((r) => r + 1);
    if (history.location.state?.wrote) history.goBack(); else setEditing(false);
  };
  // Back does not open the phone's editor again once it was closed: its entry is the page alone, or, on top
  // of that same page, skipped
  const entry = useRef(null);
  useLayoutEffect(() => {
    const was = entry.current, depth = location.state?.depth || 0;
    entry.current = { editing, depth };
    if (!was || was.editing || !editing || unified || history.action !== "POP") return;
    if (location.state?.wrote && depth < was.depth) history.goBack(); else setEditing(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
  const pdfUrl = rev ? `${downloadUrl}?v=${rev}` : downloadUrl;

  // TODO: add loading and error handling
  const triggerDownload = (blob, filename) => {
    var url = window.URL.createObjectURL(blob)
    var a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  const onDownloadPdf = () => {
    apiservice.download(data.id)
      .then(blob => triggerDownload(blob, data.name + '.pdf'))
      .catch(() => {})
  }

  const onDownloadRmdoc = () => {
    apiservice.download(data.id, 'rmdoc')
      .then(blob => triggerDownload(blob, data.name + '.rmdoc'))
      .catch(() => {})
  }

  // Range loading: pdf.js reads the cross-reference table and then only the
  // objects of the pages it draws, instead of downloading the whole file first.
  let options = useMemo(()=> {
    return {
      worker: new pdfjs.PDFWorker(),
      disableStream: true,
      disableAutoFetch: true,
    }
  },[pdfjs])

  // the phone's and the plain reader's PDF, piece by piece from the first request (pdfRange). After an edit
  // the old one stays until the new one is here.
  const [pdfFile, setPdfFile] = useState(undefined);
  useEffect(() => {
    if (unified) return undefined;
    let live = true;
    const lost = () => { if (live) { pdfRef.current = null; setPdfFile(undefined); setOffline(true); } };
    const pieces = pdfPieces(pdfjs, pdfUrl, lost);
    pieces.promise.then((f) => { if (live) setPdfFile(f); }, () => { if (live) onLoadError(); });
    return () => { live = false; pieces.destroy(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfUrl, unified]);

  // the document's PDF for the editor: the page image until its strokes land. `again` (a new
  // address, past the browser's copy) once pages were added or removed; the one before it still shows
  // the pages meanwhile, so it goes only when the new one is here.
  const pdfTasks = useRef([]);
  const loadPdf = (again) => {
    const url = again ? `${downloadUrl}?v=${Date.now()}` : pdfUrl;
    const task = openPdf(pdfjs, url, { worker: options.worker });
    const drop = (t) => { t.destroy().catch(() => {}); };
    // one asked for but not here yet is out of date: only the newest that landed stays, and this one
    pdfTasks.current = pdfTasks.current.filter((t) => t.landed || drop(t));
    const older = pdfTasks.current;
    pdfTasks.current = [...older, { landed: false, destroy: task.destroy }];
    const me = pdfTasks.current[older.length];
    task.promise.then(() => {
      me.landed = true;
      if (!pdfTasks.current.includes(me)) return;
      pdfTasks.current.filter((t) => t !== me && t.landed).forEach(drop);
      pdfTasks.current = pdfTasks.current.filter((t) => t === me || !t.landed);
    }, () => {});
    return task.promise;
  };
  // one page of a PDF without its strokes, under the live ink
  const baseTasks = useRef([]);
  const loadBase = (n, hash) => {
    const task = pdfjs.getDocument({ url: `${constants.ROOT_URL}/edit/docs/${file.id}/pages/${n}/base.pdf?v=${hash}`, worker: options.worker });
    baseTasks.current.push(task);
    task.promise.catch(() => {});
    return task.promise;
  };
  const onEditorReady = (ed) => {
    if (!ed) for (const t of baseTasks.current.splice(0)) t.destroy().catch(() => {});
    editor.current = ed;
    if (!ed) { for (const t of pdfTasks.current.splice(0)) t.destroy().catch(() => {}); }
  };
  const editorProps = { file, page, title: data.name, path: folderPath(file), loadPdf, pdfDoc: isPdf, loadBase, onReady: onEditorReady, onPage: onEditPage, onPanel: onEditPanel };
  // ‹ goes back to the folder view this was opened from, its filter and place in the list with it
  const toFolder = () => {
    const { from, depth } = history.location.state || {};
    if (from) history.go(-depth); else onSelect(file.parent);
  };
  const onCrumb = (node) => { if (node.id === file.from?.id) toFolder(); else onSelect(node); };

  // Mac and iPad: a notebook Mike may write in is read and written on one screen; ?edit=1 opens it with
  // the pen picked
  if (unified) {
    if (resume === undefined) return <div className="ink-ed" aria-busy="true" />;  // where was he? (≤ 2 s)
    return (
      <InkEditor {...editorProps} page={loaded || fromUrl.current ? page : resume || 1} unified pen={editing} onInfo={onInfo} onBack={toFolder}
        onTool={(reading) => { if (reading && editParam(history.location.search)) setEditing(false); }}
        onDownload={(kind) => (kind === "pdf" ? onDownloadPdf() : onDownloadRmdoc())}
        tags={docTags && <TagPanel page={page} docTagList={docTagList} pageTags={pageTags} pageId={pageId} tagged={tagged}
          editTags={editTags} busy={busy} suggest={suggest} goTo={goTo} />} />
    );
  }

  // phones and iPads: the full-screen reader (page only; a tap shows the bars)
  if (touchReader && file) {
    return (
      <>
      <MobileReader file={file} page={shown} pages={pages} loaded={loaded} goTo={goTo}
        documentProps={{ file: pdfFile, onLoadSuccess, onLoadError, options }}
        offline={offline} onDrawn={onDrawn}
        onPeekPages={(n) => { if (!loaded) setPages(n); }}
        onWrite={writable ? () => setEditing(true) : null}
        onBack={toFolder}
        docTagList={docTagList} pageTags={pageTags} pageId={pageId} tagged={tagged}
        editTags={editTags} busy={busy} suggest={suggest}
        onDownloadPdf={onDownloadPdf} onDownloadRmdoc={onDownloadRmdoc} />
      {editing && <InkEditor {...editorProps} onClose={onEditClose} />}
      </>
    );
  }

  return (
    <>
      <Navbar style={{ marginLeft: '-12px' }}>
        { file && (<div className="breadcrumbs"><NameTag node={file} onSelect={onCrumb} /></div>) }
      </Navbar>

      <Navbar>
        {pages > 1 && (
          <div>
            <ButtonGroup aria-label="Basic example">
              <Button size="sm" variant="outline-secondary" aria-label="Previous page" onClick={onPrev}><FaChevronLeft /></Button>
              <Button size="sm" variant="outline-secondary" aria-label="Next page" onClick={onNext}><FaChevronRight /></Button>
            </ButtonGroup>
            <span style={{ margin: '0 10px', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              Page:
              <input type="number" inputMode="numeric" min={1} max={pages} aria-label="Page number"
                value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onDraftKey} onBlur={commitDraft}
                onFocus={(e) => e.target.select()}
                style={{ width: `${String(pages).length + 3}ch`, textAlign: 'center', background: 'transparent',
                  color: 'inherit', border: '1px solid var(--bs-border-color, #555)', borderRadius: '4px', padding: '1px 2px' }} />
              of {pages}
            </span>
          </div>
        )}
        <div style={{ flex: 1 }}></div>

        <Dropdown align="end">
          <Dropdown.Toggle size="sm" variant="secondary">
            <AiOutlineDownload />
          </Dropdown.Toggle>
          <Dropdown.Menu>
            <Dropdown.Item onClick={onDownloadPdf}>Download PDF</Dropdown.Item>
            <Dropdown.Item onClick={onDownloadRmdoc}>Download .rmdoc</Dropdown.Item>
          </Dropdown.Menu>
        </Dropdown>

      </Navbar>

      {docTags && (
        <div className="doc-tags" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '12px', marginBottom: '8px' }}>
          <datalist id="doc-tag-suggestions">{suggest.map((t) => <option key={t} value={t} />)}</datalist>
          <TagRow label="Document" tags={docTagList} busy={busy} listId="doc-tag-suggestions"
            onAdd={(t) => editTags({ add: [t] })} onRemove={(t) => editTags({ remove: [t] })} />
          {pageTags && <TagRow label={`Page ${page}`} tags={pageTags} busy={busy} listId="doc-tag-suggestions" bg="info" text="dark"
            onAdd={(t) => editTags({ pageId, add: [t] })} onRemove={(t) => editTags({ pageId, remove: [t] })} />}
          {tagged.length > 0 && (
            <Dropdown style={{ marginLeft: 'auto' }}>
              <Dropdown.Toggle size="sm" variant="outline-secondary">
                Tagged pages ({tagged.length})
              </Dropdown.Toggle>
              <Dropdown.Menu>
                {tagged.map((p) => (
                  <Dropdown.Item key={p.page} active={p.page === page} onClick={() => goTo(p.page)}>
                    Page {p.page}: {p.tags.join(", ")}
                  </Dropdown.Item>
                ))}
              </Dropdown.Menu>
            </Dropdown>
          )}
        </div>
      )}

      {file && (
        <div ref={parent} style={{height: isMobile ? "auto" : "95%"}} data-testid="page-area"
          onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}>
		  <Document file={pdfFile} onLoadSuccess={onLoadSuccess} onLoadError={onLoadError} options={options}
            {...Object.fromEntries(["loading", "noData", "error"].map((k) => [k, <PagePeek key={k} docId={file.id} page={shown}
              style={isMobile ? { width: "100%" } : { height }} none={<div>{k === "error" || (k === "noData" && offline) ? "No connection home, and this page is not kept on this device yet." : "Loading…"}</div>} />]))}>
            {loaded && <Page pageNumber={page}
              {...(isMobile ? { width: width || undefined } : { height })}
              renderAnnotationLayer={false}
              renderTextLayer={false}
              onRenderSuccess={() => onDrawn(parent.current && parent.current.querySelector(".react-pdf__Page canvas"))}
            />}
          </Document>
        </div>
      )}
    </>
  );
}
