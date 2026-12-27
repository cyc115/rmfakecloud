import { useEffect, useRef, useState } from "react";
import TagRow from "./TagRow";

// TagPanel the Tags button in the one-screen reader's bar and the panel under it: the document's
// tags, the page's tags, and the pages that carry a tag (a tap opens one).
export default function TagPanel({ page, docTagList, pageTags, pageId, tagged, editTags, busy, suggest, goTo }) {
  const [at, setAt] = useState(null);  // where the panel hangs, null = closed
  const btn = useRef(null);
  const count = docTagList.length + (pageTags ? pageTags.length : 0);
  const toggle = () => {
    if (at) { setAt(null); return; }
    const r = btn.current.getBoundingClientRect();
    setAt({ top: r.bottom + 8, right: Math.max(8, window.innerWidth - r.right - 60) });
  };
  useEffect(() => {
    if (!at) return undefined;
    const close = () => setAt(null);
    // before the editor's own Escape (which goes back to reading)
    const key = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", close);
    return () => { document.removeEventListener("keydown", key, true); window.removeEventListener("resize", close); };
  }, [at]);
  return (
    <>
      <button ref={btn} type="button" className="ie-tagbtn" aria-label="Tags" aria-expanded={!!at} title="Tags of this notebook and page" onClick={toggle}>
        <span className="ie-taglab">Tags</span><span className="ie-tagicon">#</span>{count > 0 && <span>{count}</span>}
      </button>
      {at && <div className="ie-tagscrim" onClick={() => setAt(null)} />}
      {at && (
        <div className="ie-tagpop" role="dialog" aria-label="Tags" data-testid="tag-panel" style={at}>
          <datalist id="editor-tag-suggestions">{suggest.map((t) => <option key={t} value={t} />)}</datalist>
          <TagRow label="Document" tags={docTagList} busy={busy} listId="editor-tag-suggestions"
            onAdd={(t) => editTags({ add: [t] })} onRemove={(t) => editTags({ remove: [t] })} />
          {pageTags && <TagRow label={`Page ${page}`} tags={pageTags} busy={busy} listId="editor-tag-suggestions" bg="info" text="dark"
            onAdd={(t) => editTags({ pageId, add: [t] })} onRemove={(t) => editTags({ pageId, remove: [t] })} />}
          {tagged.length > 0 && (
            <div className="ie-tagged">
              {tagged.map((p) => (
                <button key={p.page} type="button" className={p.page === page ? "on" : ""} onClick={() => { goTo(p.page); setAt(null); }}>
                  Page {p.page}: {p.tags.join(", ")}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}
