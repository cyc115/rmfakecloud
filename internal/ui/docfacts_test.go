package ui

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/ddvk/rmfakecloud/internal/testkit/tablet"
)

func TestListHasTagsAndReading(t *testing.T) {
	a := newAOAPI(t)
	tok := a.token("mike", true)
	ft := tablet.New(t, a.storage, "mike")
	if err := ft.Load(); err != nil {
		t.Fatal(err)
	}
	opened := time.Now().Add(-time.Hour)
	ft.PDF("new", "New", a.inbox, 10, 0, time.Time{})
	ft.PDF("nocount", "No count", a.inbox, 0, 0, time.Time{})
	ft.PDF("half", "Half", a.inbox, 10, 4, opened)
	ft.PDF("done", "Done", a.inbox, 10, 9, opened)
	ft.PDF("over", "Over", a.inbox, 10, 14, opened)
	ft.Notebook("nb", "Notes", a.inbox)
	if err := ft.TagDoc("half", "Security", opened); err != nil {
		t.Fatal(err)
	}
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	list := func() map[string]string {
		t.Helper()
		code, body := a.do("GET", "/ui/api/documents", tok, nil)
		if code != http.StatusOK {
			t.Fatalf("list: %d", code)
		}
		out := map[string]string{}
		for _, e := range body["Entries"].([]any) {
			kids, _ := e.(map[string]any)["children"].([]any)
			for _, k := range kids {
				m := k.(map[string]any)
				out[m["id"].(string)] = fmt.Sprint(m["tags"], m["reading"])
			}
		}
		return out
	}
	want := map[string]string{
		"new":     "<nil> map[page:0 pages:10]",
		"nocount": "<nil> map[page:0 pages:0]",
		"half":    "[Security] map[page:5 pages:10]",
		"done":    "<nil> map[page:10 pages:10]",
		"over":    "<nil> map[page:10 pages:10]",
		"nb":      "<nil> <nil>",
	}
	got := list()
	for id, w := range want {
		if got[id] != w {
			t.Errorf("%s = %s, want %s", id, got[id], w)
		}
	}
	// a page read in the web viewer later counts, and so does a tag set there (a new .content)
	if code, _ := a.do("PUT", "/ui/api/documents/half/position", tok, map[string]any{"page": 8}); code != http.StatusNoContent {
		t.Fatalf("position: %d", code)
	}
	a.do("PUT", "/ui/api/documents/nocount/position", tok, map[string]any{"page": 3, "pages": 12})
	if got := list()["nocount"]; got != "<nil> map[page:3 pages:12]" {
		t.Errorf("read only in the web viewer: %s", got)
	}
	a.do("POST", "/ui/api/documents/tags", tok, map[string]any{"ids": []string{"half"}, "add": []string{"Q3"}})
	if got := list()["half"]; got != "[Security Q3] map[page:8 pages:10]" {
		t.Errorf("after the web viewer: %s", got)
	}
}
