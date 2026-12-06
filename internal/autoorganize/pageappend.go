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

// ErrPageExists the new page id is already a page of the document, with
// other bytes than the caller sent
var ErrPageExists = errors.New("page id already in use")

// ErrNotNotebook the document has no cPages page list to append to
var ErrNotNotebook = errors.New("document has no cPages page list")

const idxDigits = "0123456789abcdefghijklmnopqrstuvwxyz"

// idxAfter a page idx that sorts after last, in the tablet's style: the last
// character bumped ("gb" -> "gc"), or "n" appended after a "z" ("gz" ->
// "gzn", still below "ha"). Never ends in "0".
func idxAfter(last string) string {
	if last == "" {
		return "ba"
	}
	c := last[len(last)-1]
	i := strings.IndexByte(idxDigits, c)
	if i < 0 || i == len(idxDigits)-1 {
		return last + "n"
	}
	return last[:len(last)-1] + string(idxDigits[i+1])
}

// patchContentAppendPage adds pageID to cPages.pages after the last live page,
// which must be afterID (else ErrPageChanged): idx after the highest idx of
// any page (deleted ones too, so a new key never collides), "modifed" nowMs,
// the template of afterID; pageCount is the live count. Every other key is
// kept exactly.
func patchContentAppendPage(raw []byte, afterID, pageID string, nowMs int64) ([]byte, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	m := map[string]any{}
	if err := dec.Decode(&m); err != nil {
		return nil, fmt.Errorf("cannot parse content: %w", err)
	}
	cp, _ := m["cPages"].(map[string]any)
	items, ok := cp["pages"].([]any)
	if !ok {
		return nil, ErrNotNotebook
	}
	type live struct {
		idx string
		p   map[string]any
	}
	var lives []live
	maxIdx := ""
	for _, it := range items {
		p, _ := it.(map[string]any)
		if p == nil {
			continue
		}
		ix, _ := p["idx"].(map[string]any)
		v, _ := ix["value"].(string)
		if v > maxIdx {
			maxIdx = v
		}
		if id, _ := p["id"].(string); id == pageID {
			return nil, ErrPageExists
		}
		if !deletedFlag(p["deleted"]) {
			lives = append(lives, live{v, p})
		}
	}
	sort.SliceStable(lives, func(i, j int) bool { return lives[i].idx < lives[j].idx })
	if len(lives) == 0 || lives[len(lives)-1].p["id"] != afterID {
		return nil, ErrPageChanged
	}
	page := map[string]any{
		"id":      pageID,
		"idx":     map[string]any{"timestamp": "1:2", "value": idxAfter(maxIdx)},
		"modifed": strconv.FormatInt(nowMs, 10),
	}
	if t, ok := lives[len(lives)-1].p["template"].(map[string]any); ok {
		page["template"] = map[string]any{"timestamp": "1:2", "value": t["value"]}
	}
	cp["pages"] = append(items, page)
	m["pageCount"] = len(lives) + 1
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(m); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}

// appendPage adds a new last page pageID with .rm rm to docID, under
// fs.UpdateTree, only while afterID is still the document's last live page
// (the check runs again on every generation conflict). changed is false when
// the page is already there with these bytes (a retried append).
func appendPage(tree *models.HashTree, bs *fs.LocalBlobStorage, docID, afterID, pageID string, rm []byte, nowMs int64) (newHash string, changed bool, err error) {
	newHash = sha256Hex(rm)
	entryName := docID + "/" + pageID + ".rm"
	err = fs.UpdateTree(tree, bs, func(t *models.HashTree) error {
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
			case f.EntryName == entryName:
				if f.Hash == newHash {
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
		patched, err := patchContentAppendPage(raw, afterID, pageID, nowMs)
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
		if err := bs.Write(newHash, bytes.NewReader(rm)); err != nil {
			return err
		}
		contentHash := sha256Hex(patched)
		if err := bs.Write(contentHash, bytes.NewReader(patched)); err != nil {
			return err
		}
		content.Hash = contentHash
		content.Size = int64(len(patched))
		if err := doc.AddFile(models.NewHashEntry(newHash, entryName, int64(len(rm)))); err != nil {
			return err
		}
		doc.Version = version
		meta.Size = int64(len(patchedMeta))
		return fs.CommitDocMetadata(t, doc, bs, sha256Hex(patchedMeta), bytes.NewReader(patchedMeta))
	})
	if errors.Is(err, errPageUnchanged) {
		return newHash, false, nil
	}
	if err != nil {
		return "", false, err
	}
	return newHash, true, nil
}

// AppendPage adds a new last page (an AI-written daily page from rm-pages)
// to a notebook only while afterID is still its last live page, then tells
// the tablet to sync. Waits for a running sweep. Returns the page's blob hash.
func (s *Service) AppendPage(uid, docID, afterID, pageID string, rm []byte) (string, error) {
	if !bytes.HasPrefix(rm, rmV6Header) {
		return "", ErrNotRM
	}
	if err := s.checkSync15(uid); err != nil {
		return "", err
	}
	ul := s.loop(uid)
	ul.sweepMu.Lock()
	defer ul.sweepMu.Unlock()
	tree, err := s.storage.GetCachedTree(uid)
	if err != nil {
		return "", err
	}
	hash, changed, err := appendPage(tree, s.storage.BlobStorage(uid), docID, afterID, pageID, rm, s.Now().UnixMilli())
	if err != nil {
		return "", err
	}
	if changed {
		s.notifier.NotifySync(uid, SourceID)
	}
	return hash, nil
}
