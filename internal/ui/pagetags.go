package ui

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"sort"

	"github.com/ddvk/rmfakecloud/internal/autoorganize"
	"github.com/ddvk/rmfakecloud/internal/storage/models"
	"github.com/ddvk/rmfakecloud/internal/ui/viewmodel"
	"github.com/gin-gonic/gin"
)

// cachedTree the user's tree. A concurrent read or write of the root blob holds
// a non-blocking file lock; GetCachedTree (fs) retries it briefly, so no second
// retry loop here (it multiplied the wait and the "still held" error by 11).
func cachedTree(src renderSource, uid string) (*models.HashTree, error) {
	return src.GetCachedTree(uid)
}

// pageSnapshot the user's tree with the pages attached, read-only (a throwaway
// .content cache). content serves each doc's parsed .content from that cache.
func pageSnapshot(src renderSource, uid string) (*autoorganize.Snapshot, func(*autoorganize.DocSnap) autoorganize.ContentInfo, error) {
	tree, err := cachedTree(src, uid)
	if err != nil {
		return nil, nil, err
	}
	snap := autoorganize.NewSnapshot(tree)
	cc := autoorganize.NewContentCache(map[string]autoorganize.ContentInfo{}, src.BlobStorage(uid).GetReader)
	snap.AttachPages(cc.Get)
	return snap, cc.Get, nil
}

// PageTagDoc one document whose pages carry a tag
type PageTagDoc struct {
	ID string `json:"id"`
	// Folders the doc's ancestors, nearest first, ending with the root ("")
	Folders []string `json:"folders"`
	// Kind "pdf_epub", "notebooks" or "other" (ContentInfo.Kind)
	Kind  string `json:"kind"`
	Pages int    `json:"pages"`
}

// PageTag a distinct page tag (as matched: trimmed, lowercased) and where it is
type PageTag struct {
	Name  string       `json:"name"`
	Pages int          `json:"pages"`
	Docs  []PageTagDoc `json:"docs"`
}

// listPageTags every distinct tag that covers live pages of the user's
// documents outside the Trash: a page tag covers its page, a document tag
// every live page with a .rm blob (a page with both counts once) (documents tagged "no automation" are skipped,
// as every rule skips them), sorted by name. Read-only: the .content reads
// use a throwaway cache. A tag on a page no longer in the page list is ignored.
func listPageTags(src renderSource, uid string) ([]PageTag, error) {
	snap, content, err := pageSnapshot(src, uid)
	if err != nil {
		return nil, err
	}
	byName := map[string]*PageTag{}
	for _, d := range snap.Docs {
		if d.IsFolder() || snap.Locate(d.Parent) != autoorganize.LocAtRoot {
			continue
		}
		ci := content(d)
		if (len(ci.PageTags) == 0 && len(ci.DocTags) == 0) || ci.HasNoAutomationTag() {
			continue
		}
		live := map[string]bool{}
		for _, p := range d.Pages {
			live[p.ID] = true
		}
		covered := map[string]map[string]bool{} // tag -> page ids
		cover := func(name, pageID string) {
			if covered[name] == nil {
				covered[name] = map[string]bool{}
			}
			covered[name][pageID] = true
		}
		for pageID, tags := range ci.PageTags {
			if d.PagesErr == "" && d.Pages != nil && !live[pageID] {
				continue
			}
			for name := range tags {
				cover(name, pageID)
			}
		}
		for name := range ci.DocTags {
			for _, p := range d.Pages {
				if p.Hash != "" {
					cover(name, p.ID)
				}
			}
		}
		counts := map[string]int{}
		for name, pages := range covered {
			if len(pages) > 0 {
				counts[name] = len(pages)
			}
		}
		for name, n := range counts {
			t := byName[name]
			if t == nil {
				t = &PageTag{Name: name, Docs: []PageTagDoc{}}
				byName[name] = t
			}
			t.Pages += n
			t.Docs = append(t.Docs, PageTagDoc{ID: d.ID, Folders: ancestors(snap, d.Parent), Kind: ci.Kind(), Pages: n})
		}
	}
	out := make([]PageTag, 0, len(byName))
	for _, t := range byName {
		sort.Slice(t.Docs, func(i, j int) bool { return t.Docs[i].ID < t.Docs[j].ID })
		out = append(out, *t)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// ancestors folder ids from parent up to and including the root
func ancestors(snap *autoorganize.Snapshot, parent string) []string {
	out := []string{}
	seen := map[string]bool{}
	for id := parent; id != autoorganize.RootID && !seen[id]; {
		seen[id] = true
		out = append(out, id)
		d := snap.Docs[id]
		if d == nil {
			break
		}
		id = d.Parent
	}
	return append(out, autoorganize.RootID)
}

// automationPageTags GET page-tags: the tag picker's suggestions and the
// page_tagged preview count
func (app *ReactAppWrapper) automationPageTags(c *gin.Context) {
	if app.blobs == nil {
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, viewmodel.NewErrorResponse("page tags are not available"))
		return
	}
	tags, err := listPageTags(app.blobs, userID(c))
	if err != nil {
		app.autoOrganizeError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"tags": tags})
}

type applyPageTagsReq struct {
	DocID  string   `json:"doc_id" binding:"required"`
	PageID string   `json:"page_id" binding:"required"`
	Tags   []string `json:"tags" binding:"required"`
}

// applyPageTags POST page-tags/apply: rm-pages found a handwritten #tag
// matching a known tag; the page gets that page tag (idempotent)
func (app *ReactAppWrapper) applyPageTags(c *gin.Context) {
	var req applyPageTagsReq
	if err := c.ShouldBindJSON(&req); err != nil || len(req.Tags) == 0 {
		badReq(c, "body must be {doc_id, page_id, tags: [..]}")
		return
	}
	added, err := app.organizer.ApplyPageTags(userID(c), req.DocID, req.PageID, req.Tags)
	switch {
	case errors.Is(err, autoorganize.ErrUnknownTag):
		badReq(c, err.Error())
	case errors.Is(err, autoorganize.ErrVanished), errors.Is(err, autoorganize.ErrNoPage):
		c.AbortWithStatusJSON(http.StatusNotFound, viewmodel.NewErrorResponse(err.Error()))
	case err != nil:
		app.autoOrganizeError(c, err)
	default:
		c.JSON(http.StatusOK, gin.H{"added": added})
	}
}

// maxSavePageBody a page's .rm, base64 in JSON: real pages are well under a
// few MB; this caps what one request can make the server buffer
const maxSavePageBody = 32 << 20

type savePageReq struct {
	DocID    string `json:"doc_id" binding:"required"`
	PageID   string `json:"page_id" binding:"required"`
	BaseHash string `json:"base_hash" binding:"required"`
	// RM the new .rm file, standard base64
	RM []byte `json:"rm" binding:"required"`
}

// savePage POST pages/save: rm-pages wrote ink on a page; the page's .rm is
// replaced only if it is still the blob rm-pages read (base_hash), else 409
func (app *ReactAppWrapper) savePage(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxSavePageBody)
	var req savePageReq
	if err := c.ShouldBindJSON(&req); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			c.AbortWithStatusJSON(http.StatusRequestEntityTooLarge, viewmodel.NewErrorResponse("body too large"))
			return
		}
		badReq(c, "body must be {doc_id, page_id, base_hash, rm: base64}")
		return
	}
	hash, err := app.organizer.SavePage(userID(c), req.DocID, req.PageID, req.BaseHash, req.RM)
	switch {
	case errors.Is(err, autoorganize.ErrNotRM):
		badReq(c, err.Error())
	case errors.Is(err, autoorganize.ErrVanished), errors.Is(err, autoorganize.ErrNoPage):
		c.AbortWithStatusJSON(http.StatusNotFound, viewmodel.NewErrorResponse(err.Error()))
	case errors.Is(err, autoorganize.ErrPageChanged):
		c.AbortWithStatusJSON(http.StatusConflict, viewmodel.NewErrorResponse(err.Error()))
	case err != nil:
		app.autoOrganizeError(c, err)
	default:
		c.JSON(http.StatusOK, gin.H{"hash": hash})
	}
}

type firstInkReq struct {
	DocID  string `json:"doc_id" binding:"required"`
	PageID string `json:"page_id" binding:"required"`
	// RM the page's .rm file, standard base64
	RM []byte `json:"rm" binding:"required"`
	// Content the new .content (standard base64) of a PDF without a page list,
	// built from the one with hash BaseContentHash; both or neither
	Content         []byte `json:"content"`
	BaseContentHash string `json:"base_content_hash"`
}

// firstInk POST pages/first-ink: rm-pages wrote on a PDF page that has no .rm
// yet; 409 when it has one by now
func (app *ReactAppWrapper) firstInk(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxSavePageBody)
	var req firstInkReq
	if err := c.ShouldBindJSON(&req); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			c.AbortWithStatusJSON(http.StatusRequestEntityTooLarge, viewmodel.NewErrorResponse("body too large"))
			return
		}
		badReq(c, "body must be {doc_id, page_id, rm: base64, content?: base64, base_content_hash?}")
		return
	}
	hash, err := app.organizer.FirstInk(userID(c), req.DocID, req.PageID, req.RM, req.Content, req.BaseContentHash)
	switch {
	case errors.Is(err, autoorganize.ErrNotRM), errors.Is(err, autoorganize.ErrNotPDF),
		errors.Is(err, autoorganize.ErrBadContent):
		badReq(c, err.Error())
	case errors.Is(err, autoorganize.ErrVanished), errors.Is(err, autoorganize.ErrNoPage):
		c.AbortWithStatusJSON(http.StatusNotFound, viewmodel.NewErrorResponse(err.Error()))
	case errors.Is(err, autoorganize.ErrPageChanged), errors.Is(err, autoorganize.ErrContentChanged),
		errors.Is(err, autoorganize.ErrHasPageList):
		c.AbortWithStatusJSON(http.StatusConflict, viewmodel.NewErrorResponse(err.Error()))
	case err != nil:
		app.autoOrganizeError(c, err)
	default:
		c.JSON(http.StatusOK, gin.H{"hash": hash})
	}
}

type appendPageReq struct {
	DocID string `json:"doc_id" binding:"required"`
	// AfterPageID the page the caller saw last; 409 when it is no longer last
	AfterPageID string `json:"after_page_id" binding:"required"`
	// PageID the new page's id (uuid), chosen by the caller so a retry is idempotent
	PageID string `json:"page_id" binding:"required"`
	// RM the new page's .rm file, standard base64
	RM []byte `json:"rm" binding:"required"`
}

// appendPage POST pages/append: rm-pages adds a new last page (an AI-written
// daily page) only while after_page_id is still the notebook's last page
func (app *ReactAppWrapper) appendPage(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxSavePageBody)
	var req appendPageReq
	if err := c.ShouldBindJSON(&req); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			c.AbortWithStatusJSON(http.StatusRequestEntityTooLarge, viewmodel.NewErrorResponse("body too large"))
			return
		}
		badReq(c, "body must be {doc_id, after_page_id, page_id, rm: base64}")
		return
	}
	hash, err := app.organizer.AppendPage(userID(c), req.DocID, req.AfterPageID, req.PageID, req.RM)
	switch {
	case errors.Is(err, autoorganize.ErrNotRM), errors.Is(err, autoorganize.ErrNotNotebook):
		badReq(c, err.Error())
	case errors.Is(err, autoorganize.ErrVanished):
		c.AbortWithStatusJSON(http.StatusNotFound, viewmodel.NewErrorResponse(err.Error()))
	case errors.Is(err, autoorganize.ErrPageChanged), errors.Is(err, autoorganize.ErrPageExists):
		c.AbortWithStatusJSON(http.StatusConflict, viewmodel.NewErrorResponse(err.Error()))
	case err != nil:
		app.autoOrganizeError(c, err)
	default:
		c.JSON(http.StatusOK, gin.H{"hash": hash, "page_id": req.PageID})
	}
}

type insertPageReq struct {
	DocID string `json:"doc_id" binding:"required"`
	// AfterPageID / BeforePageID the neighbours the caller saw ("" = the start /
	// the end); 409 when they are no longer next to each other
	AfterPageID  string `json:"after_page_id"`
	BeforePageID string `json:"before_page_id"`
	// PageID the new page's id (uuid), chosen by the caller so a retry is idempotent
	PageID string `json:"page_id" binding:"required"`
	// RM the new page's .rm file (an empty page), standard base64
	RM []byte `json:"rm" binding:"required"`
}

// insertPage POST pages/insert: rm Edit adds a blank page between two pages
func (app *ReactAppWrapper) insertPage(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxSavePageBody)
	var req insertPageReq
	if err := c.ShouldBindJSON(&req); err != nil || (req.AfterPageID == "" && req.BeforePageID == "") {
		badReq(c, "body must be {doc_id, after_page_id, before_page_id, page_id, rm: base64} with at least one neighbour")
		return
	}
	err := app.organizer.InsertPage(userID(c), req.DocID, req.AfterPageID, req.BeforePageID, req.PageID, req.RM)
	app.pageOpResult(c, err, gin.H{"page_id": req.PageID, "hash": hexSHA256(req.RM)})
}

type pageStateReq struct {
	DocID  string `json:"doc_id" binding:"required"`
	PageID string `json:"page_id" binding:"required"`
}

// removePage POST pages/remove / restorePage POST pages/restore: rm Edit
// hides a page the way the tablet deletes one (its ink stays), or brings it back
func (app *ReactAppWrapper) removePage(c *gin.Context)  { app.setPageDeleted(c, true) }
func (app *ReactAppWrapper) restorePage(c *gin.Context) { app.setPageDeleted(c, false) }

func (app *ReactAppWrapper) setPageDeleted(c *gin.Context, deleted bool) {
	var req pageStateReq
	if err := c.ShouldBindJSON(&req); err != nil {
		badReq(c, "body must be {doc_id, page_id}")
		return
	}
	err := app.organizer.SetPageDeleted(userID(c), req.DocID, req.PageID, deleted)
	app.pageOpResult(c, err, gin.H{"page_id": req.PageID, "removed": deleted})
}

func (app *ReactAppWrapper) pageOpResult(c *gin.Context, err error, ok gin.H) {
	switch {
	case errors.Is(err, autoorganize.ErrNotRM), errors.Is(err, autoorganize.ErrNotNotebook):
		badReq(c, err.Error())
	case errors.Is(err, autoorganize.ErrVanished), errors.Is(err, autoorganize.ErrNoSuchPage):
		c.AbortWithStatusJSON(http.StatusNotFound, viewmodel.NewErrorResponse(err.Error()))
	case errors.Is(err, autoorganize.ErrPageChanged), errors.Is(err, autoorganize.ErrPageExists),
		errors.Is(err, autoorganize.ErrLastPage):
		c.AbortWithStatusJSON(http.StatusConflict, viewmodel.NewErrorResponse(err.Error()))
	case err != nil:
		app.autoOrganizeError(c, err)
	default:
		c.JSON(http.StatusOK, ok)
	}
}

func hexSHA256(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}
