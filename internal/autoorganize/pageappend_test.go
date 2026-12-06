package autoorganize

import (
	"bytes"
	"encoding/json"
	"errors"
	"testing"
)

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestIdxAfter(t *testing.T) {
	for in, want := range map[string]string{"": "ba", "gb": "gc", "fz": "fzn", "gz": "gzn", "a9": "aa", "?": "?n"} {
		if got := idxAfter(in); got != want || got <= in {
			t.Errorf("idxAfter(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestAppendPage(t *testing.T) {
	ft, storage := newHarness(t, uid, true)
	ft.Notebook("nb", "Daily", "")
	for _, p := range []string{"p1", "p2"} {
		if err := ft.SetPage("nb", p, rmBytes(p)); err != nil {
			t.Fatal(err)
		}
	}
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	svc, n, _ := newService(t, storage)
	version := ft.ServerDoc("nb").Version
	page := rmBytes("today, written by the AI")

	if _, err := svc.AppendPage(uid, "nb", "p2", "new", []byte("junk")); !errors.Is(err, ErrNotRM) {
		t.Fatalf("not rm: %v", err)
	}
	if _, err := svc.AppendPage(uid, "missing", "p2", "new", page); !errors.Is(err, ErrVanished) {
		t.Fatalf("missing doc: %v", err)
	}
	if _, err := svc.AppendPage(uid, "nb", "p1", "new", page); !errors.Is(err, ErrPageChanged) {
		t.Fatalf("not the last page: %v", err)
	}
	if _, err := svc.AppendPage(uid, "nb", "p2", "p1", page); !errors.Is(err, ErrPageExists) {
		t.Fatalf("taken id: %v", err)
	}
	if n.count() != 0 {
		t.Fatalf("refused writes notified: %d", n.count())
	}

	hash, err := svc.AppendPage(uid, "nb", "p2", "new", page)
	if err != nil || hash != sha256Hex(page) {
		t.Fatalf("append: %q %v", hash, err)
	}
	if got := ft.ServerBlob("nb", "nb/new.rm"); !bytes.Equal(got, page) {
		t.Fatalf("server page = %q", got)
	}
	info := ParseContent(mustJSON(t, ft.ServerContent("nb")))
	if got := info.PageOrder; len(got) != 3 || got[2] != "new" {
		t.Fatalf("page order %v", got)
	}
	if c := ft.ServerContent("nb"); c["pageCount"] != float64(3) {
		t.Fatalf("pageCount %v", c["pageCount"])
	}
	if d := ft.ServerDoc("nb"); d.Version != version+1 {
		t.Fatalf("version %d, want %d", d.Version, version+1)
	}
	if n.count() != 1 {
		t.Fatalf("notify count %d", n.count())
	}
	// a retry after it landed is a no-op; the old last page is no longer last
	if h, err := svc.AppendPage(uid, "nb", "p2", "new", page); err != nil || h != hash || n.count() != 1 {
		t.Fatalf("retry: %q %v %d", h, err, n.count())
	}
	if _, err := svc.AppendPage(uid, "nb", "p2", "other", page); !errors.Is(err, ErrPageChanged) {
		t.Fatalf("stale last page: %v", err)
	}
	// the tablet, pulling everything, sees the page and can write on it
	if err := ft.Load(); err != nil {
		t.Fatal(err)
	}
	if got := ft.Docs["nb"].RM["new"]; !bytes.Equal(got, page) {
		t.Fatalf("tablet page after load = %q", got)
	}
	if _, err := svc.SavePage(uid, "nb", "new", hash, rmBytes("today + more")); err != nil {
		t.Fatalf("save on the appended page: %v", err)
	}
}

func TestAppendPageKeepsTemplateAndSkipsDeleted(t *testing.T) {
	raw := []byte(`{"cPages":{"pages":[` +
		`{"id":"a","idx":{"timestamp":"1:2","value":"ba"},"template":{"timestamp":"1:2","value":"P Lines small"}},` +
		`{"id":"z","idx":{"timestamp":"1:2","value":"bz"},"deleted":{"timestamp":"1:1","value":1}}` +
		`]},"pageCount":1,"other":{"keep":true}}`)
	out, err := patchContentAppendPage(raw, "a", "n", 1700000000000)
	if err != nil {
		t.Fatal(err)
	}
	info := ParseContent(out)
	if len(info.PageOrder) != 2 || info.PageOrder[1] != "n" {
		t.Fatalf("order %v", info.PageOrder)
	}
	s := string(out)
	for _, want := range []string{`"value":"bzn"`, `"value":"P Lines small"`, `"modifed":"1700000000000"`, `"pageCount":2`, `"other":{"keep":true}`} {
		if !bytes.Contains(out, []byte(want)) {
			t.Errorf("missing %s in %s", want, s)
		}
	}
	if _, err := patchContentAppendPage([]byte(`{"pages":["a"]}`), "a", "n", 1); !errors.Is(err, ErrNotNotebook) {
		t.Fatalf("v1 list: %v", err)
	}
}
