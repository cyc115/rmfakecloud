import { useState } from "react";
import { Badge, CloseButton } from "react-bootstrap";

// TagRow one editable row of tags: chips with a remove button and a "+ tag"
// field. listId names a <datalist> of suggestions.
//
// A typed tag is added on Enter, on the phone keyboard's Go/Done key (the
// field is a form, so the IME action submits it even when no Enter keydown
// arrives), with the Add button, or when the field loses focus (tapping the
// sheet's Done, or anywhere else). Escape clears the draft.
export default function TagRow({ label, tags, onAdd, onRemove, listId, busy, bg = "secondary", text }) {
  const [draft, setDraft] = useState("");
  const submit = () => {
    const t = draft.trim();
    setDraft("");
    if (t) onAdd(t);
  };
  return (
    <span className="tag-row" style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
      <span className="text-secondary">{label}:</span>
      {tags.map((t) => (
        <Badge key={t} bg={bg} text={text} style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
          {t}
          <CloseButton aria-label={`Remove tag ${t}`} disabled={busy} onClick={() => onRemove(t)}
            style={{ fontSize: "0.5rem", padding: "2px" }} variant={bg === "info" ? undefined : "white"} />
        </Badge>
      ))}
      <form style={{ display: "inline-flex", alignItems: "center", gap: "4px", margin: 0 }}
        onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <input type="text" list={listId} placeholder="+ tag" aria-label={`Add a tag to ${label.toLowerCase()}`}
          enterKeyHint="done" autoCapitalize="none" autoCorrect="off"
          value={draft} disabled={busy} onChange={(e) => setDraft(e.target.value)}
          onBlur={submit}
          onKeyDown={(e) => { if (e.key === "Escape") setDraft(""); }}
          style={{ width: "8em", background: "transparent", color: "inherit", fontSize: "0.85em",
            border: "1px solid var(--bs-border-color, #555)", borderRadius: "4px", padding: "1px 4px" }} />
        {draft.trim() && (
          // onMouseDown keeps focus in the field, so the click adds once (not blur + click)
          <button type="submit" aria-label={`Add tag to ${label.toLowerCase()}`} onMouseDown={(e) => e.preventDefault()}
            style={{ fontSize: "0.85em", border: 0, borderRadius: "4px", padding: "1px 8px",
              background: "var(--bs-primary, #0d6efd)", color: "#fff" }}>Add</button>
        )}
      </form>
    </span>
  );
}
