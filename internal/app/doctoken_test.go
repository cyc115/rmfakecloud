package app

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// TestAutomationTokenDocumentsAPI the AUTOMATION_API_TOKEN works on the whole
// documents API (read and write) as AUTOMATION_API_USER, and its DELETE moves
// to the Trash instead of removing; the web login keeps the hard delete.
func TestAutomationTokenDocumentsAPI(t *testing.T) {
	a, storage := newTestApp(t)
	u, _ := storage.GetUser("mike")
	u.Sync15 = true
	if err := storage.UpdateUser(u); err != nil {
		t.Fatal(err)
	}
	const token = "agent-token-0123456789abcdef0123456789"
	a.cfg.AutomationAPIToken, a.cfg.AutomationAPIUser = token, "mike"
	doc, err := storage.CreateBlobDocument("mike", "paper.pdf", "", strings.NewReader("%PDF-1.4"))
	if err != nil {
		t.Fatal(err)
	}
	do := func(method, path, ctype string, body io.Reader) (int, []byte) {
		t.Helper()
		req := httptest.NewRequest(method, path, body)
		req.Header.Set("Authorization", "Bearer "+token)
		if ctype != "" {
			req.Header.Set("Content-Type", ctype)
		}
		w := httptest.NewRecorder()
		a.router.ServeHTTP(w, req)
		return w.Code, w.Body.Bytes()
	}
	jsonBody := func(s string) io.Reader { return bytes.NewBufferString(s) }
	type entry struct {
		ID       string  `json:"id"`
		Name     string  `json:"name"`
		Children []entry `json:"children"`
	}
	tree := func() (entries, trash []entry) {
		t.Helper()
		code, b := do(http.MethodGet, "/ui/api/documents", "", nil)
		var tr struct{ Entries, Trash []entry }
		if code != http.StatusOK || json.Unmarshal(b, &tr) != nil {
			t.Fatalf("documents: %d %s", code, b)
		}
		return tr.Entries, tr.Trash
	}

	if e, _ := tree(); len(e) != 1 || e[0].ID != doc.ID {
		t.Fatalf("tree: %+v", e)
	}
	// create a folder, move and rename the doc into it
	code, b := do(http.MethodPost, "/ui/api/folders", "application/json", jsonBody(`{"name":"Agent"}`))
	var folder struct{ ID string }
	if code != http.StatusOK || json.Unmarshal(b, &folder) != nil || folder.ID == "" {
		t.Fatalf("folders: %d %s", code, b)
	}
	if code, b := do(http.MethodPut, "/ui/api/documents", "application/json",
		jsonBody(`{"documentId":"`+doc.ID+`","parentId":"`+folder.ID+`","name":"renamed"}`)); code != http.StatusOK {
		t.Fatalf("move: %d %s", code, b)
	}
	e, _ := tree()
	if len(e) != 1 || e[0].ID != folder.ID || len(e[0].Children) != 1 || e[0].Children[0].Name != "renamed" {
		t.Fatalf("after move: %+v", e)
	}
	// upload
	var mp bytes.Buffer
	mw := multipart.NewWriter(&mp)
	fw, _ := mw.CreateFormFile("file", "upload.pdf")
	fw.Write([]byte("%PDF-1.4"))
	mw.WriteField("parent", folder.ID)
	mw.Close()
	if code, b := do(http.MethodPost, "/ui/api/documents/upload", mw.FormDataContentType(), &mp); code != http.StatusOK {
		t.Fatalf("upload: %d %s", code, b)
	}
	// tags read + write
	if code, b := do(http.MethodPost, "/ui/api/documents/"+doc.ID+"/tags", "application/json", jsonBody(`{"add":["agent"]}`)); code != http.StatusOK || !strings.Contains(string(b), `"agent"`) {
		t.Fatalf("edit tags: %d %s", code, b)
	}
	if code, b := do(http.MethodGet, "/ui/api/documents/"+doc.ID+"/tags", "", nil); code != http.StatusOK || !strings.Contains(string(b), `"agent"`) {
		t.Fatalf("tags: %d %s", code, b)
	}
	// export as rmdoc
	if code, b := do(http.MethodGet, "/ui/api/documents/"+doc.ID+"?type=rmdoc", "", nil); code != http.StatusOK || !bytes.HasPrefix(b, []byte("PK")) {
		t.Fatalf("export: %d %d bytes", code, len(b))
	}
	// DELETE with the token goes to the Trash
	code, b = do(http.MethodDelete, "/ui/api/documents/"+doc.ID, "", nil)
	if code != http.StatusOK || !strings.Contains(string(b), `"trashed"`) {
		t.Fatalf("delete: %d %s", code, b)
	}
	if _, trash := tree(); len(trash) != 1 || trash[0].ID != doc.ID {
		t.Fatalf("not in Trash: %+v", trash)
	}
	// a wrong token is refused
	req := httptest.NewRequest(http.MethodGet, "/ui/api/documents", nil)
	req.Header.Set("Authorization", "Bearer wrong-token-0123456789abcdef0123456789")
	w := httptest.NewRecorder()
	a.router.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Errorf("wrong token: %d", w.Code)
	}
}
