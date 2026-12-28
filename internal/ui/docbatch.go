package ui

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sync"

	"github.com/ddvk/rmfakecloud/internal/autoorganize"
	"github.com/ddvk/rmfakecloud/internal/common"
	"github.com/ddvk/rmfakecloud/internal/storage/models"
	"github.com/ddvk/rmfakecloud/internal/ui/viewmodel"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// The file list acts on several items at once: move (also to and from the
// Trash), delete for good, and document tags. One request is one commit and
// one sync of the tablet, however many items it names.

// maxBatch items one request may name
const maxBatch = 1000

// trashedFromFile the per-user file of where items were before they went to
// the Trash (item id -> folder id): the tablet's metadata does not keep it.
// Only moves made through this API are known.
const trashedFromFile = "trashed-from.json"

var trashedFromMu sync.Mutex

func (app *ReactAppWrapper) trashedFromPath(uid string) string {
	return filepath.Join(app.cfg.DataDir, "users", common.SanitizeUid(uid), trashedFromFile)
}

func (app *ReactAppWrapper) loadTrashedFrom(uid string) map[string]string {
	m := map[string]string{}
	b, err := os.ReadFile(app.trashedFromPath(uid))
	if err == nil {
		err = json.Unmarshal(b, &m)
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		// only the "from" labels are lost: a restore then asks for the folder
		log.Warn("trashed-from file unreadable, starting over: ", err)
		return map[string]string{}
	}
	return m
}

// recordTrashed remembers where the items were when they went to the Trash,
// and forgets it when they left it. before: item id -> parent id. A failure is
// logged only: the move itself is done.
func (app *ReactAppWrapper) recordTrashed(uid string, before map[string]string, parent string) {
	trashedFromMu.Lock()
	defer trashedFromMu.Unlock()
	m := app.loadTrashedFrom(uid)
	changed := false
	for id, from := range before {
		if parent != trashParent {
			if _, ok := m[id]; ok {
				delete(m, id)
				changed = true
			}
		} else if from != trashParent {
			m[id] = from
			changed = true
		}
	}
	if !changed {
		return
	}
	b, err := json.Marshal(m)
	if err == nil {
		tmp := app.trashedFromPath(uid) + ".tmp"
		if err = os.WriteFile(tmp, b, 0o600); err == nil {
			err = os.Rename(tmp, app.trashedFromPath(uid))
		}
	}
	if err != nil {
		log.Error("cannot remember where trashed items were: ", err)
	}
}

// walkEntries calls f for every item with its parent's id
func walkEntries(entries []viewmodel.Entry, parent string, f func(id, parent string, isFolder bool)) {
	for _, e := range entries {
		switch v := e.(type) {
		case *viewmodel.Directory:
			f(v.ID, parent, true)
			walkEntries(v.Entries, v.ID, f)
		case *viewmodel.Document:
			f(v.ID, parent, false)
		}
	}
}

// parentsOf the current parent of each id that exists
func (app *ReactAppWrapper) parentsOf(b backend, uid string, ids []string) map[string]string {
	out := map[string]string{}
	tree, err := b.GetDocumentTree(uid)
	if err != nil {
		log.Warn("cannot read where the items are: ", err)
		return out
	}
	want := map[string]bool{}
	for _, id := range ids {
		want[id] = true
	}
	note := func(id, parent string, _ bool) {
		if want[id] {
			out[id] = parent
		}
	}
	walkEntries(tree.Entries, "", note)
	walkEntries(tree.Trash, trashParent, note)
	return out
}

// addTrashedFrom sets TrashedFrom on the items of the Trash whose folder is
// known and still there
func (app *ReactAppWrapper) addTrashedFrom(uid string, tree *viewmodel.DocumentTree) {
	if len(tree.Trash) == 0 {
		return
	}
	trashedFromMu.Lock()
	m := app.loadTrashedFrom(uid)
	trashedFromMu.Unlock()
	folders := map[string]bool{"": true}
	walkEntries(tree.Entries, "", func(id, _ string, isFolder bool) {
		if isFolder {
			folders[id] = true
		}
	})
	for _, e := range tree.Trash {
		switch v := e.(type) {
		case *viewmodel.Directory:
			if from, ok := m[v.ID]; ok && folders[from] {
				v.TrashedFrom = &from
			}
		case *viewmodel.Document:
			if from, ok := m[v.ID]; ok && folders[from] {
				v.TrashedFrom = &from
			}
		}
	}
}

// moveDocs moves the items, remembers where trashed ones were and tells the
// tablet to sync
func (app *ReactAppWrapper) moveDocs(c *gin.Context, uid string, ids []string, parent string) error {
	b := app.getBackend(c)
	before := app.parentsOf(b, uid, ids)
	if err := b.MoveDocuments(uid, ids, parent); err != nil {
		return err
	}
	app.recordTrashed(uid, before, parent)
	b.Sync(uid)
	return nil
}

func validBatch(ids []string) bool {
	if len(ids) == 0 || len(ids) > maxBatch {
		return false
	}
	for _, id := range ids {
		if id == "" {
			return false
		}
	}
	return true
}

// moveDocuments POST documents/move {ids, parentId}
func (app *ReactAppWrapper) moveDocuments(c *gin.Context) {
	var req struct {
		IDs []string `json:"ids"`
		// ParentID a pointer: a forgotten one must not mean My files
		ParentID *string `json:"parentId"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || !validBatch(req.IDs) || req.ParentID == nil {
		badReq(c, "body must be {ids: [..], parentId: \"\" | \"trash\" | a folder id}")
		return
	}
	if err := app.moveDocs(c, userID(c), req.IDs, *req.ParentID); err != nil {
		badReq(c, err.Error())
		return
	}
	c.JSON(http.StatusOK, gin.H{"moved": len(req.IDs)})
}

// purgeDocuments POST documents/purge {ids}: deletes items of the Trash for
// good. Web login only: an agent's delete is always recoverable.
func (app *ReactAppWrapper) purgeDocuments(c *gin.Context) {
	if viaAPIToken(c) {
		c.AbortWithStatusJSON(http.StatusForbidden, viewmodel.NewErrorResponse("the API token cannot delete for good"))
		return
	}
	var req struct {
		IDs []string `json:"ids"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || !validBatch(req.IDs) {
		badReq(c, "body must be {ids: [..]}")
		return
	}
	uid, b := userID(c), app.getBackend(c)
	before := app.parentsOf(b, uid, req.IDs)
	if err := b.PurgeDocuments(uid, req.IDs); err != nil {
		badReq(c, err.Error())
		return
	}
	app.recordTrashed(uid, before, "") // gone: forget where they were
	b.Sync(uid)
	c.JSON(http.StatusOK, gin.H{"purged": len(req.IDs)})
}

// docsTags answer of POST documents/tags
type docsTags struct {
	// Docs the document tags of each document, as the tablet spells them
	Docs map[string][]string `json:"docs"`
	// Failed why a document was skipped, by id (a folder has no tags)
	Failed map[string]string `json:"failed"`
}

// editTagsOfDocuments POST documents/tags {ids, add?, remove?}: document tags
// of several documents. Without add and remove it only reads them.
func (app *ReactAppWrapper) editTagsOfDocuments(c *gin.Context) {
	var req struct {
		IDs    []string `json:"ids"`
		Add    []string `json:"add"`
		Remove []string `json:"remove"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || !validBatch(req.IDs) {
		badReq(c, "body must be {ids: [..], add: [..], remove: [..]}")
		return
	}
	add, ok1 := cleanTags(req.Add)
	remove, ok2 := cleanTags(req.Remove)
	if !ok1 || !ok2 {
		badReq(c, "a tag cannot be blank")
		return
	}
	if app.blobs == nil {
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, viewmodel.NewErrorResponse("tags are not available"))
		return
	}
	uid := userID(c)
	out := docsTags{Docs: map[string][]string{}, Failed: map[string]string{}}
	tree, err := cachedTree(app.blobs, uid)
	if err != nil {
		app.autoOrganizeError(c, err)
		return
	}
	docs := make([]string, 0, len(req.IDs))
	for _, id := range req.IDs {
		d, err := tree.FindDoc(id)
		switch {
		case err != nil:
			out.Failed[id] = autoorganize.ErrVanished.Error()
		case d.CollectionType == common.CollectionType:
			out.Failed[id] = "a folder has no tags"
		default:
			docs = append(docs, id)
		}
	}
	if len(add)+len(remove) > 0 && len(docs) > 0 {
		failed, err := app.organizer.EditDocsTags(uid, docs, add, remove)
		if err != nil {
			app.autoOrganizeError(c, err)
			return
		}
		for id, err := range failed {
			out.Failed[id] = err.Error()
		}
		if tree, err = cachedTree(app.blobs, uid); err != nil {
			app.autoOrganizeError(c, err)
			return
		}
	}
	for _, id := range docs {
		tags, err := ownTags(app.blobs, uid, tree, id)
		if err != nil {
			if out.Failed[id] == "" {
				out.Failed[id] = err.Error()
			}
			continue
		}
		out.Docs[id] = tags
	}
	c.JSON(http.StatusOK, out)
}

// ownTags the document tags of docID, from its .content
func ownTags(src renderSource, uid string, tree *models.HashTree, docID string) ([]string, error) {
	d, err := tree.FindDoc(docID)
	if err != nil {
		return nil, autoorganize.ErrVanished
	}
	for _, f := range d.Files {
		if !f.IsContent() {
			continue
		}
		r, err := src.BlobStorage(uid).GetReader(f.Hash)
		if err != nil {
			return nil, err
		}
		defer r.Close()
		b, err := io.ReadAll(r)
		if err != nil {
			return nil, err
		}
		tags, _, err := rawTags(b)
		return tags, err
	}
	return []string{}, nil
}
