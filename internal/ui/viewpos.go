package ui

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/ddvk/rmfakecloud/internal/common"
	"github.com/ddvk/rmfakecloud/internal/storage/models"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// The web viewer remembers the last page shown per document and user, so a
// document reopens where it was left, on any browser. The tablet's own last
// opened page (.metadata lastOpened + lastOpenedPage) competes: whichever was
// looked at last wins.

// viewPosFile the per-user file of web viewer positions, next to the user's data
const viewPosFile = "viewer-positions.json"

// viewPos a page seen in the web viewer (1-based) and when
type viewPos struct {
	Page int       `json:"page"`
	At   time.Time `json:"at"`
	// Pages as the viewer counted them; 0 = not told
	Pages int `json:"pages,omitempty"`
}

// viewPosResp GET documents/:docid/position
type viewPosResp struct {
	// Page 1-based page to open; 0 = nothing known (start at page 1)
	Page int `json:"page"`
	// Source "web", "tablet" or "none"
	Source string `json:"source"`
	// At when that page was shown (RFC 3339), absent for "none"
	At *time.Time `json:"at,omitempty"`
}

var viewPosMu sync.Mutex

func (app *ReactAppWrapper) viewPosPath(uid string) string {
	return filepath.Join(app.cfg.DataDir, "users", common.SanitizeUid(uid), viewPosFile)
}

func (app *ReactAppWrapper) loadViewPos(uid string) (map[string]viewPos, error) {
	m := map[string]viewPos{}
	b, err := os.ReadFile(app.viewPosPath(uid))
	if errors.Is(err, os.ErrNotExist) {
		return m, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, &m); err != nil {
		// a broken file only loses remembered pages: start over
		log.Warn("viewer positions unreadable, starting over: ", err)
		return map[string]viewPos{}, nil
	}
	return m, nil
}

// saveViewPos writes the file atomically (tmp + rename)
func (app *ReactAppWrapper) saveViewPos(uid string, m map[string]viewPos) error {
	b, err := json.Marshal(m)
	if err != nil {
		return err
	}
	path := app.viewPosPath(uid)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// tabletPos the tablet's last opened page of the doc (1-based) and when
func tabletPos(src renderSource, uid, docID string) (int, time.Time, bool) {
	if src == nil {
		return 0, time.Time{}, false
	}
	tree, err := src.GetCachedTree(uid)
	if err != nil {
		return 0, time.Time{}, false
	}
	doc, err := tree.FindDoc(docID)
	if err != nil {
		return 0, time.Time{}, false
	}
	return docPos(doc)
}

// docPos the last page of doc opened on the tablet (1-based) and when; false
// when it never was
func docPos(doc *models.HashDoc) (int, time.Time, bool) {
	if doc.LastOpened == "" {
		return 0, time.Time{}, false
	}
	at, err := models.ToTime(doc.LastOpened)
	if err != nil || at.Unix() <= 0 {
		return 0, time.Time{}, false
	}
	return doc.LastOpenedPage + 1, at, true
}

// pickViewPos the newer of the web and tablet positions
func pickViewPos(web *viewPos, tPage int, tAt time.Time, tOK bool) viewPosResp {
	switch {
	case web != nil && (!tOK || !web.At.Before(tAt)):
		at := web.At
		return viewPosResp{Page: web.Page, Source: "web", At: &at}
	case tOK:
		return viewPosResp{Page: tPage, Source: "tablet", At: &tAt}
	}
	return viewPosResp{Source: "none"}
}

// getViewPosition GET documents/:docid/position
func (app *ReactAppWrapper) getViewPosition(c *gin.Context) {
	uid := userID(c)
	docID := common.ParamS(docIDParam, c)
	viewPosMu.Lock()
	m, err := app.loadViewPos(uid)
	viewPosMu.Unlock()
	if err != nil {
		log.Error(err)
		c.AbortWithStatus(http.StatusInternalServerError)
		return
	}
	var web *viewPos
	if p, ok := m[docID]; ok {
		web = &p
	}
	tPage, tAt, tOK := tabletPos(app.blobs, uid, docID)
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, pickViewPos(web, tPage, tAt, tOK))
}

// putViewPosition PUT documents/:docid/position {"page": N}
func (app *ReactAppWrapper) putViewPosition(c *gin.Context) {
	uid := userID(c)
	docID := common.ParamS(docIDParam, c)
	var req struct {
		Page  int `json:"page"`
		Pages int `json:"pages"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.Page < 1 || req.Pages < 0 || docID == "" {
		badReq(c, "body must be {page: N, pages: M} with N >= 1; pages is optional")
		return
	}
	viewPosMu.Lock()
	defer viewPosMu.Unlock()
	m, err := app.loadViewPos(uid)
	if err == nil {
		m[docID] = viewPos{Page: req.Page, At: time.Now().UTC(), Pages: req.Pages}
		err = app.saveViewPos(uid, m)
	}
	if err != nil {
		log.Error(err)
		c.AbortWithStatus(http.StatusInternalServerError)
		return
	}
	c.Status(http.StatusNoContent)
}
