import { readingPercent, readingState } from "./fileOps";

// DocFacts the line under a document's name: how far it was read, and its tags
export default function DocFacts({ item }) {
  const state = readingState(item);
  if (!state && !item.tags?.length) return null;
  const percent = state === "reading" && readingPercent(item.reading);
  return (
    <span className="doc-facts">
      {state === "unread" && <span className="unread">Unread</span>}
      {state === "finished" && <span className="finished">✓ Finished</span>}
      {percent && (
        <span className="reading" title={`Page ${item.reading.page} of ${item.reading.pages}`}>
          <i aria-hidden="true"><b style={{ width: `${percent}%` }} /></i>{percent}%
        </span>
      )}
      {(item.tags || []).map((t) => <span key={t} className="tag">#{t}</span>)}
    </span>
  );
}
