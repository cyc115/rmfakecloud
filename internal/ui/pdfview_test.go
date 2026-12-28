package ui

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func notebookWithPages(t *testing.T, stubURL string) (*backend15, func(page string, rm string)) {
	t.Helper()
	b, tab := newViewBackend(t, stubURL)
	tab.Notebook("nb", "Notes", "")
	set := func(page, rm string) {
		if err := tab.SetPage("nb", page, []byte(rm)); err != nil {
			t.Fatal(err)
		}
		if err := tab.Sync(); err != nil {
			t.Fatal(err)
		}
	}
	set("p1", "ink-1")
	return b, set
}

func TestViewPDFCachesUntilAPageChanges(t *testing.T) {
	stub := newStubPages(t, 200)
	b, set := notebookWithPages(t, stub.srv.URL)
	p1, err := b.ViewPDF("mike", "nb")
	if err != nil || string(p1.data) != "%PDF-stub-nb" || p1.etag == "" {
		t.Fatalf("first: %+v %v", p1, err)
	}
	if _, err := b.ViewPDF("mike", "nb"); err != nil {
		t.Fatal(err)
	}
	if len(stub.bodies) != 1 {
		t.Fatalf("second open rendered again: %d renders", len(stub.bodies))
	}
	set("p1", "ink-1-more") // a sync changes the page: new key, new render
	if _, err := b.ViewPDF("mike", "nb"); err != nil {
		t.Fatal(err)
	}
	if len(stub.bodies) != 2 {
		t.Fatalf("changed page not rendered again: %d renders", len(stub.bodies))
	}
}

func TestViewPDFAtKeepsOneOpeningOnItsFile(t *testing.T) {
	stub := newStubPages(t, 200)
	b, set := notebookWithPages(t, stub.srv.URL)
	at := func(view string) *viewPDF {
		p, err := b.ViewPDFAt("mike", "nb", view)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	first := at("one")
	set("p1", "ink-1-more") // the document changes while it is open
	if at("one") != first {
		t.Fatal("an open viewer got the bytes of another file")
	}
	if at("two") == first || at("") == first {
		t.Fatal("a new opening must get the document as it is now")
	}
	if p, err := b.ViewPDFAt("other", "nb", "one"); err == nil && p == first {
		t.Fatal("another user got this user's file")
	}
}

func TestViewPDFFallbackIsNotCached(t *testing.T) {
	stub := newStubPages(t, 500)
	b, tab := newViewBackend(t, stub.srv.URL)
	tab.PDFv1("pd", "Book", "", []string{"a"})
	if err := tab.Sync(); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if _, err := b.ViewPDF("mike", "pd"); err != nil {
			t.Fatal(err)
		}
	}
	if len(stub.bodies) != 2 {
		t.Fatalf("a failed render must be retried on the next open: %d tries", len(stub.bodies))
	}
}

func TestPDFCacheEvictsOldest(t *testing.T) {
	c := newPDFCache(10)
	c.put("a", &viewPDF{data: make([]byte, 4)})
	c.put("b", &viewPDF{data: make([]byte, 4)})
	c.get("a") // a is now the newest
	c.put("c", &viewPDF{data: make([]byte, 4)})
	if c.get("b") != nil || c.get("a") == nil || c.get("c") == nil {
		t.Fatal("expected b evicted, a and c kept")
	}
	c.put("huge", &viewPDF{data: make([]byte, 11)})
	if c.get("huge") != nil {
		t.Fatal("an entry larger than the cache must not be kept")
	}
}

func serve(t *testing.T, p *viewPDF, hdr map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/ui/api/documents/nb", nil)
	for k, v := range hdr {
		c.Request.Header.Set(k, v)
	}
	servePDF(c, p)
	c.Writer.WriteHeaderNow() // gin flushes the status after the handler
	return w
}

func TestServePDFRangeAndETag(t *testing.T) {
	data := []byte("%PDF-0123456789")
	p := &viewPDF{data: data, etag: etagOf(data)}
	w := serve(t, p, nil)
	if w.Code != 200 || w.Header().Get("Content-Length") != "15" || w.Header().Get("Accept-Ranges") != "bytes" ||
		w.Header().Get("ETag") != p.etag || w.Header().Get("Content-Type") != "application/pdf" ||
		!strings.Contains(w.Header().Get("Cache-Control"), "no-cache") {
		t.Fatalf("full: %d %v", w.Code, w.Header())
	}
	w = serve(t, p, map[string]string{"Range": "bytes=5-9"})
	if w.Code != 206 || w.Body.String() != "01234" || w.Header().Get("Content-Range") != "bytes 5-9/15" {
		t.Fatalf("range: %d %q %v", w.Code, w.Body.String(), w.Header())
	}
	w = serve(t, p, map[string]string{"If-None-Match": p.etag})
	if w.Code != 304 || w.Body.Len() != 0 {
		t.Fatalf("revalidate: %d", w.Code)
	}
	w = serve(t, p, map[string]string{"If-None-Match": `"other"`})
	if w.Code != 200 {
		t.Fatalf("changed: %d", w.Code)
	}
}
