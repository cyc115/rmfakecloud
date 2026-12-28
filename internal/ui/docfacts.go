package ui

import (
	"io"
	"sync"
	"time"

	"github.com/ddvk/rmfakecloud/internal/autoorganize"
	"github.com/ddvk/rmfakecloud/internal/storage/models"
	"github.com/ddvk/rmfakecloud/internal/ui/viewmodel"
	log "github.com/sirupsen/logrus"
)

// The file list shows and filters by each document's tags and how far it was
// read. Both need the document's .content, which is only read once per version:
// blobs are named by their hash and never change.

// contentFacts what the file list needs from one .content
type contentFacts struct {
	tags  []string
	pages int
}

// factsCache user -> .content hash -> its facts, holding the hashes of the last
// listing; guarded by factsMu
type factsCache map[string]map[string]contentFacts

var factsMu sync.Mutex

// readFacts parses one .content blob
func readFacts(src renderSource, uid, hash string) (contentFacts, error) {
	r, err := src.BlobStorage(uid).GetReader(hash)
	if err != nil {
		return contentFacts{}, err
	}
	defer r.Close()
	b, err := io.ReadAll(r)
	if err != nil {
		return contentFacts{}, err
	}
	tags, _, err := rawTags(b)
	if err != nil {
		return contentFacts{}, err
	}
	return contentFacts{tags: tags, pages: autoorganize.ParseContent(b).PageCount}, nil
}

// readingOf where a PDF or EPUB of pages pages was left: the newer of the web
// viewer's and the tablet's position. Page 0: never opened, and then pages may
// be 0 too (the tablet counts them when it first opens the document).
func readingOf(d *models.HashDoc, pages int, web map[string]viewPos) *viewmodel.Reading {
	if d.PayloadType != "pdf" && d.PayloadType != "epub" {
		return nil
	}
	var w *viewPos
	if p, ok := web[d.EntryName]; ok {
		w = &p
		if pages < 1 { // uploaded here and never opened on the tablet, which counts the pages
			pages = p.Pages
		}
	}
	page, at, ok := docPos(d)
	pos := pickViewPos(w, page, at, ok)
	if pages < 1 && pos.Page > 0 {
		return nil
	}
	return &viewmodel.Reading{Page: min(pos.Page, pages), Pages: pages}
}

// addDocFacts sets Tags and Reading on the documents of the tree. A document
// whose .content cannot be read has neither; the list still works.
func (app *ReactAppWrapper) addDocFacts(uid string, tree *viewmodel.DocumentTree) {
	if app.blobs == nil {
		return
	}
	hashes, err := cachedTree(app.blobs, uid)
	if err != nil {
		log.Warn("file list without tags and progress: ", err)
		return
	}
	viewPosMu.Lock()
	web, err := app.loadViewPos(uid)
	viewPosMu.Unlock()
	if err != nil {
		log.Warn("file list without the web viewer's positions: ", err)
	}

	factsMu.Lock()
	defer factsMu.Unlock()
	known, start := app.facts[uid], time.Now()
	seen, read := make(map[string]contentFacts, len(hashes.Docs)), 0
	type docFacts struct {
		tags    []string
		reading *viewmodel.Reading
	}
	byDoc := make(map[string]docFacts, len(hashes.Docs))
	for _, d := range hashes.Docs {
		for _, f := range d.Files {
			if !f.IsContent() {
				continue
			}
			facts, ok := known[f.Hash]
			if !ok {
				if facts, err = readFacts(app.blobs, uid, f.Hash); err != nil {
					log.WithField("doc_id", d.EntryName).Warn("file list: cannot read .content: ", err)
					break
				}
				read++
			}
			seen[f.Hash] = facts
			byDoc[d.EntryName] = docFacts{facts.tags, readingOf(d, facts.pages, web)}
			break
		}
	}
	if app.facts == nil {
		app.facts = factsCache{}
	}
	app.facts[uid] = seen
	if read > 20 {
		log.Infof("file list: read %d .content blobs in %s", read, time.Since(start))
	}

	var set func(entries []viewmodel.Entry)
	set = func(entries []viewmodel.Entry) {
		for _, e := range entries {
			switch v := e.(type) {
			case *viewmodel.Directory:
				set(v.Entries)
			case *viewmodel.Document:
				v.Tags, v.Reading = byDoc[v.ID].tags, byDoc[v.ID].reading
			}
		}
	}
	set(tree.Entries)
	set(tree.Trash)
}
