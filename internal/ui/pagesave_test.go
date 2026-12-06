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
