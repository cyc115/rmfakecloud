package ui

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// The viewer's edit mode (rm Edit): read a page as strokes and write Mike's
// pen strokes, erasures and typed ink back. rm-pages owns the ink (rmscene,
// Mike's pen, the hand font) and writes through the automation API; this only
// forwards the viewer's calls there, as the signed-in user.

// inkEditTimeout the longest one call to rm-pages may take
const inkEditTimeout = 30 * time.Second

// inkEditMaxBody the largest edit body forwarded (rm-pages caps strokes and points itself)
const inkEditMaxBody = 4 << 20

var inkEditIDRe = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)
var inkEditPageRe = regexp.MustCompile(`^[1-9][0-9]{0,4}$`)

func (app *ReactAppWrapper) registerInkEditRoutes(g *gin.RouterGroup) {
	g.GET("edit/docs/:docid/pages/:n", app.inkEdit(""))
	g.POST("edit/docs/:docid/pages/:n", app.inkEdit(""))
	g.POST("edit/docs/:docid/pages/:n/undo", app.inkEdit("/undo"))
	g.GET("edit/docs/:docid/thumbs/:n", app.inkEdit(".png"))
}

// inkEdit forwards GET/POST edit/docs/:docid/pages/:n[suffix] to rm-pages
// /api/edit/docs/:docid/pages/:n[suffix]?user=<signed-in user>; suffix ".png" (the
// editor's filmstrip, edit/docs/:docid/thumbs/:n) goes to the reader's page image instead.
func (app *ReactAppWrapper) inkEdit(suffix string) gin.HandlerFunc {
	return func(c *gin.Context) {
		base := ""
		if app.cfg != nil {
			base = strings.TrimRight(app.cfg.RMPagesURL, "/")
		}
		if base == "" {
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "editing needs rm-pages (RM_PAGES_URL is not set)"})
			return
		}
		docID, n := c.Param("docid"), c.Param("n")
		if !inkEditIDRe.MatchString(docID) || !inkEditPageRe.MatchString(n) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "bad document id or page number"})
			return
		}
		target := base + "/api/edit/docs/" + docID + "/pages/" + n + suffix + "?user=" + url.QueryEscape(userID(c))
		if suffix == ".png" {
			target = base + "/api/reader/docs/" + docID + "/pages/" + n + ".png?w=200&user=" + url.QueryEscape(userID(c))
		}
		// Buffered, not streamed: a bytes.Reader gives the request a Content-Length. A streamed
		// body goes out chunked, and rm-pages (Python http.server) reads it as empty (400).
		var body io.Reader
		if c.Request.Method == http.MethodPost {
			b, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, inkEditMaxBody))
			if err != nil {
				c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "edit body too large or unreadable: " + err.Error()})
				return
			}
			body = bytes.NewReader(b)
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), inkEditTimeout)
		defer cancel()
		req, err := http.NewRequestWithContext(ctx, c.Request.Method, target, body)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		// server to server: no browser Origin, cookie or token goes on to rm-pages
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			log.Warnf("[ink-edit] %s %s: %v", c.Request.Method, target, err)
			c.JSON(http.StatusBadGateway, gin.H{"error": "rm-pages did not answer: " + err.Error()})
			return
		}
		defer resp.Body.Close()
		ct := resp.Header.Get("Content-Type")
		if ct == "" {
			ct = "application/json"
		}
		if suffix == ".png" && resp.StatusCode == http.StatusOK {
			c.Header("Cache-Control", "private, max-age=60")
		} else {
			c.Header("Cache-Control", "no-store")
		}
		c.DataFromReader(resp.StatusCode, resp.ContentLength, ct, resp.Body, nil)
	}
}
