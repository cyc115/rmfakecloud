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
	// may this document be written on
	g.GET("edit/docs/:docid", app.inkEdit(docLevel))
	g.GET("edit/docs/:docid/pages/:n", app.inkEdit(""))
	// the page without pen strokes, as a one-page PDF (application/pdf)
	g.GET("edit/docs/:docid/pages/:n/base.pdf", app.inkEdit("/base.pdf"))
	// the words printed on a PDF page and where: what the highlighter snaps to
	g.GET("edit/docs/:docid/pages/:n/text", app.inkEdit("/text"))
	g.POST("edit/docs/:docid/pages/:n", app.inkEdit(""))
	g.POST("edit/docs/:docid/pages/:n/undo", app.inkEdit("/undo"))
	g.GET("edit/docs/:docid/thumbs/:n", app.inkEdit(".png"))
	// version history: the page's major versions, a picture of one, and putting one back
	g.GET("edit/docs/:docid/pages/:n/versions", app.inkEdit("/versions"))
	g.GET("edit/docs/:docid/pages/:n/versions/:version", app.inkEdit(versionImage))
	g.POST("edit/docs/:docid/pages/:n/restore-version", app.inkEdit("/restore-version"))
	// pages: insert a blank page after/before page n, remove page n, list and restore removed pages
	g.POST("edit/docs/:docid/pages/:n/insert", app.inkEdit("/insert"))
	g.POST("edit/docs/:docid/pages/:n/remove", app.inkEdit("/remove"))
	g.GET("edit/docs/:docid/removed", app.inkEdit(docLevel+"/removed"))
	g.POST("edit/docs/:docid/restore", app.inkEdit(docLevel+"/restore"))
}

// docLevel marks a suffix that follows the document, not a page
const docLevel = "doc:"

// versionImage the suffix of a version's picture; :version is the route's parameter
const versionImage = "/versions/:version.png"

var inkEditVersionRe = regexp.MustCompile(`^[0-9a-f]{64}$`)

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
		doc := strings.HasPrefix(suffix, docLevel)
		if !inkEditIDRe.MatchString(docID) || (!doc && !inkEditPageRe.MatchString(n)) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "bad document id or page number"})
			return
		}
		path := suffix
		if suffix == versionImage {
			version := c.Param("version")
			if !inkEditVersionRe.MatchString(version) {
				c.JSON(http.StatusBadRequest, gin.H{"error": "bad version"})
				return
			}
			path = "/versions/" + version + ".png"
		}
		target := base + "/api/edit/docs/" + docID + "/pages/" + n + path + "?user=" + url.QueryEscape(userID(c))
		if doc {
			target = base + "/api/edit/docs/" + docID + strings.TrimPrefix(suffix, docLevel) + "?user=" + url.QueryEscape(userID(c))
		}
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
		} else if suffix == versionImage && resp.StatusCode == http.StatusOK { // a version never changes
			c.Header("Cache-Control", "private, max-age=86400")
		} else {
			c.Header("Cache-Control", "no-store")
		}
		c.DataFromReader(resp.StatusCode, resp.ContentLength, ct, resp.Body, nil)
	}
}
