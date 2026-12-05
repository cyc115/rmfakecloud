import { useRef, useState } from "react";
import { scrubMove, pageFraction, TAP_SLOP_PX } from "./scrub";

// PageScrubber a horizontal bar to drag through a long document. While the
// finger drags, only a "page N / M" bubble moves; the page loads on release,
// so a shaky hand does not flip (and fetch) dozens of pages. A tap does
// nothing. Dragging with the finger well above the bar scrubs one page at a
// time. ticks: pages with tags, drawn as marks on the track.
export default function PageScrubber({ page, pages, ticks = [], onCommit, style }) {
  const track = useRef(null);
  const drag = useRef(null);
  const [cur, setCur] = useState(null); // fractional page while dragging
  const [fine, setFine] = useState(false);

  if (pages <= 1) return null;
  const shown = cur === null ? page : Math.round(cur);
  const frac = pageFraction(cur === null ? page : cur, pages);

  const onPointerDown = (e) => {
    const rect = track.current.getBoundingClientRect();
    drag.current = { x0: e.clientX, x: e.clientX, barY: rect.top + rect.height / 2, width: rect.width, cur: page, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.abs(e.clientX - d.x0) < TAP_SLOP_PX) return;
    d.moved = true;
    const away = e.clientY - d.barY;
    d.cur = scrubMove(d.cur, e.clientX - d.x, away, pages, d.width);
    d.x = e.clientX;
    setCur(d.cur);
    setFine(Math.abs(away) >= 48);
  };
  const end = (commit) => {
    const d = drag.current;
    drag.current = null;
    setCur(null);
    setFine(false);
    if (commit && d && d.moved) {
      const n = Math.round(d.cur);
      if (n !== page) onCommit(n);
    }
  };

  return (
    <div className="page-scrubber" data-testid="page-scrubber"
      onPointerDown={onPointerDown} onPointerMove={onPointerMove}
      onPointerUp={() => end(true)} onPointerCancel={() => end(false)}
      style={{ position: "sticky", bottom: 0, zIndex: 5, padding: "14px 18px 18px", touchAction: "none",
        background: "var(--bs-body-bg, #212529)", userSelect: "none", ...style }}>
      <div ref={track} style={{ position: "relative", height: 6, borderRadius: 3, background: "var(--bs-secondary-bg, #343a40)" }}>
        <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${frac * 100}%`, borderRadius: 3, background: "#6c757d" }} />
        {ticks.map((t) => (
          <div key={t} title={`Page ${t}`} style={{ position: "absolute", left: `calc(${pageFraction(t, pages) * 100}% - 1px)`,
            top: -5, width: 2, height: 16, background: "#0dcaf0", opacity: 0.8 }} />
        ))}
        <div style={{ position: "absolute", left: `calc(${frac * 100}% - 12px)`, top: -9, width: 24, height: 24, borderRadius: 12,
          background: "#f8f9fa", boxShadow: "0 1px 4px rgba(0,0,0,.5)" }} />
        {cur !== null && (
          <div data-testid="scrub-bubble" style={{ position: "absolute", left: `${frac * 100}%`, bottom: 26, transform: "translateX(-50%)",
            padding: "4px 10px", borderRadius: 6, background: "#f8f9fa", color: "#212529", fontWeight: 600, whiteSpace: "nowrap",
            boxShadow: "0 2px 8px rgba(0,0,0,.5)" }}>
            {shown} / {pages}{fine ? " · fine" : ""}
          </div>
        )}
      </div>
    </div>
  );
}
