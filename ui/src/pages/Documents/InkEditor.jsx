import { useEffect, useRef } from "react";
import constants from "../../common/constants";
import { mountInkEditor } from "./inkCanvas";
import "./inkCanvas.css";

// InkEditor the viewer's edit mode (rm Edit) over the whole screen, on page `page` of `file`.
// onPage(n): the editor turned the page; onClose(changed): Done (changed: something was saved).
export default function InkEditor({ file, page, onPage, onClose }) {
  const root = useRef(null);
  const cb = useRef({ onPage, onClose });
  cb.current = { onPage, onClose };
  useEffect(() => {
    const api = constants.ROOT_URL;
    const ed = mountInkEditor(root.current, {
      docId: file.id, page, api,
      thumb: (k) => `${api}/edit/docs/${encodeURIComponent(file.id)}/thumbs/${k}`,
      onPage: (n) => cb.current.onPage && cb.current.onPage(n),
      onClose: (changed) => cb.current.onClose && cb.current.onClose(changed),
    });
    return () => { ed.flush(); };
    // mounted once per document; page changes come from inside the editor
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.id]);
  // the app behind must not scroll
  useEffect(() => {
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = old; };
  }, []);
  return <div ref={root} data-testid="ink-editor" />;
}
