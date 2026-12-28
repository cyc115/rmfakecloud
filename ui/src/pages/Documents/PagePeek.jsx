import { useEffect, useState } from "react";
import { cacheGet, cachePut, imgKey } from "../../common/pageCache";

// the picture shown last, so that the next PagePeek of that page has it at once
let last = { key: "", v: null };

// PagePeek the page as this browser last drew it, shown until the real one is
// drawn (pdf.js needs several round trips first) and when there is no
// connection. Nothing while it looks or when there is no copy; `none` then.
export default function PagePeek({ docId, page, none = null, onPages, style }) {
  const [src, setSrc] = useState(() => (last.key === imgKey(docId, page) ? URL.createObjectURL(last.v.blob) : undefined));
  useEffect(() => {
    let live = true, url = null;
    if (last.key !== imgKey(docId, page)) setSrc(undefined);
    cacheGet(imgKey(docId, page)).then((v) => {
      if (!live) return;
      if (!v || !v.blob) { setSrc(null); return; }
      last = { key: imgKey(docId, page), v };
      url = URL.createObjectURL(v.blob);
      setSrc(url);
      if (onPages && v.pages) onPages(v.pages);
    });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, page]);
  if (!src) return src === null ? none : null;
  return <img src={src} alt="" data-testid="page-peek" draggable={false} style={{ display: "block", background: "#fff", ...style }} />;
}

// keepPeek stores the page just drawn on `canvas` for the next visit, when the browser has a moment
export function keepPeek(docId, page, pages, canvas) {
  if (!canvas || !canvas.width) return;
  const later = window.requestIdleCallback ? (f) => window.requestIdleCallback(f, { timeout: 1000 }) : (f) => setTimeout(f, 300);
  later(() => {
    if (!canvas.width) return;  // react-pdf empties the canvas of a page that went away
    canvas.toBlob((blob) => { if (blob) cachePut(imgKey(docId, page), { blob, pages }); }, "image/webp", 0.8);
  });
}
