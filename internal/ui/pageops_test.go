package ui

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/ddvk/rmfakecloud/internal/autoorganize"
	"github.com/ddvk/rmfakecloud/internal/testkit/tablet"
)

func TestPageInsertRemoveRestoreAPI(t *testing.T) {
	a := newAOAPI(t)
	tok := "Bearer " + apiToken
	ft := tablet.New(t, a.storage, "mike")
	if err := ft.Load(); err != nil {
		t.Fatal(err)
	}
	ft.Notebook("nb1", "inbox", a.inbox)
	blank := []byte("reMarkable .lines file, version=6          ")
	for _, p := range []string{"p1", "p2"} {
		if err := ft.SetPage("nb1", p, append(append([]byte{}, blank...), p...)); err != nil {
			t.Fatal(err)
		}
	}
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	order := func() string {
		raw, _ := jsonOf(ft.ServerContent("nb1"))
		return strings.Join(autoorganize.ParseContent(raw).PageOrder, ",")
	}
	ins := func(body map[string]any) (int, map[string]any) {
		return a.do("POST", "/ui/api/automation/pages/insert", tok, body)
	}
	if code, _ := a.do("POST", "/ui/api/automation/pages/insert", "", map[string]any{}); code != http.StatusUnauthorized {
		t.Fatalf("anonymous: %d", code)
	}
	for name, c := range map[string]struct {
		b    map[string]any
		want int
	}{
		"no neighbour":   {map[string]any{"doc_id": "nb1", "page_id": "n", "rm": blank}, http.StatusBadRequest},
		"not rm":         {map[string]any{"doc_id": "nb1", "after_page_id": "p1", "before_page_id": "p2", "page_id": "n", "rm": []byte("x")}, http.StatusBadRequest},
		"missing doc":    {map[string]any{"doc_id": "nope", "after_page_id": "p1", "page_id": "n", "rm": blank}, http.StatusNotFound},
		"not neighbours": {map[string]any{"doc_id": "nb1", "after_page_id": "p2", "before_page_id": "p1", "page_id": "n", "rm": blank}, http.StatusConflict},
	} {
		if code, out := ins(c.b); code != c.want {
			t.Errorf("%s: %d %v, want %d", name, code, out, c.want)
		}
	}
	code, out := ins(map[string]any{"doc_id": "nb1", "after_page_id": "p1", "before_page_id": "p2", "page_id": "n", "rm": blank})
	if code != http.StatusOK || out["page_id"] != "n" || out["hash"] != hexSum(blank) || order() != "p1,n,p2" {
		t.Fatalf("insert: %d %v %s", code, out, order())
	}
	rm := func(path, page string) (int, map[string]any) {
		return a.do("POST", "/ui/api/automation/pages/"+path, tok, map[string]any{"doc_id": "nb1", "page_id": page})
	}
	if code, out := rm("remove", "p1"); code != http.StatusOK || out["removed"] != true || order() != "n,p2" {
		t.Fatalf("remove: %d %v %s", code, out, order())
	}
	if code, _ := rm("remove", "p1"); code != http.StatusNotFound {
		t.Fatalf("remove twice: %d", code)
	}
	rm("remove", "n")
	if code, _ := rm("remove", "p2"); code != http.StatusConflict {
		t.Fatalf("last page: %d", code)
	}
	if code, out := rm("restore", "p1"); code != http.StatusOK || out["removed"] != false || order() != "p1,p2" {
		t.Fatalf("restore: %d %v %s", code, out, order())
	}
}

func jsonOf(v any) ([]byte, error) { return json.Marshal(v) }
