package ui

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"testing"

	"github.com/ddvk/rmfakecloud/internal/testkit/tablet"
)

func hexSum(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

func TestSavePageAPI(t *testing.T) {
	a := newAOAPI(t)
	tok := "Bearer " + apiToken
	ft := tablet.New(t, a.storage, "mike")
	if err := ft.Load(); err != nil {
		t.Fatal(err)
	}
	ft.Notebook("nb1", "Daily", a.inbox)
	old := []byte("reMarkable .lines file, version=6          mike")
	if err := ft.SetPage("nb1", "p1", old); err != nil {
		t.Fatal(err)
	}
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	ink := append(append([]byte{}, old...), " + ai"...)
	save := func(token string, body map[string]any) (int, map[string]any) {
		return a.do("POST", "/ui/api/automation/pages/save", token, body)
	}
	body := func(doc, page, base string, rm []byte) map[string]any {
		// []byte marshals as standard base64, as the spec says
		return map[string]any{"doc_id": doc, "page_id": page, "base_hash": base, "rm": rm}
	}

	if code, _ := save("", body("nb1", "p1", hexSum(old), ink)); code != http.StatusUnauthorized {
		t.Fatalf("anonymous: %d", code)
	}
	for name, c := range map[string]struct {
		b    map[string]any
		want int
	}{
		"no base":     {map[string]any{"doc_id": "nb1", "page_id": "p1", "rm": ink}, http.StatusBadRequest},
		"bad base64":  {map[string]any{"doc_id": "nb1", "page_id": "p1", "base_hash": hexSum(old), "rm": "!!"}, http.StatusBadRequest},
		"not rm":      {body("nb1", "p1", hexSum(old), []byte("hello")), http.StatusBadRequest},
		"missing doc": {body("nope", "p1", hexSum(old), ink), http.StatusNotFound},
		"missing pg":  {body("nb1", "p9", hexSum(old), ink), http.StatusNotFound},
		"stale base":  {body("nb1", "p1", hexSum([]byte("x")), ink), http.StatusConflict},
	} {
		if code, out := save(tok, c.b); code != c.want {
			t.Errorf("%s: %d %v, want %d", name, code, out, c.want)
		}
	}
	if got := ft.ServerBlob("nb1", "nb1/p1.rm"); !bytes.Equal(got, old) {
		t.Fatalf("refused requests changed the page: %q", got)
	}

	code, out := save(tok, body("nb1", "p1", hexSum(old), ink))
	if code != http.StatusOK || out["hash"] != hexSum(ink) {
		t.Fatalf("save: %d %v", code, out)
	}
	if got := ft.ServerBlob("nb1", "nb1/p1.rm"); !bytes.Equal(got, ink) {
		t.Fatalf("server page = %q", got)
	}
	// a device downloading the tree gets the new page (fake Pull reads metadata only)
	dev := tablet.New(t, a.storage, "mike")
	if err := dev.Load(); err != nil {
		t.Fatal(err)
	}
	if got := dev.Docs["nb1"].RM["p1"]; !bytes.Equal(got, ink) {
		t.Fatalf("tablet page after pull = %q", got)
	}
}

func TestAppendPageAPI(t *testing.T) {
	a := newAOAPI(t)
	tok := "Bearer " + apiToken
	ft := tablet.New(t, a.storage, "mike")
	if err := ft.Load(); err != nil {
		t.Fatal(err)
	}
	ft.Notebook("nb1", "Daily", a.inbox)
	if err := ft.SetPage("nb1", "p1", []byte("reMarkable .lines file, version=6          yesterday")); err != nil {
		t.Fatal(err)
	}
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	page := []byte("reMarkable .lines file, version=6          today")
	add := func(token string, body map[string]any) (int, map[string]any) {
		return a.do("POST", "/ui/api/automation/pages/append", token, body)
	}
	body := func(doc, after, id string, rm []byte) map[string]any {
		return map[string]any{"doc_id": doc, "after_page_id": after, "page_id": id, "rm": rm}
	}
	if code, _ := add("", body("nb1", "p1", "p2", page)); code != http.StatusUnauthorized {
		t.Fatalf("anonymous: %d", code)
	}
	for name, c := range map[string]struct {
		b    map[string]any
		want int
	}{
		"no after":    {map[string]any{"doc_id": "nb1", "page_id": "p2", "rm": page}, http.StatusBadRequest},
		"not rm":      {body("nb1", "p1", "p2", []byte("hello")), http.StatusBadRequest},
		"missing doc": {body("nope", "p1", "p2", page), http.StatusNotFound},
		"stale last":  {body("nb1", "p0", "p2", page), http.StatusConflict},
		"taken id":    {body("nb1", "p1", "p1", page), http.StatusConflict},
	} {
		if code, out := add(tok, c.b); code != c.want {
			t.Errorf("%s: %d %v, want %d", name, code, out, c.want)
		}
	}
	code, out := add(tok, body("nb1", "p1", "p2", page))
	if code != http.StatusOK || out["hash"] != hexSum(page) || out["page_id"] != "p2" {
		t.Fatalf("append: %d %v", code, out)
	}
	dev := tablet.New(t, a.storage, "mike")
	if err := dev.Load(); err != nil {
		t.Fatal(err)
	}
	if got := dev.Docs["nb1"].RM["p2"]; !bytes.Equal(got, page) {
		t.Fatalf("tablet page after pull = %q", got)
	}
}

func TestFirstInkAPI(t *testing.T) {
	a := newAOAPI(t)
	tok := "Bearer " + apiToken
	ft := tablet.New(t, a.storage, "mike")
	if err := ft.Load(); err != nil {
		t.Fatal(err)
	}
	old := []byte("reMarkable .lines file, version=6          mike")
	ink := []byte("reMarkable .lines file, version=6          web")
	ft.PDFv1("pdf1", "Paper", a.inbox, []string{"p1", "p2"}).RM = map[string][]byte{"p1": old}
	ft.Notebook("nb1", "Daily", a.inbox)
	if err := ft.SetPage("nb1", "p1", old); err != nil {
		t.Fatal(err)
	}
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	const path = "/ui/api/automation/pages/first-ink"
	body := func(doc, page string, extra ...any) map[string]any {
		m := map[string]any{"doc_id": doc, "page_id": page, "rm": ink}
		for i := 0; i < len(extra); i += 2 {
			m[extra[i].(string)] = extra[i+1]
		}
		return m
	}
	content := []byte(`{"fileType":"pdf","cPages":{"pages":[{"id":"n1","idx":{"timestamp":"1:2","value":"ba"}}]}}`)
	// a.doc is an upload the tablet never opened: the server's own .content
	base := hexSum(ft.ServerBlob(a.doc, a.doc+".content"))

	if code, _ := a.do("POST", path, "", body("pdf1", "p2")); code != http.StatusUnauthorized {
		t.Fatalf("anonymous: %d", code)
	}
	if code, _ := a.do("POST", path, a.token("old", false), body("pdf1", "p2")); code != http.StatusBadRequest {
		t.Fatalf("sync10: %d", code)
	}
	for name, c := range map[string]struct {
		b     map[string]any
		want  int
		error string
	}{
		"no rm":         {map[string]any{"doc_id": "pdf1", "page_id": "p2"}, 400, "body must be {doc_id, page_id, rm: base64, content?: base64, base_content_hash?}"},
		"bad base64":    {body("pdf1", "p2", "rm", "!!"), 400, "body must be {doc_id, page_id, rm: base64, content?: base64, base_content_hash?}"},
		"not rm":        {body("pdf1", "p2", "rm", []byte("hello")), 400, "not a reMarkable v6 .rm file"},
		"notebook":      {body("nb1", "p1"), 400, "document is not a PDF"},
		"no base":       {body(a.doc, "n1", "content", content), 400, "bad content: content and base_content_hash go together"},
		"no content":    {body(a.doc, "n1", "base_content_hash", base), 400, "bad content: content and base_content_hash go together"},
		"not json":      {body(a.doc, "n1", "content", []byte("x"), "base_content_hash", base), 400, "bad content: not JSON"},
		"not pdf":       {body(a.doc, "n1", "content", []byte("{}"), "base_content_hash", base), 400, "bad content: fileType is not pdf"},
		"not listed":    {body(a.doc, "n2", "content", content, "base_content_hash", base), 400, "bad content: page_id is not a live page of its page list"},
		"missing doc":   {body("nope", "p2"), 404, "document vanished"},
		"missing page":  {body("pdf1", "p9"), 404, "page not found"},
		"has ink":       {body("pdf1", "p1"), 409, "page changed since it was read"},
		"stale content": {body(a.doc, "n1", "content", content, "base_content_hash", hexSum(old)), 409, "document content changed since it was read"},
		"has page list": {body("pdf1", "n1", "content", content, "base_content_hash", hexSum(ft.ServerBlob("pdf1", "pdf1.content"))), 409, "document already has a page list"},
		"too big":       {body("pdf1", "p2", "rm", make([]byte, 25<<20)), 413, "body too large"},
	} {
		if code, out := a.do("POST", path, tok, c.b); code != c.want || out["error"] != c.error {
			t.Errorf("%s: %d %v, want %d %q", name, code, out, c.want, c.error)
		}
	}
	for i := 0; i < 2; i++ { // the second is a retry
		if code, out := a.do("POST", path, tok, body("pdf1", "p2")); code != http.StatusOK || out["hash"] != hexSum(ink) || len(out) != 1 {
			t.Fatalf("first ink: %d %v", code, out)
		}
		code, out := a.do("POST", path, tok, body(a.doc, "n1", "content", content, "base_content_hash", base))
		if code != http.StatusOK || out["hash"] != hexSum(ink) {
			t.Fatalf("with content: %d %v", code, out)
		}
	}
	dev := tablet.New(t, a.storage, "mike")
	if err := dev.Load(); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(dev.Docs["pdf1"].RM["p2"], ink) || !bytes.Equal(dev.Docs["pdf1"].RM["p1"], old) ||
		!bytes.Equal(dev.Docs[a.doc].RM["n1"], ink) || !bytes.Equal(ft.ServerBlob(a.doc, a.doc+".content"), content) {
		t.Fatal("the tablet does not get the ink")
	}
}
