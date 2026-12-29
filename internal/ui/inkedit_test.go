package ui

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

type seenCall struct {
	method, path, query, origin, cookie, auth, body string
}

func stubInkEdit(t *testing.T) (*httptest.Server, *[]seenCall) {
	t.Helper()
	var mu sync.Mutex
	calls := []seenCall{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// rm-pages (Python http.server) reads exactly Content-Length bytes: a chunked body is "empty" there
		if r.Method == http.MethodPost && (r.ContentLength <= 0 || len(r.TransferEncoding) > 0) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			w.Write([]byte(`{"error":"body must be JSON with a Content-Length"}`))
			return
		}
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		calls = append(calls, seenCall{r.Method, r.URL.Path, r.URL.RawQuery, r.Header.Get("Origin"),
			r.Header.Get("Cookie"), r.Header.Get("Authorization"), string(b)})
		mu.Unlock()
		if r.URL.Path == "/api/reader/docs/nb-1/pages/2.png" {
			w.Header().Set("Content-Type", "image/png")
			w.Write([]byte("PNG"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/api/edit/docs/ro/pages/1" && r.Method == http.MethodPost {
			w.WriteHeader(http.StatusForbidden)
			w.Write([]byte(`{"error":"read-only"}`))
			return
		}
		w.Write([]byte(`{"hash":"h","editable":true}`))
	}))
	t.Cleanup(srv.Close)
	return srv, &calls
}

func TestInkEditForwardsAsTheSignedInUser(t *testing.T) {
	a := newAOAPI(t)
	srv, calls := stubInkEdit(t)
	a.cfg.RMPagesURL = srv.URL + "/"
	tok := a.token("mike", true)

	code, body := a.do("GET", "/ui/api/edit/docs/nb-1/pages/3", tok, nil)
	if code != http.StatusOK || body["hash"] != "h" {
		t.Fatalf("GET: %d %v", code, body)
	}
	code, _ = a.do("POST", "/ui/api/edit/docs/nb-1/pages/3", tok, map[string]any{"base_hash": "h"})
	if code != http.StatusOK {
		t.Fatalf("POST: %d", code)
	}
	code, _ = a.do("POST", "/ui/api/edit/docs/nb-1/pages/3/undo", tok, map[string]any{"edit_id": 7})
	if code != http.StatusOK {
		t.Fatalf("undo: %d", code)
	}
	// rm-pages' answer and status come back as they are
	code, body = a.do("POST", "/ui/api/edit/docs/ro/pages/1", tok, map[string]any{"base_hash": "h"})
	if code != http.StatusForbidden || body["error"] != "read-only" {
		t.Fatalf("403 passed through: %d %v", code, body)
	}
	req := httptest.NewRequest("GET", "/ui/api/edit/docs/nb-1/thumbs/2", nil)
	req.AddCookie(&http.Cookie{Name: cookieName, Value: tok})
	w := httptest.NewRecorder()
	a.router.ServeHTTP(w, req)
	if w.Code != http.StatusOK || w.Body.String() != "PNG" || w.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("thumb: %d %q %q", w.Code, w.Body.String(), w.Header().Get("Content-Type"))
	}
	for _, c := range []struct{ method, path string }{{"POST", "/ui/api/edit/docs/nb-1/pages/3/insert"},
		{"POST", "/ui/api/edit/docs/nb-1/pages/3/remove"}, {"GET", "/ui/api/edit/docs/nb-1/removed"},
		{"POST", "/ui/api/edit/docs/nb-1/restore"}, {"GET", "/ui/api/edit/docs/nb-1/pages/3/versions"}, {"GET", "/ui/api/edit/docs/nb-1/pages/3/text"},
		{"GET", "/ui/api/edit/docs/nb-1/pages/3/versions/" + strings.Repeat("ab", 32)},
		{"POST", "/ui/api/edit/docs/nb-1/pages/3/restore-version"}} {
		var b any
		if c.method == "POST" {
			b = map[string]any{"page_id": "p"}
		}
		if code, _ := a.do(c.method, c.path, tok, b); code != http.StatusOK {
			t.Fatalf("%s %s: %d", c.method, c.path, code)
		}
	}
	want := []seenCall{
		{method: "GET", path: "/api/edit/docs/nb-1/pages/3", query: "user=mike"},
		{method: "POST", path: "/api/edit/docs/nb-1/pages/3", query: "user=mike", body: `{"base_hash":"h"}`},
		{method: "POST", path: "/api/edit/docs/nb-1/pages/3/undo", query: "user=mike", body: `{"edit_id":7}`},
		{method: "POST", path: "/api/edit/docs/ro/pages/1", query: "user=mike", body: `{"base_hash":"h"}`},
		{method: "GET", path: "/api/reader/docs/nb-1/pages/2.png", query: "w=200&user=mike"},
		{method: "POST", path: "/api/edit/docs/nb-1/pages/3/insert", query: "user=mike", body: `{"page_id":"p"}`},
		{method: "POST", path: "/api/edit/docs/nb-1/pages/3/remove", query: "user=mike", body: `{"page_id":"p"}`},
		{method: "GET", path: "/api/edit/docs/nb-1/removed", query: "user=mike"},
		{method: "POST", path: "/api/edit/docs/nb-1/restore", query: "user=mike", body: `{"page_id":"p"}`},
		{method: "GET", path: "/api/edit/docs/nb-1/pages/3/versions", query: "user=mike"},
		{method: "GET", path: "/api/edit/docs/nb-1/pages/3/text", query: "user=mike"},
		{method: "GET", path: "/api/edit/docs/nb-1/pages/3/versions/" + strings.Repeat("ab", 32) + ".png", query: "user=mike"},
		{method: "POST", path: "/api/edit/docs/nb-1/pages/3/restore-version", query: "user=mike", body: `{"page_id":"p"}`},
	}
	if len(*calls) != len(want) {
		t.Fatalf("calls: %+v", *calls)
	}
	for i, w := range want {
		if (*calls)[i] != w { // no browser cookie, token or Origin reaches rm-pages
			t.Errorf("call %d: %+v, want %+v", i, (*calls)[i], w)
		}
	}
}

func TestInkEditNeedsALoginAndValidIDs(t *testing.T) {
	a := newAOAPI(t)
	srv, calls := stubInkEdit(t)
	a.cfg.RMPagesURL = srv.URL
	if code, _ := a.do("GET", "/ui/api/edit/docs/nb-1/pages/1", "", nil); code != http.StatusUnauthorized {
		t.Fatalf("no login: %d", code)
	}
	tok := a.token("mike", true)
	for _, p := range []string{"/ui/api/edit/docs/nb-1/pages/0", "/ui/api/edit/docs/nb-1/pages/x",
		"/ui/api/edit/docs/a.b/pages/1", "/ui/api/edit/docs/nb-1/pages/1/versions/root"} {
		if code, _ := a.do("GET", p, tok, nil); code != http.StatusBadRequest {
			t.Errorf("%s: %d", p, code)
		}
	}
	if len(*calls) != 0 {
		t.Fatalf("forwarded: %+v", *calls)
	}
	a.cfg.RMPagesURL = ""
	if code, _ := a.do("GET", "/ui/api/edit/docs/nb-1/pages/1", tok, nil); code != http.StatusServiceUnavailable {
		t.Fatalf("no rm-pages: %d", code)
	}
}

func TestInkEditDocAndBasePDF(t *testing.T) {
	a := newAOAPI(t)
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = append(got, r.Method+" "+r.URL.RequestURI())
		switch r.URL.Path {
		case "/api/edit/docs/pdf-1/pages/2/base.pdf":
			w.Header().Set("Content-Type", "application/pdf")
			w.Write([]byte("%PDF-1.7\x00\xff"))
		case "/api/edit/docs/pdf-1":
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"editable":true}`))
		default:
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusNotFound)
			w.Write([]byte(`{"error":"no such page"}`))
		}
	}))
	t.Cleanup(srv.Close)
	a.cfg.RMPagesURL = srv.URL
	tok := a.token("mike", true)
	get := func(path string, login bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/ui/api/edit/docs/"+path, nil)
		if login {
			req.AddCookie(&http.Cookie{Name: cookieName, Value: tok})
		}
		w := httptest.NewRecorder()
		a.router.ServeHTTP(w, req)
		return w
	}
	for _, c := range []struct {
		path     string
		login    bool
		code     int
		ct, body string
	}{
		{"pdf-1", true, 200, "application/json", `{"editable":true}`},
		{"pdf-1/pages/2/base.pdf", true, 200, "application/pdf", "%PDF-1.7\x00\xff"},
		{"pdf-1/pages/9/base.pdf", true, 404, "application/json", `{"error":"no such page"}`},
		{"pdf-1", false, 401, "", ""},
		{"pdf-1/pages/2/base.pdf", false, 401, "", ""},
		{"a.b", true, 400, "", ""},
		{"a.b/pages/2/base.pdf", true, 400, "", ""},
		{"pdf-1/pages/0/base.pdf", true, 400, "", ""},
	} {
		w := get(c.path, c.login)
		if w.Code != c.code || (c.ct != "" && (w.Header().Get("Content-Type") != c.ct || w.Body.String() != c.body ||
			w.Header().Get("Cache-Control") != "no-store")) {
			t.Errorf("%s: %d %v %q", c.path, w.Code, w.Header(), w.Body.String())
		}
	}
	want := []string{"GET /api/edit/docs/pdf-1?user=mike", "GET /api/edit/docs/pdf-1/pages/2/base.pdf?user=mike",
		"GET /api/edit/docs/pdf-1/pages/9/base.pdf?user=mike"}
	if len(got) != len(want) {
		t.Fatalf("forwarded: %q", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("forwarded %q, want %q", got[i], want[i])
		}
	}
	a.cfg.RMPagesURL = ""
	if w := get("pdf-1", true); w.Code != http.StatusServiceUnavailable {
		t.Errorf("no rm-pages: %d", w.Code)
	}
}
