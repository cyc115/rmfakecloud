package ui

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/ddvk/rmfakecloud/internal/autoorganize"
	"github.com/ddvk/rmfakecloud/internal/common"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	log "github.com/sirupsen/logrus"
)

// Filters of the file list the user saved, per user, so every browser has them.
// Only the web UI knows them: the tablet does not.

const savedFiltersFile = "saved-filters.json"

// maxSavedFilters one user may keep
const maxSavedFilters = 50

var savedFiltersMu sync.Mutex

// savedFilter a named filter of one folder, its subfolders included
type savedFilter struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// FolderID "" = My Files
	FolderID string `json:"folderId"`
	// Status "", "unread", "reading" or "finished"
	Status string `json:"status"`
	// Tags normalised; a document has to have all of them
	Tags []string `json:"tags"`
}

func (app *ReactAppWrapper) savedFiltersPath(uid string) string {
	return filepath.Join(app.cfg.DataDir, "users", common.SanitizeUid(uid), savedFiltersFile)
}

// loadSavedFilters an unreadable file is an error: starting over would delete
// what the user named
func (app *ReactAppWrapper) loadSavedFilters(uid string) ([]savedFilter, error) {
	list := []savedFilter{}
	b, err := os.ReadFile(app.savedFiltersPath(uid))
	if errors.Is(err, os.ErrNotExist) {
		return list, nil
	}
	if err == nil {
		err = json.Unmarshal(b, &list)
	}
	return list, err
}

// saveSavedFilters writes the file atomically (tmp + rename)
func (app *ReactAppWrapper) saveSavedFilters(uid string, list []savedFilter) error {
	b, err := json.Marshal(list)
	if err != nil {
		return err
	}
	path := app.savedFiltersPath(uid)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(path+".tmp", b, 0o644); err != nil {
		return err
	}
	return os.Rename(path+".tmp", path)
}

// listSavedFilters GET filters
func (app *ReactAppWrapper) listSavedFilters(c *gin.Context) {
	savedFiltersMu.Lock()
	list, err := app.loadSavedFilters(userID(c))
	savedFiltersMu.Unlock()
	if err != nil {
		log.Error("saved filters: ", err)
		c.AbortWithStatus(http.StatusInternalServerError)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"filters": list})
}

// saveFilter POST filters {name, folderId, status, tags}. A filter that is
// already saved gets the new name.
func (app *ReactAppWrapper) saveFilter(c *gin.Context) {
	uid := userID(c)
	var f savedFilter
	if err := c.ShouldBindJSON(&f); err != nil {
		badReq(c, "invalid body")
		return
	}
	f.Name = strings.TrimSpace(f.Name)
	if f.Name == "" || len(f.Name) > 200 {
		badReq(c, "name must have 1 to 200 bytes")
		return
	}
	if !slices.Contains([]string{"", "unread", "reading", "finished"}, f.Status) {
		badReq(c, "status must be unread, reading, finished or empty")
		return
	}
	tags := []string{}
	for _, t := range f.Tags {
		if t = autoorganize.NormalizeTag(t); t != "" {
			tags = append(tags, t)
		}
	}
	slices.Sort(tags)
	f.Tags = slices.Compact(tags)
	if f.Status == "" && len(f.Tags) == 0 {
		badReq(c, "a filter needs a status or a tag")
		return
	}
	savedFiltersMu.Lock()
	defer savedFiltersMu.Unlock()
	list, err := app.loadSavedFilters(uid)
	if err == nil {
		i := slices.IndexFunc(list, func(o savedFilter) bool {
			return o.FolderID == f.FolderID && o.Status == f.Status && slices.Equal(o.Tags, f.Tags)
		})
		if i >= 0 {
			f.ID = list[i].ID
			list[i] = f
		} else {
			if len(list) >= maxSavedFilters {
				badReq(c, "too many saved filters")
				return
			}
			f.ID = uuid.NewString()
			list = append(list, f)
		}
		err = app.saveSavedFilters(uid, list)
	}
	if err != nil {
		log.Error("saved filters: ", err)
		c.AbortWithStatus(http.StatusInternalServerError)
		return
	}
	c.JSON(http.StatusOK, f)
}

// deleteFilter DELETE filters/:filterid; the documents stay as they are
func (app *ReactAppWrapper) deleteFilter(c *gin.Context) {
	uid, id := userID(c), c.Param("filterid")
	savedFiltersMu.Lock()
	defer savedFiltersMu.Unlock()
	list, err := app.loadSavedFilters(uid)
	if err == nil {
		kept := slices.DeleteFunc(list, func(f savedFilter) bool { return f.ID == id })
		if len(kept) == len(list) {
			c.AbortWithStatus(http.StatusNotFound)
			return
		}
		err = app.saveSavedFilters(uid, kept)
	}
	if err != nil {
		log.Error("saved filters: ", err)
		c.AbortWithStatus(http.StatusInternalServerError)
		return
	}
	c.Status(http.StatusNoContent)
}
