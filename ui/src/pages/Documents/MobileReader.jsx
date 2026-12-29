import { useEffect, useRef, useState } from "react";
import { Dropdown } from "react-bootstrap";
import { Document, Page } from "react-pdf";
import { FaChevronLeft, FaChevronRight, FaEllipsis, FaPen } from "react-icons/fa6";
import TagRow from "./TagRow";
import PageScrubber from "./PageScrubber";
import Filmstrip from "./Filmstrip";
import PagePeek from "./PagePeek";
import { swipeStep, TAP_SLOP_PX } from "./scrub";

// reMarkable pages are 1404 x 1872
const PAGE_RATIO = 1404 / 1872;
// the bars float over the page, so showing them never resizes or redraws it
const bar = { position: "absolute", left: 0, right: 0, zIndex: 2, background: "#212529", color: "#f8f9fa" };
const roundBtn = { width: 44, height: 44, border: 0, borderRadius: 22, background: "#343a40", color: "#f8f9fa",
  display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none" };

// bars hide by themselves this long after the last touch on them
export const HIDE_MS = 4000;

const NOT_KEPT = "No connection home, and this page is not kept on this device yet.";

// MobileReader the phone and iPad viewer: it opens on the page alone; a tap on
// it shows or hides the bars (top: back, title, page N/M, Write, tags, more;
// bottom: filmstrip and scrubber), which hide again HIDE_MS after the last
// touch on them. Swipe to page. Until the PDF is here, and with no connection
// (offline), it shows the page as this browser last drew it.
export default function MobileReader({ offline, onDrawn, onPeekPages, file, page, pages, loaded, goTo, documentProps, onBack,
  docTagList, pageTags, tagged, editTags, busy, suggest, pageId, onDownloadPdf, onDownloadRmdoc, onWrite }) {
  const [chrome, setChrome] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [menu, setMenu] = useState(false);
  const [poked, setPoked] = useState(0);
  const poke = () => setPoked((n) => n + 1);
  useEffect(() => {
    if (!chrome || sheet || menu) return undefined;
    const id = setTimeout(() => setChrome(false), HIDE_MS);
    return () => clearTimeout(id);
  }, [chrome, sheet, menu, poked]);
  // the page whose canvas is on screen (lags `page` while the next one draws)
  const [drawn, setDrawn] = useState(null);
  const box = useRef(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const ro = new ResizeObserver((e) => {
      const r = e[0].contentRect;
      setSize({ w: r.width, h: r.height });
    });
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, [loaded, offline]);
  // the reader covers the app: the page behind must not scroll
  useEffect(() => {
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = old; };
  }, []);
  const pageWidth = Math.floor(Math.min(size.w, size.h * PAGE_RATIO)) || undefined;

  // a swipe pages; a tap (no swipe) toggles the bars
  const touch = useRef(null);
  const swiped = useRef(false);
  const onTouchStart = (e) => {
    touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, fingers: e.touches.length };
  };
  const onTouchMove = (e) => {
    if (touch.current && e.touches.length > touch.current.fingers) touch.current.fingers = e.touches.length;
  };
  const onTouchEnd = (e) => {
    const t = touch.current;
    touch.current = null;
    if (!t) return;
    const c = e.changedTouches[0];
    const dx = c.clientX - t.x, dy = c.clientY - t.y;
    swiped.current = t.fingers > 1 || Math.abs(dx) >= TAP_SLOP_PX || Math.abs(dy) >= TAP_SLOP_PX;
    const step = swipeStep(dx, dy, t.fingers);
    if (step === 1 && page < pages) goTo(page + 1);
    else if (step === -1 && page > 1) goTo(page - 1);
  };
  const onTap = () => {
    if (swiped.current) { swiped.current = false; return; }
    setChrome((v) => !v);
    poke();
  };

  // A sideways swipe is the reader's, not the browser's to pan with. Chrome then counts it as a touch by Mike;
  // otherwise its Back button skips the pages turned by swipes alone (a link opened, no tap yet). Zoomed in,
  // the browser needs it to pan. (Not with CSS touch-action: after a flick that swallows the next tap.)
  const root = useRef(null);
  useEffect(() => {
    const el = root.current;
    const ours = (e) => {
      const t = touch.current;
      if (!t || t.fingers > 1 || !e.cancelable || (window.visualViewport?.scale || 1) > 1.01) return;
      if (!e.target.closest('[data-testid="page-area"], [data-testid="peek-area"]')) return;
      const c = e.touches[0];
      if (Math.abs(c.clientX - t.x) > Math.abs(c.clientY - t.y)) e.preventDefault();
    };
    el.addEventListener("touchmove", ours, { passive: false });  // React's own listener is passive
    return () => el.removeEventListener("touchmove", ours);
  }, []);

  // touches on the page, or on its saved picture
  const area = { onClick: onTap, onTouchStart, onTouchMove, onTouchEnd,
    style: { flex: 1, minHeight: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#adb5bd", overflow: "hidden" } };
  // as wide as the page will be: the reader covers the window
  const peekWidth = Math.floor(Math.min(window.innerWidth, window.innerHeight * PAGE_RATIO));
  const peek = (none) => (
    <div {...area} data-testid="peek-area">
      <div style={{ position: "relative", width: peekWidth, height: Math.round(peekWidth / PAGE_RATIO), overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <PagePeek docId={file.id} page={page} onPages={onPeekPages} style={{ position: "absolute", left: 0, top: 0, width: "100%" }} none={<span style={{ padding: 24, textAlign: "center" }}>{none}</span>} />
      </div>
    </div>
  );

  const name = file.data?.name || "";
  const folder = (file.from || file.parent)?.data?.name;
  const tagCount = docTagList.length + (pageTags ? pageTags.length : 0);

  return (
    <div ref={root} className="mobile-reader" data-testid="mobile-reader" data-page={page} data-pages={pages} data-bars={chrome ? "shown" : "hidden"}
      style={{ position: "fixed", inset: 0, zIndex: 1040, background: "#111315", overflow: "hidden", display: "flex", flexDirection: "column" }}>
      {chrome && (
        <div data-testid="reader-top" onPointerDown={poke} style={{ ...bar, top: 0, padding: "calc(8px + env(safe-area-inset-top, 0px)) calc(8px + env(safe-area-inset-right, 0px)) 8px calc(4px + env(safe-area-inset-left, 0px))", borderBottom: "1px solid #343a40", display: "flex", alignItems: "center", gap: 4 }}>
          <button type="button" aria-label="Back to folder" onClick={onBack}
            style={{ ...roundBtn, background: "transparent", fontSize: 20 }}><FaChevronLeft /></button>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 17, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{name}</div>
            <div data-testid="reader-page" style={{ fontSize: 13, color: "#adb5bd" }}>
              {folder ? `${folder} · ` : ""}Page {page} / {pages}
            </div>
          </div>
          {onWrite && (
            <button type="button" aria-label="Write on this page" onClick={onWrite}
              style={{ ...roundBtn, background: "#0d6efd" }}><FaPen /></button>
          )}
          <button type="button" aria-label="Tags" onClick={() => setSheet(true)}
            style={{ height: 36, padding: "0 12px", border: "1px solid #6c757d", borderRadius: 18, background: "transparent", color: "#f8f9fa", fontSize: 14 }}>
            Tags{tagCount ? ` ${tagCount}` : ""}
          </button>
          <Dropdown align="end" onToggle={(open) => { setMenu(open); poke(); }}>
            <Dropdown.Toggle as="button" type="button" aria-label="More" className="no-caret"
              style={{ ...roundBtn, background: "transparent" }}><FaEllipsis /></Dropdown.Toggle>
            <Dropdown.Menu>
              <Dropdown.Item onClick={onDownloadPdf}>Download PDF</Dropdown.Item>
              <Dropdown.Item onClick={onDownloadRmdoc}>Download .rmdoc</Dropdown.Item>
            </Dropdown.Menu>
          </Dropdown>
        </div>
      )}

      <Document {...documentProps} className="reader-doc" loading={peek("Loading…")}
        noData={peek(offline ? NOT_KEPT : "Loading…")} error={peek(NOT_KEPT)}>
        <div ref={box} data-testid="page-area" {...area}>
            {loaded && pageWidth && (
              // fixed-size frame: the layout never collapses while a page loads,
              // and the last drawn page stays underneath until the new one is drawn
              <div style={{ position: "relative", width: pageWidth, height: Math.round(pageWidth / PAGE_RATIO), background: "#fff" }}>
                {drawn !== page && drawn !== null && drawn >= 1 && drawn <= pages && (
                  <Page key={`p${drawn}`} pageNumber={drawn} width={pageWidth} loading=""
                    renderAnnotationLayer={false} renderTextLayer={false} className="reader-under" />
                )}
                {drawn !== page && <PagePeek docId={file.id} page={page} style={{ position: "absolute", left: 0, top: 0, width: "100%" }} />}
                <div style={{ position: "absolute", inset: 0 }} data-testid="page-now">
                  <Page key={`p${page}`} pageNumber={page} width={pageWidth} loading=""
                    onRenderSuccess={() => { setDrawn(page); onDrawn(box.current && box.current.querySelector('[data-testid="page-now"] canvas')); }}
                    renderAnnotationLayer={false} renderTextLayer={false} />
                </div>
              </div>
            )}
        </div>

        {chrome && loaded && (
          <div data-testid="reader-bottom" onPointerDown={poke} style={{ ...bar, bottom: 0, padding: "8px env(safe-area-inset-right, 0px) calc(10px + env(safe-area-inset-bottom, 0px)) env(safe-area-inset-left, 0px)", borderTop: "1px solid #343a40" }}>
            <Filmstrip page={page} pages={pages} tagged={tagged} onPick={goTo} />
            <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "0 14px", fontSize: 12, color: "#adb5bd" }}>
              <span>1</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <PageScrubber page={page} pages={pages} ticks={tagged.map((p) => p.page)} onCommit={goTo}
                  style={{ position: "relative", padding: "12px 8px", background: "transparent" }} />
              </div>
              <span>{pages}</span>
            </div>
          </div>
        )}
      </Document>
      {sheet && (
        <div data-testid="tag-sheet" style={{ position: "absolute", inset: 0, zIndex: 3, background: "rgba(0,0,0,.5)" }} onClick={() => setSheet(false)}>
          <div onClick={(e) => e.stopPropagation()}
            style={{ position: "absolute", left: 0, right: 0, bottom: 0, maxHeight: "70%", overflowY: "auto", background: "#212529",
              color: "#f8f9fa", borderRadius: "14px 14px 0 0", padding: "16px 16px calc(24px + env(safe-area-inset-bottom, 0px))", display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ display: "flex", alignItems: "center" }}>
              <strong style={{ flex: 1 }}>Tags</strong>
              <button type="button" onClick={() => setSheet(false)} style={{ ...roundBtn, width: "auto", padding: "0 14px", borderRadius: 8 }}>Done</button>
            </div>
            <datalist id="reader-tag-suggestions">{suggest.map((t) => <option key={t} value={t} />)}</datalist>
            <TagRow label="Document" tags={docTagList} busy={busy} listId="reader-tag-suggestions"
              onAdd={(t) => editTags({ add: [t] })} onRemove={(t) => editTags({ remove: [t] })} />
            {pageTags && <TagRow label={`Page ${page}`} tags={pageTags} busy={busy} listId="reader-tag-suggestions" bg="info" text="dark"
              onAdd={(t) => editTags({ pageId, add: [t] })} onRemove={(t) => editTags({ pageId, remove: [t] })} />}
            {tagged.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span className="text-secondary">Tagged pages</span>
                {tagged.map((p) => (
                  <button key={p.page} type="button" onClick={() => { goTo(p.page); setSheet(false); }}
                    style={{ textAlign: "left", minHeight: 44, border: 0, borderRadius: 8, padding: "0 12px",
                      background: p.page === page ? "#343a40" : "transparent", color: "#f8f9fa" }}>
                    Page {p.page}: {p.tags.join(", ")}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
