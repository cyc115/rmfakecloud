package ui

import (
	"bytes"
	"container/list"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

// The web viewer's PDF is served from memory with Content-Length, ETag and
// Range support, so pdf.js loads only the parts of the file the shown page
// needs (range requests) and a reopened, unchanged document costs a 304.

// viewPDF one rendered PDF and its validator
type viewPDF struct {
	data []byte
	etag string
}

// pdfViewer a backend that can hand out a whole, cacheable PDF of a doc
type pdfViewer interface {
	ViewPDF(uid, docID string) (*viewPDF, error)
	ViewPDFAt(uid, docID, view string) (*viewPDF, error)
}

// pdfCacheBytes total size of the PDFs kept in memory (LRU)
const pdfCacheBytes = 256 << 20

// pdfCache an LRU of rendered PDFs by key; a key names the exact content
// (user, doc, page hashes, payload hash), so a sync that changes a page makes
// a new key and the old entry just ages out.
type pdfCache struct {
	mu    sync.Mutex
	max   int
	size  int
	order *list.List
	items map[string]*list.Element
}

type pdfCacheEntry struct {
	key string
	pdf *viewPDF
}

func newPDFCache(max int) *pdfCache {
	return &pdfCache{max: max, order: list.New(), items: map[string]*list.Element{}}
}

func (c *pdfCache) get(key string) *viewPDF {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.items[key]; ok {
		c.order.MoveToFront(e)
		return e.Value.(*pdfCacheEntry).pdf
	}
	return nil
}

func (c *pdfCache) put(key string, p *viewPDF) {
	if len(p.data) > c.max {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.items[key]; ok {
		c.order.MoveToFront(e)
		return
	}
	c.items[key] = c.order.PushFront(&pdfCacheEntry{key: key, pdf: p})
	c.size += len(p.data)
	for c.size > c.max {
		e := c.order.Back()
		ent := e.Value.(*pdfCacheEntry)
		c.order.Remove(e)
		delete(c.items, ent.key)
		c.size -= len(ent.pdf.data)
	}
}

// renderKey the cache key of a render request: changes whenever a page, the
// page order or the PDF payload changes
func renderKey(req *renderRequest) string {
	b, _ := json.Marshal(req)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func etagOf(data []byte) string {
	sum := sha256.Sum256(data)
	return `"` + hex.EncodeToString(sum[:16]) + `"`
}

// ViewPDF the doc as one PDF, from the cache when its pages did not change.
// Only rm-pages renders are cached: a fallback (old exporter, raw payload) is
// served but rendered again next time, so it does not stick after rm-pages
// recovers.
func (b *backend15) ViewPDF(uid, docID string) (*viewPDF, error) {
	key := ""
	if b.rmPagesURL != "" {
		if req, err := buildRenderRequest(b.blobHandler, uid, docID); err == nil {
			key = renderKey(req)
			if p := b.pdfs.get(key); p != nil {
				return p, nil
			}
		}
	}
	r, rendered, err := b.exportPDFFrom(uid, docID)
	if err != nil {
		return nil, err
	}
	defer r.Close()
	data, err := io.ReadAll(r)
	if err != nil {
		return nil, err
	}
	data = reorderPDF(data)
	p := &viewPDF{data: data, etag: etagOf(data)}
	if rendered && key != "" {
		b.pdfs.put(key, p)
	}
	return p, nil
}

// pdfViewHeader names one opening of a document in the viewer (any short random id)
const pdfViewHeader = "X-Pdf-View"

// ViewPDFAt as ViewPDF, but every request of one opening (view, "" = none) gets
// the bytes its first request got. pdf.js reads the file piece by piece at the
// offsets it learned first; after a page was written, added or removed, those
// pieces of the new file are garbage and the pages came out blank (2026-12-28).
func (b *backend15) ViewPDFAt(uid, docID, view string) (*viewPDF, error) {
	if view == "" || len(view) > 64 {
		return b.ViewPDF(uid, docID)
	}
	key := strings.Join([]string{"view", uid, docID, view}, "\x00")
	if p := b.pdfs.get(key); p != nil {
		return p, nil
	}
	p, err := b.ViewPDF(uid, docID)
	if err == nil {
		b.pdfs.put(key, p)
	}
	return p, err
}

// servePDF answers GET documents/:docid (type pdf) with Range, ETag and
// If-None-Match support. The browser revalidates on every open (no-cache), so
// a changed doc is never shown stale.
func servePDF(c *gin.Context, p *viewPDF) {
	c.Header("ETag", p.etag)
	c.Header("Cache-Control", "private, no-cache")
	c.Header("Content-Type", "application/pdf")
	http.ServeContent(c.Writer, c.Request, "", time.Time{}, bytes.NewReader(p.data))
}
