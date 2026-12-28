package ui

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func TestSavedFilters(t *testing.T) {
	a := newAOAPI(t)
	tok := a.token("mike", true)
	list := func(tok string) []any {
		t.Helper()
		code, body := a.do("GET", "/ui/api/filters", tok, nil)
		if code != http.StatusOK {
			t.Fatalf("list: %d", code)
		}
		return body["filters"].([]any)
	}
	save := func(name, folder, status string, tags ...string) (int, map[string]any) {
		return a.do("POST", "/ui/api/filters", tok, map[string]any{"name": name, "folderId": folder, "status": status, "tags": tags})
	}
	if got := list(tok); len(got) != 0 {
		t.Fatalf("new user: %v", got)
	}
	code, one := save(" To read ", a.inbox, "unread", "To-Do", "security")
	if code != http.StatusOK || one["name"] != "To read" || fmt.Sprint(one["tags"]) != "[security to do]" {
		t.Fatalf("save: %d %v", code, one)
	}
	save("Everywhere", "", "reading")
	// the same filter again, tags in another order: renamed, not doubled
	if _, again := save("Next", a.inbox, "unread", "security", "to do"); again["id"] != one["id"] {
		t.Errorf("doubled: %v", again)
	}
	if got := list(tok); len(got) != 2 || got[0].(map[string]any)["name"] != "Next" {
		t.Errorf("list: %v", got)
	}
	for _, bad := range [][]string{{"", "unread"}, {"x", "seen"}, {"x", ""}, {"x", "", " "}} {
		if code, _ := save(bad[0], "", bad[1], bad[2:]...); code != http.StatusBadRequest {
			t.Errorf("%q: %d", bad, code)
		}
	}
	id := one["id"].(string)
	if code, _ := a.do("DELETE", "/ui/api/filters/"+id, tok, nil); code != http.StatusNoContent {
		t.Errorf("delete: %d", code)
	}
	if code, _ := a.do("DELETE", "/ui/api/filters/"+id, tok, nil); code != http.StatusNotFound {
		t.Errorf("delete twice: %d", code)
	}
	if got := list(tok); len(got) != 1 {
		t.Errorf("after delete: %v", got)
	}
	// a broken file is reported and kept, not overwritten
	path := filepath.Join(a.cfg.DataDir, "users", "mike", savedFiltersFile)
	if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if code, _ := save("x", "", "unread"); code != http.StatusInternalServerError {
		t.Errorf("broken file: %d", code)
	}
	if b, _ := os.ReadFile(path); string(b) != "{" {
		t.Errorf("broken file overwritten: %s", b)
	}
}
