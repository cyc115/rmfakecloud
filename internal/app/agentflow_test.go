package app

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// TestAgentFlowFromOpenAPI walks the flows the OpenAPI description tells an
// agent to use, against the full router, so the description stays true:
// web login -> document tree -> one-time code -> device token -> user token
// -> sync root -> root index blob.
func TestAgentFlowFromOpenAPI(t *testing.T) {
	a, storage := newTestApp(t)
	u, err := storage.GetUser("mike")
	if err != nil {
		t.Fatal(err)
	}
	u.Sync15 = true
	if err := storage.UpdateUser(u); err != nil {
		t.Fatal(err)
	}
	folder, err := storage.CreateBlobFolder("mike", "Notebooks", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := storage.CreateBlobDocument("mike", "paper.pdf", folder.ID, strings.NewReader("%PDF-1.4")); err != nil {
		t.Fatal(err)
	}
	do := func(method, path, bearer, body string) (int, []byte) {
		t.Helper()
		req := httptest.NewRequest(method, path, bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		w := httptest.NewRecorder()
		a.router.ServeHTTP(w, req)
		b, _ := io.ReadAll(w.Body)
		return w.Code, b
	}

	// webLogin answers the JWT as plain text
	code, jwt := do(http.MethodPost, "/ui/api/login", "", `{"email":"mike","password":"pw"}`)
	if code != http.StatusOK || strings.Count(string(jwt), ".") != 2 {
		t.Fatalf("login: %d %q", code, jwt)
	}
	if code, _ := do(http.MethodHead, "/ui/api/", string(jwt), ""); code != http.StatusOK {
		t.Fatalf("checkWebToken: %d", code)
	}

	// listDocuments: capitalised Entries/Trash, folders carry children
	code, b := do(http.MethodGet, "/ui/api/documents", string(jwt), "")
	var tree struct {
		Entries []struct {
			ID       string `json:"id"`
			Name     string `json:"name"`
			IsFolder bool   `json:"isFolder"`
			Children []struct {
				Name string `json:"name"`
				Type string `json:"type"`
			} `json:"children"`
		}
		Trash []json.RawMessage
	}
	if code != http.StatusOK || json.Unmarshal(b, &tree) != nil || tree.Trash == nil || len(tree.Entries) != 1 ||
		!tree.Entries[0].IsFolder || len(tree.Entries[0].Children) != 1 || tree.Entries[0].Children[0].Type != "pdf" {
		t.Fatalf("documents: %d %s", code, b)
	}

	// newDeviceCode -> newDeviceToken -> newUserToken
	code, b = do(http.MethodGet, "/ui/api/newcode", string(jwt), "")
	var otc string
	if code != http.StatusOK || json.Unmarshal(b, &otc) != nil || otc == "" {
		t.Fatalf("newcode: %d %s", code, b)
	}
	code, device := do(http.MethodPost, "/token/json/2/device/new", "",
		`{"code":"`+strings.ToUpper(otc)+`","deviceDesc":"desktop-linux","deviceID":"agent-1"}`)
	if code != http.StatusOK || len(device) == 0 {
		t.Fatalf("device/new: %d %s", code, device)
	}
	if code, _ := do(http.MethodPost, "/token/json/2/device/new", "", `{"code":"`+otc+`","deviceDesc":"x","deviceID":"y"}`); code != http.StatusBadRequest {
		t.Errorf("a used code: %d, want 400", code)
	}
	code, user := do(http.MethodPost, "/token/json/2/user/new", string(device), "")
	if code != http.StatusOK || len(user) == 0 {
		t.Fatalf("user/new: %d %s", code, user)
	}

	// getSyncRootV3 -> getSyncBlob: the root index starts with its schema line
	code, b = do(http.MethodGet, "/sync/v3/root", string(user), "")
	var root struct {
		Generation int64  `json:"generation"`
		Hash       string `json:"hash"`
	}
	if code != http.StatusOK || json.Unmarshal(b, &root) != nil || root.Hash == "" || root.Generation == 0 {
		t.Fatalf("root: %d %s", code, b)
	}
	code, b = do(http.MethodGet, "/sync/v3/files/"+root.Hash, string(user), "")
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	if code != http.StatusOK || (lines[0] != "3" && lines[0] != "4") || len(lines) < 3 || !strings.Contains(lines[len(lines)-1], ":80000000:") {
		t.Fatalf("root index: %d %q", code, b)
	}
	// updateSyncRootV3 is compare-and-swap on the generation: the current one
	// swaps (same hash, no change), a stale one is 412 so the client re-reads
	// the root and retries, not a 500 (upstream #503)
	put := func(gen int64) int {
		code, _ := do(http.MethodPut, "/sync/v3/root", string(user),
			fmt.Sprintf(`{"generation":%d,"hash":%q,"broadcast":false}`, gen, root.Hash))
		return code
	}
	if code := put(root.Generation); code != http.StatusOK {
		t.Fatalf("root update at the current generation: %d", code)
	}
	if code := put(root.Generation); code != http.StatusPreconditionFailed {
		t.Errorf("root update at a stale generation: %d, want 412", code)
	}
	// the web JWT is not a sync token, and the user token is not a web token
	if code, _ := do(http.MethodGet, "/sync/v3/root", string(jwt), ""); code != http.StatusUnauthorized {
		t.Errorf("web JWT on sync: %d, want 401", code)
	}
	if code, _ := do(http.MethodGet, "/ui/api/documents", string(user), ""); code != http.StatusUnauthorized {
		t.Errorf("user token on web API: %d, want 401", code)
	}
}
