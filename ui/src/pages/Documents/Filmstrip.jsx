import { useEffect, useRef, useState, memo } from "react";
import { Page } from "react-pdf";

const THUMB_W = 46;
const THUMB_H = Math.round(THUMB_W * 1872 / 1404);
const CUR_W = 58;
const CUR_H = Math.round(CUR_W * 1872 / 1404);
const GAP = 8;

// Thumb one page of the strip; its picture is drawn only once it scrolls into
// view (each costs that page's bytes), and kept after that.
const Thumb = memo(function Thumb({ n, current, tagged, root, onPick }) {
  const el = useRef(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !root) return;
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); }
    }, { root, rootMargin: "0px 60px" });
    io.observe(el.current);
    return () => io.disconnect();
  }, [seen, root]);
  const w = current ? CUR_W : THUMB_W, h = current ? CUR_H : THUMB_H;
  return (
    <button ref={el} type="button" data-thumb={n} aria-label={`Page ${n}${tagged ? ", tagged" : ""}`}
      aria-current={current ? "page" : undefined} onClick={() => onPick(n)}
      style={{ flex: "none", display: "flex", flexDirection: "column", alignItems: "center", gap: 4, padding: 0,
        border: 0, background: "transparent", color: current ? "#f8f9fa" : "#adb5bd", alignSelf: "flex-end" }}>
      <span style={{ position: "relative", width: w, height: h, background: "#fff", borderRadius: 3, overflow: "hidden",
        outline: current ? "2px solid #0dcaf0" : "1px solid #495057", outlineOffset: current ? 1 : 0 }}>
        {seen && <Page pageNumber={n} width={w} loading="" renderAnnotationLayer={false} renderTextLayer={false} />}
        {tagged && <span aria-hidden="true" style={{ position: "absolute", right: 3, top: 3, width: 8, height: 8, borderRadius: 4, background: "#0dcaf0" }} />}
      </span>
      <span style={{ fontSize: 12, fontWeight: current ? 700 : 400 }}>{n}</span>
    </button>
  );
});

// Filmstrip every page as a thumbnail in a horizontal strip, the current one
// centred. Scrolling the strip loads nothing but the thumbnails that come into
// view; a tap opens that page. Must sit inside react-pdf's <Document>.
export default function Filmstrip({ page, pages, tagged, onPick }) {
  const strip = useRef(null);
  const [root, setRoot] = useState(null);
  useEffect(() => { setRoot(strip.current); }, []);
  // keep the current page centred when it changes
  useEffect(() => {
    const s = strip.current;
    const b = s && s.querySelector(`[data-thumb="${page}"]`);
    if (!b) return;
    s.scrollTo({ left: b.offsetLeft - s.clientWidth / 2 + b.offsetWidth / 2, behavior: "auto" });
  }, [page, root]);
  const tags = new Set(tagged.map((p) => p.page));
  const items = [];
  for (let n = 1; n <= pages; n++) {
    items.push(<Thumb key={n} n={n} current={n === page} tagged={tags.has(n)} root={root} onPick={onPick} />);
  }
  return (
    <div ref={strip} data-testid="filmstrip"
      style={{ display: "flex", gap: GAP, overflowX: "auto", padding: "4px 12px 6px", scrollbarWidth: "none", minHeight: CUR_H + 26 }}>
      {items}
    </div>
  );
}
