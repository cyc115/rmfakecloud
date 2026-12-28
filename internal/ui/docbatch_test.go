package ui

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/ddvk/rmfakecloud/internal/testkit/tablet"
)

func (a *aoAPI) exists(id string) bool {
	tree, err := a.storage.GetCachedTree("mike")
	if err != nil {
		a.t.Fatal(err)
	}
	_, err = tree.FindDoc(id)
	return err == nil
}

// trash the Trash of GET documents: item id -> trashedFrom ("?" when absent)
func (a *aoAPI) trash(tok string) map[string]string {
	a.t.Helper()
	code, body := a.do("GET", "/ui/api/documents", tok, nil)
	if code != http.StatusOK {
		a.t.Fatalf("list: %d", code)
	}
	out := map[string]string{}
	for _, e := range body["Trash"].([]any) {
		m := e.(map[string]any)
		out[m["id"].(string)] = "?"
		if from, ok := m["trashedFrom"].(string); ok {
			out[m["id"].(string)] = from
		}
	}
	return out
}

func TestMoveDocumentsToTrashAndBack(t *testing.T) {
	a := newAOAPI(t)
	tok := a.token("mike", true)
	doc2, err := a.storage.CreateBlobDocument("mike", "two.pdf", a.inbox, strings.NewReader("%PDF-1.4"))
	if err != nil {
		t.Fatal(err)
	}
	move := func(parent any, ids ...string) int {
		code, _ := a.do("POST", "/ui/api/documents/move", tok, map[string]any{"ids": ids, "parentId": parent})
		return code
	}
	if code := move("trash", a.doc, doc2.ID); code != http.StatusOK {
		t.Fatalf("trash: %d", code)
	}
	if got := a.trash(tok); len(got) != 2 || got[a.doc] != a.inbox || got[doc2.ID] != a.inbox {
		t.Fatalf("trash = %v, inbox %s", got, a.inbox)
	}
	// trashing it again keeps where it came from
	move("trash", a.doc)
	if got := a.trash(tok); got[a.doc] != a.inbox {
		t.Fatalf("after a second trash: %v", got)
	}
	if code := move(a.inbox, a.doc, doc2.ID); code != http.StatusOK || a.parent(a.doc) != a.inbox || a.parent(doc2.ID) != a.inbox {
		t.Fatalf("restore: %d", code)
	}
	// trashed on the tablet later: the old record must not come back
	if err := a.storage.UpdateBlobDocument("mike", a.doc, "", "trash"); err != nil {
		t.Fatal(err)
	}
	if got := a.trash(tok); got[a.doc] != "?" {
		t.Fatalf("stale trashedFrom: %v", got)
	}
	// the folder it came from is gone: unknown
	move("trash", doc2.ID)
	move("trash", a.inbox)
	if got := a.trash(tok); got[doc2.ID] != "?" || got[a.inbox] != "" {
		t.Fatalf("folder trashed too: %v", got)
	}
}

func TestMoveDocumentsIsAllOrNothing(t *testing.T) {
	a := newAOAPI(t)
	tok := a.token("mike", true)
	for name, body := range map[string]map[string]any{
		"unknown id":     {"ids": []string{a.doc, "nope"}, "parentId": a.news},
		"unknown folder": {"ids": []string{a.doc}, "parentId": "nope"},
		"into itself":    {"ids": []string{a.doc, a.news}, "parentId": a.news},
		"no parent":      {"ids": []string{a.doc}},
		"no ids":         {"ids": []string{}, "parentId": ""},
		"blank id":       {"ids": []string{""}, "parentId": ""},
	} {
		if code, _ := a.do("POST", "/ui/api/documents/move", tok, body); code != http.StatusBadRequest {
			t.Errorf("%s: %d", name, code)
		}
		if a.parent(a.doc) != a.inbox {
			t.Fatalf("%s moved the document", name)
		}
	}
	if code, _ := a.do("POST", "/ui/api/documents/move", "", map[string]any{"ids": []string{a.doc}, "parentId": ""}); code != http.StatusUnauthorized {
		t.Errorf("anonymous: %d", code)
	}
}

func TestDeleteGoesToTrashAndPurgeOnlyFromThere(t *testing.T) {
	a := newAOAPI(t)
	tok := a.token("mike", true)
	purge := func(token string, ids ...string) int {
		code, _ := a.do("POST", "/ui/api/documents/purge", token, map[string]any{"ids": ids})
		return code
	}
	if code := purge(tok, a.doc); code != http.StatusBadRequest || !a.exists(a.doc) {
		t.Fatalf("purged from a folder: %d", code)
	}
	// the web's DELETE trashes as well, here a folder with a document inside
	if code, body := a.do("DELETE", "/ui/api/documents/"+a.inbox, tok, nil); code != http.StatusOK || body["trashed"] != a.inbox {
		t.Fatalf("delete: %d %v", code, body)
	}
	if a.parent(a.inbox) != "trash" || a.parent(a.doc) != a.inbox {
		t.Fatal("delete did not move the folder to the Trash with its content")
	}
	if code := purge("Bearer "+apiToken, a.inbox); code != http.StatusForbidden || !a.exists(a.inbox) {
		t.Fatalf("the API token purged: %d", code)
	}
	if code := purge(tok, a.inbox, a.news); code != http.StatusBadRequest || !a.exists(a.inbox) {
		t.Fatalf("partly not in the Trash: %d", code)
	}
	if code := purge(tok, a.inbox); code != http.StatusOK {
		t.Fatalf("purge: %d", code)
	}
	if a.exists(a.inbox) || a.exists(a.doc) || !a.exists(a.news) {
		t.Fatal("purge must take the folder and its content, and nothing else")
	}
}

func TestEditTagsOfDocuments(t *testing.T) {
	a := newAOAPI(t)
	tok := a.token("mike", true)
	ft := tablet.New(t, a.storage, "mike")
	if err := ft.Load(); err != nil {
		t.Fatal(err)
	}
	ft.Notebook("nb1", "One", a.inbox)
	ft.Notebook("nb2", "Two", a.inbox)
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	do := func(body map[string]any) (int, string, map[string]any) {
		body["ids"] = []string{"nb1", "nb2", a.news, "nope"}
		code, out := a.do("POST", "/ui/api/documents/tags", tok, body)
		failed, _ := out["failed"].(map[string]any)
		return code, fmt.Sprint(out["docs"]), failed
	}
	if code, docs, failed := do(map[string]any{"add": []string{"Security"}}); code != 200 || docs != "map[nb1:[Security] nb2:[Security]]" || len(failed) != 2 {
		t.Fatalf("add: %d %s %v", code, docs, failed)
	}
	a.do("POST", "/ui/api/documents/nb2/tags", tok, map[string]any{"add": []string{"Q3"}})
	if code, docs, _ := do(map[string]any{}); code != 200 || docs != "map[nb1:[Security] nb2:[Security Q3]]" {
		t.Fatalf("read: %d %s", code, docs)
	}
	if code, docs, _ := do(map[string]any{"remove": []string{"security"}}); code != 200 || docs != "map[nb1:[] nb2:[Q3]]" {
		t.Fatalf("remove: %d %s", code, docs)
	}
	if code, _, _ := do(map[string]any{"add": []string{" "}}); code != 400 {
		t.Fatalf("blank: %d", code)
	}
}
