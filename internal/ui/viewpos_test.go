package ui

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/ddvk/rmfakecloud/internal/config"
	"github.com/ddvk/rmfakecloud/internal/testkit/tablet"
	"github.com/gin-gonic/gin"
)

func TestPickViewPos(t *testing.T) {
	t0 := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	web := &viewPos{Page: 7, At: t0}
	cases := []struct {
		name string
		web  *viewPos
		tAt  time.Time
		tOK  bool
		want viewPosResp
	}{
		{"nothing", nil, time.Time{}, false, viewPosResp{Source: "none"}},
		{"web only", web, time.Time{}, false, viewPosResp{Page: 7, Source: "web"}},
		{"tablet only", nil, t0, true, viewPosResp{Page: 3, Source: "tablet"}},
		{"tablet newer", web, t0.Add(time.Minute), true, viewPosResp{Page: 3, Source: "tablet"}},
		{"web newer", web, t0.Add(-time.Minute), true, viewPosResp{Page: 7, Source: "web"}},
	}
	for _, c := range cases {
		got := pickViewPos(c.web, 3, c.tAt, c.tOK)
		if got.Page != c.want.Page || got.Source != c.want.Source || (got.Source != "none") != (got.At != nil) {
			t.Errorf("%s: got %+v", c.name, got)
		}
	}
}

func posApp(t *testing.T) (*ReactAppWrapper, *tablet.Tablet, *gin.Engine) {
	t.Helper()
	b, tab := newViewBackend(t, "")
	app := &ReactAppWrapper{cfg: &config.Config{DataDir: t.TempDir()}, blobs: b.blobHandler}
	r := gin.New()
	g := r.Group("/ui/api", func(c *gin.Context) { c.Set(userIDContextKey, "mike") })
	g.GET("documents/:docid/position", app.getViewPosition)
	g.PUT("documents/:docid/position", app.putViewPosition)
	return app, tab, r
}

func call(t *testing.T, r *gin.Engine, method, path, body string) (int, viewPosResp) {
	t.Helper()
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(method, path, strings.NewReader(body)))
	var got viewPosResp
	if w.Code == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
	}
	return w.Code, got
}

func TestViewPositionWebVersusTablet(t *testing.T) {
	_, tab, r := posApp(t)
	tab.PDF("doc", "Book", "", 10, 0, time.Time{})
	if err := tab.Sync(); err != nil {
		t.Fatal(err)
	}
	const path = "/ui/api/documents/doc/position"
	if code, got := call(t, r, "GET", path, ""); code != 200 || got.Source != "none" || got.Page != 0 {
		t.Fatalf("fresh: %d %+v", code, got)
	}
	if code, _ := call(t, r, "PUT", path, `{"page": 0}`); code != 400 {
		t.Fatalf("page 0 accepted: %d", code)
	}
	if code, _ := call(t, r, "PUT", path, `{"page": 6}`); code != 204 {
		t.Fatalf("put: %d", code)
	}
	if code, got := call(t, r, "GET", path, ""); code != 200 || got.Source != "web" || got.Page != 6 {
		t.Fatalf("after web view: %d %+v", code, got)
	}
	// the tablet opens the doc later on its 0-based page 2: page 3 wins
	if err := tab.Open("doc", 2, time.Now().Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if err := tab.Sync(); err != nil {
		t.Fatal(err)
	}
	if code, got := call(t, r, "GET", path, ""); code != 200 || got.Source != "tablet" || got.Page != 3 {
		t.Fatalf("after tablet open: %d %+v", code, got)
	}
	// other docs are untouched
	if _, got := call(t, r, "GET", "/ui/api/documents/other/position", ""); got.Source != "none" {
		t.Fatalf("other doc: %+v", got)
	}
}
