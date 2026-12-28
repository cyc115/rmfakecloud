package autoorganize

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"

	"github.com/ddvk/rmfakecloud/internal/storage/fs"
	"github.com/ddvk/rmfakecloud/internal/storage/models"
)

// First ink on a PDF page. A page nobody has written on has no .rm entry, so
// SavePage (which replaces one) cannot serve it.

// ErrNotPDF the document is not a PDF: another fileType, or no .pdf file
var ErrNotPDF = errors.New("document is not a PDF")

// ErrBadContent the .content sent with the first ink cannot be used
var ErrBadContent = errors.New("bad content")

// ErrContentChanged the document's .content is not the one the caller read
var ErrContentChanged = errors.New("document content changed since it was read")

// ErrHasPageList the document already has a page list; a new .content is only
// for PDFs that have none
var ErrHasPageList = errors.New("document already has a page list")

// newPageIDRe a page id the caller made up: it becomes a line of the document
// index, so no separators or newlines
var newPageIDRe = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)

// checkFirstInkContent the caller's new .content: a JSON object of a PDF with
// pageID live in its page list
func checkFirstInkContent(content []byte, pageID string) error {
	if !json.Valid(content) {
		return fmt.Errorf("%w: not JSON", ErrBadContent)
	}
	if ParseContent(content).FileType != "pdf" {
		return fmt.Errorf("%w: fileType is not pdf", ErrBadContent)
	}
	if !newPageIDRe.MatchString(pageID) || !livePage(content, pageID) {
		return fmt.Errorf("%w: page_id is not a live page of its page list", ErrBadContent)
	}
	return nil
}

// hasPageList .content carries cPages.pages (even an empty one) or a
// non-empty flat pages list; the server writes "pages": [] for an upload the
// tablet has not opened yet. An unknown shape counts as a list: leave it alone.
func hasPageList(raw []byte) (bool, error) {
	m := map[string]any{}
	if err := json.Unmarshal(raw, &m); err != nil {
		return false, fmt.Errorf("cannot parse content: %w", err)
	}
	if v := m["cPages"]; v != nil {
		cp, ok := v.(map[string]any)
		if !ok || cp["pages"] != nil {
			return true, nil
		}
	}
	if v := m["pages"]; v != nil {
		l, ok := v.([]any)
		return !ok || len(l) > 0, nil
	}
	return false, nil
}

// firstInk adds rm as the .rm entry of pageID in the PDF docID, only while the
// page has none, under fs.UpdateTree: every check runs again on a generation
// conflict, so ink the tablet uploads first wins (ErrPageChanged). content
// (nil = leave .content alone) replaces a .content that has no page list and
// still has the hash baseContentHash. The blobs are written before the root,
// so a crash in between leaves the document as it was. changed is false when
// the page already has these bytes (a retry of a write that landed).
func firstInk(tree *models.HashTree, bs *fs.LocalBlobStorage, docID, pageID string, rm, content []byte, baseContentHash string, nowMs int64) (newHash string, changed bool, err error) {
	newHash = sha256Hex(rm)
	entryName := docID + "/" + pageID + ".rm"
	retry := false
	err = fs.UpdateTree(tree, bs, func(t *models.HashTree) error {
		if retry {
			// UpdateTree ignores a failed Mirror, and Mirror a failed document.
			// The tree would then still hold this write's own entry, which must
			// not read as "already landed": build the document afresh.
			_ = t.Remove(docID) // an error only says it is gone
			t.Hash = ""
			if _, err := t.Mirror(bs); err != nil {
				return fmt.Errorf("cannot re-read the tree: %w", err)
			}
		}
		retry = true
		doc, err := t.FindDoc(docID)
		if err != nil || doc.Deleted {
			return ErrVanished
		}
		var meta, contentFile, pdf, page *models.HashEntry
		for _, f := range doc.Files {
			switch {
			case f.IsMetadata():
				meta = f
			case f.IsContent():
				contentFile = f
			case f.EntryName == docID+".pdf":
				pdf = f
			case f.EntryName == entryName:
				page = f
			}
		}
		if meta == nil {
			return errors.New("document has no metadata entry")
		}
		if contentFile == nil || pdf == nil {
			return ErrNotPDF
		}
		raw, err := readBlob(bs, contentFile.Hash)
		if err != nil {
			return fmt.Errorf("cannot read content: %w", err)
		}
		if ParseContent(raw).FileType != "pdf" { // an EPUB carries a .pdf file too
			return ErrNotPDF
		}
		live := livePage(raw, pageID)
		if content == nil && !live {
			return ErrNoPage
		}
		if page != nil {
			if live && page.Hash == newHash {
				return errPageUnchanged
			}
			return ErrPageChanged
		}
		if content != nil {
			if contentFile.Hash != baseContentHash {
				return ErrContentChanged
			}
			has, err := hasPageList(raw)
			if err != nil {
				return err
			}
			if has {
				return ErrHasPageList
			}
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
		if content != nil {
			contentHash := sha256Hex(content)
			if err := bs.Write(contentHash, bytes.NewReader(content)); err != nil {
				return err
			}
			contentFile.Hash = contentHash
			contentFile.Size = int64(len(content))
		}
		doc.Version = version
		meta.Size = int64(len(patchedMeta))
		if err := doc.AddFile(models.NewHashEntry(newHash, entryName, int64(len(rm)))); err != nil {
			return err
		}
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

// FirstInk writes the first ink (rm, from rm-pages) on a PDF page that has no
// .rm yet, then tells the tablet to sync. A PDF the tablet never opened has no
// page list: the caller then also sends the .content to give it, with the hash
// of the .content it read. Waits for a running sweep. Returns the page's blob
// hash.
func (s *Service) FirstInk(uid, docID, pageID string, rm, content []byte, baseContentHash string) (string, error) {
	if !bytes.HasPrefix(rm, rmV6Header) {
		return "", ErrNotRM
	}
	if (content != nil) != (baseContentHash != "") {
		return "", fmt.Errorf("%w: content and base_content_hash go together", ErrBadContent)
	}
	if content != nil {
		if err := checkFirstInkContent(content, pageID); err != nil {
			return "", err
		}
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
	hash, changed, err := firstInk(tree, s.storage.BlobStorage(uid), docID, pageID, rm, content, baseContentHash, s.Now().UnixMilli())
	if err != nil {
		return "", err
	}
	if changed {
		s.notifier.NotifySync(uid, SourceID)
	}
	return hash, nil
}
