package autoorganize

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/ddvk/rmfakecloud/internal/storage/fs"
	"github.com/ddvk/rmfakecloud/internal/storage/models"
)

// Page operations for rm Edit (the web viewer's Write mode): insert a blank
// page anywhere, remove a page and put it back. Removing does what the
// tablet does: the page's cPages entry gets a "deleted" mark, and its .rm
// stays, so a removed page can always be restored where it was.

// ErrLastPage the document's only live page cannot be removed
var ErrLastPage = errors.New("cannot remove the last page")

// ErrNoSuchPage the page id is not in the document's page list (or not in
// the state the operation needs: live to remove, removed to restore)
var ErrNoSuchPage = errors.New("no such page")

// idxBetween a page idx that sorts strictly between a and b ("" for b = no
// upper bound, "" for a = before everything), over the tablet's digits
// 0-9a-z; never ends in "0", so another idx always fits below it.
func idxBetween(a, b string) string {
	digit := func(s string, i int) int {
		if i < len(s) {
			if d := strings.IndexByte(idxDigits, s[i]); d >= 0 {
				return d
			}
		}
		return 0
	}
	open := b == "" // no upper bound left
	var out []byte
	for i := 0; ; i++ {
		lo := digit(a, i)
		hi := len(idxDigits)
		if !open {
			hi = digit(b, i)
		}
		if hi-lo > 1 {
			return string(append(out, idxDigits[(lo+hi)/2]))
		}
		out = append(out, idxDigits[lo])
		if hi-lo == 1 {
			open = true // out < b already; any suffix above a's works
		}
		if i > 64 {
			return string(out) + "n" // only for malformed input
		}
	}
}

type contentPage struct {
	id  string
	idx string
	p   map[string]any
}

// pageList the cPages entries of a .content, sorted by idx, and the decoded
// document (to patch and encode again)
func pageList(raw []byte) (map[string]any, []contentPage, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	m := map[string]any{}
	if err := dec.Decode(&m); err != nil {
		return nil, nil, fmt.Errorf("cannot parse content: %w", err)
	}
	cp, _ := m["cPages"].(map[string]any)
	items, ok := cp["pages"].([]any)
	if !ok {
		return nil, nil, ErrNotNotebook
	}
	var pages []contentPage
	for _, it := range items {
		p, _ := it.(map[string]any)
		if p == nil {
			continue
		}
		id, _ := p["id"].(string)
		ix, _ := p["idx"].(map[string]any)
		v, _ := ix["value"].(string)
		pages = append(pages, contentPage{id, v, p})
	}
	sort.SliceStable(pages, func(i, j int) bool { return pages[i].idx < pages[j].idx })
	return m, pages, nil
}

// nextStamp a CRDT timestamp ("author:counter") above every one in the page
// list, so a value set now wins over what the tablet holds
func nextStamp(pages []contentPage) string {
	max := 2
	var walk func(v any)
	walk = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			if ts, ok := x["timestamp"].(string); ok {
				if i := strings.LastIndexByte(ts, ':'); i >= 0 {
					if n, err := strconv.Atoi(ts[i+1:]); err == nil && n > max {
						max = n
					}
				}
			}
			for _, y := range x {
				walk(y)
			}
		case []any:
			for _, y := range x {
				walk(y)
			}
		}
	}
	for _, p := range pages {
		walk(p.p)
	}
	return "1:" + strconv.Itoa(max+1)
}

func encodeContent(m map[string]any, pages []contentPage) ([]byte, error) {
	live := 0
	for _, p := range pages {
		if !deletedFlag(p.p["deleted"]) {
			live++
		}
	}
	m["pageCount"] = live
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(m); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}

// patchContentInsertPage adds pageID between the live pages afterID and
// beforeID ("" = the start / the end), which must still be neighbours (else
// ErrPageChanged). The new page takes the template of a neighbour (afterID,
// else beforeID); it has no .rm until something is written on it.
func patchContentInsertPage(raw []byte, afterID, beforeID, pageID string, nowMs int64) ([]byte, error) {
	m, pages, err := pageList(raw)
	if err != nil {
		return nil, err
	}
	var live []contentPage
	taken := map[string]bool{}
	for _, p := range pages {
		if p.id == pageID {
			return nil, ErrPageExists
		}
		taken[p.idx] = true
		if !deletedFlag(p.p["deleted"]) {
			live = append(live, p)
		}
	}
	at := -1 // position in live of the page after which to insert (-1 = start)
	if afterID != "" {
		for i, p := range live {
			if p.id == afterID {
				at = i
			}
		}
		if at < 0 {
			return nil, ErrPageChanged
		}
	}
	next := ""
	if at+1 < len(live) {
		next = live[at+1].id
	}
	if next != beforeID {
		return nil, ErrPageChanged
	}
	lo, hi := "", ""
	if at >= 0 {
		lo = live[at].idx
	}
	if next != "" {
		hi = live[at+1].idx
	}
	// a removed page may sit between the two; stay clear of every idx in use
	for _, p := range pages {
		if p.idx > lo && (hi == "" || p.idx < hi) {
			lo = p.idx
		}
	}
	idx := idxBetween(lo, hi)
	for taken[idx] {
		idx = idxBetween(idx, hi)
	}
	stamp := nextStamp(pages)
	page := map[string]any{
		"id":      pageID,
		"idx":     map[string]any{"timestamp": stamp, "value": idx},
		"modifed": strconv.FormatInt(nowMs, 10),
	}
	var tmpl map[string]any
	if at >= 0 {
		tmpl, _ = live[at].p["template"].(map[string]any)
	} else if len(live) > 0 {
		tmpl, _ = live[0].p["template"].(map[string]any)
	}
	if tmpl != nil {
		page["template"] = map[string]any{"timestamp": stamp, "value": tmpl["value"]}
	}
	cp := m["cPages"].(map[string]any)
	cp["pages"] = append(cp["pages"].([]any), page)
	pages = append(pages, contentPage{pageID, idx, page})
	return encodeContent(m, pages)
}

// patchContentSetDeleted removes (deleted) or restores pageID: the tablet's
// own "deleted" mark, set or cleared with a timestamp above every other in
// the page list. Removing needs a live page that is not the only one;
// restoring needs a removed page.
func patchContentSetDeleted(raw []byte, pageID string, deleted bool, nowMs int64) ([]byte, error) {
	m, pages, err := pageList(raw)
	if err != nil {
		return nil, err
	}
	var target *contentPage
	live := 0
	for i, p := range pages {
		if !deletedFlag(p.p["deleted"]) {
			live++
		}
		if p.id == pageID {
			target = &pages[i]
		}
	}
	if target == nil || deletedFlag(target.p["deleted"]) == deleted {
		return nil, ErrNoSuchPage
	}
	if deleted && live <= 1 {
		return nil, ErrLastPage
	}
	value := json.Number("0") // as the tablet writes it (deletedFlag reads json.Number)
	if deleted {
		value = "1"
	}
	target.p["deleted"] = map[string]any{"timestamp": nextStamp(pages), "value": value}
	target.p["modifed"] = strconv.FormatInt(nowMs, 10)
	return encodeContent(m, pages)
}

// patchDocContent runs patch on docID's .content under fs.UpdateTree (again
// on every generation conflict) and bumps the metadata version; with rm, it
// also adds the page file pageID.rm (errPageUnchanged when it is already there
// with these bytes: a retry that landed).
func patchDocContent(tree *models.HashTree, bs *fs.LocalBlobStorage, docID, pageID string, rm []byte, nowMs int64, patch func([]byte) ([]byte, error)) error {
	entryName := docID + "/" + pageID + ".rm"
	return fs.UpdateTree(tree, bs, func(t *models.HashTree) error {
		doc, err := t.FindDoc(docID)
		if err != nil || doc.Deleted {
			return ErrVanished
		}
		var meta, content *models.HashEntry
		for _, f := range doc.Files {
			switch {
			case f.IsMetadata():
				meta = f
			case f.IsContent():
				content = f
			case rm != nil && f.EntryName == entryName:
				if f.Hash == sha256Hex(rm) {
					return errPageUnchanged
				}
				return ErrPageExists
			}
		}
		if meta == nil || content == nil {
			return errors.New("document has no metadata or content entry")
		}
		raw, err := readBlob(bs, content.Hash)
		if err != nil {
			return fmt.Errorf("cannot read content: %w", err)
		}
		patched, err := patch(raw)
		if err != nil {
			return err
		}
		rawMeta, err := readBlob(bs, meta.Hash)
		if err != nil {
			return fmt.Errorf("cannot read metadata: %w", err)
		}
		version := doc.Version + 1
		patchedMeta, err := patchMetadataEdit(rawMeta, version, nowMs)
		if err != nil {
			return err
		}
		if rm != nil {
			if err := bs.Write(sha256Hex(rm), bytes.NewReader(rm)); err != nil {
				return err
			}
			if err := doc.AddFile(models.NewHashEntry(sha256Hex(rm), entryName, int64(len(rm)))); err != nil {
				return err
			}
		}
		contentHash := sha256Hex(patched)
		if err := bs.Write(contentHash, bytes.NewReader(patched)); err != nil {
			return err
		}
		content.Hash = contentHash
		content.Size = int64(len(patched))
		doc.Version = version
		meta.Size = int64(len(patchedMeta))
		return fs.CommitDocMetadata(t, doc, bs, sha256Hex(patchedMeta), bytes.NewReader(patchedMeta))
	})
}

func (s *Service) pageOp(uid, docID, pageID string, rm []byte, patch func(raw []byte, nowMs int64) ([]byte, error)) error {
	if rm != nil && !bytes.HasPrefix(rm, rmV6Header) {
		return ErrNotRM
	}
	if err := s.checkSync15(uid); err != nil {
		return err
	}
	ul := s.loop(uid)
	ul.sweepMu.Lock()
	defer ul.sweepMu.Unlock()
	tree, err := s.storage.GetCachedTree(uid)
	if err != nil {
		return err
	}
	now := s.Now().UnixMilli()
	err = patchDocContent(tree, s.storage.BlobStorage(uid), docID, pageID, rm, now, func(raw []byte) ([]byte, error) {
		return patch(raw, now)
	})
	if errors.Is(err, errPageUnchanged) {
		return nil
	}
	if err != nil {
		return err
	}
	s.notifier.NotifySync(uid, SourceID)
	return nil
}

// InsertPage adds page pageID with .rm rm (rm-pages sends an empty page)
// between the live pages afterID and beforeID ("" = start / end) of a
// notebook, only while they are still neighbours, then tells the tablet to
// sync. A retry that already landed is a no-op.
func (s *Service) InsertPage(uid, docID, afterID, beforeID, pageID string, rm []byte) error {
	if rm == nil {
		return ErrNotRM
	}
	return s.pageOp(uid, docID, pageID, rm, func(raw []byte, now int64) ([]byte, error) {
		return patchContentInsertPage(raw, afterID, beforeID, pageID, now)
	})
}

// SetPageDeleted removes (deleted) or restores a page of a notebook; the
// page's ink stays either way. Tells the tablet to sync.
func (s *Service) SetPageDeleted(uid, docID, pageID string, deleted bool) error {
	return s.pageOp(uid, docID, pageID, nil, func(raw []byte, now int64) ([]byte, error) {
		return patchContentSetDeleted(raw, pageID, deleted, now)
	})
}
