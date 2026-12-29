import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import constants from "../../common/constants";
import { mountInkEditor } from "./inkCanvas";
import "./inkCanvas.css";

// InkEditor the notebook page Mike can write on, over the whole screen, opened on page `page`.
// unified: the one-screen reader and editor of the Mac and iPad (pen: open with a pen picked; `tags`
// goes in its bar; onBack: ‹ to the folder); else the phone's editor over its reader.
// loadPdf(): a promise of the document's PDF (pdf.js), whose page shows until the strokes land; asked for
// when a page needs it, again after pages were added or removed. pdfDoc: it is a PDF, loadBase(n, hash) its page n without strokes. onPage(n): the page turned; onInfo({pages});
// onPanel(open): Removed pages or Version history opened or closed; onTool(reading); onClose(changed): the phone's Done; onReady(editor): go(n) turns the page.
export default function InkEditor({ file, page, title, path, unified, pen, tags, loadPdf, pdfDoc, loadBase, ...on }) {
  const root = useRef(null);
  const cb = useRef(on);
  cb.current = on;
  const [slot, setSlot] = useState(null);
  useEffect(() => {
    const api = constants.ROOT_URL;
    const tell = (name) => (...a) => cb.current[name] && cb.current[name](...a);
    // an element per mount: React must not find the editor's own DOM in its div
    const el = document.createElement("div");
    root.current.append(el);
    const ed = mountInkEditor(el, {
      docId: file.id, page, api, title, path, unified, pen, pdfDoc, loadBase,
      thumb: (k) => `${api}/edit/docs/${encodeURIComponent(file.id)}/thumbs/${k}`,
      pdf: loadPdf,
      onPage: tell("onPage"), onInfo: tell("onInfo"), onTool: tell("onTool"),
      onClose: tell("onClose"), onBack: tell("onBack"), onDownload: tell("onDownload"), onPanel: tell("onPanel"),
    });
    setSlot(ed.slots.tags);
    tell("onReady")(ed);
    return () => { tell("onReady")(null); ed.leave(); el.remove(); };
    // mounted once per document; page changes come from inside the editor
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.id]);
  // the app behind must not scroll
  useEffect(() => {
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = old; };
  }, []);
  return <><div ref={root} data-testid="ink-editor" />{slot && tags && createPortal(tags, slot)}</>;
}
