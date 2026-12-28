package autoorganize

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"

	"github.com/ddvk/rmfakecloud/internal/storage/fs"
	"github.com/ddvk/rmfakecloud/internal/storage/models"
)

// ErrPageChanged the page's .rm blob is not the one the caller read: someone
// (the tablet, another agent) wrote it in between. The caller re-reads.
var ErrPageChanged = errors.New("page changed since it was read")

// ErrNotRM the bytes are not a v6 reMarkable lines file
var ErrNotRM = errors.New("not a reMarkable v6 .rm file")

// rmV6Header the first bytes of every v6 .rm file (rmscene writes the same)
var rmV6Header = []byte("reMarkable .lines file, version=6")

// errPageUnchanged the new bytes are the page's current bytes
var errPageUnchanged = errors.New("page already as wanted")

// patchMetadataEdit sets version and lastModified (ms string, as the tablet
// writes it); every other key is kept exactly
func patchMetadataEdit(raw []byte, version int, nowMs int64) ([]byte, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	m := map[string]any{}
	if err := dec.Decode(&m); err != nil {
		return nil, fmt.Errorf("cannot parse metadata: %w", err)
	}
	m["version"] = version
	m["lastModified"] = strconv.FormatInt(nowMs, 10)
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(m); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}

// rereadDoc builds docID afresh in t before a write is tried again after a
// generation conflict. fs.UpdateTree ignores a failed Mirror, and Mirror a
// failed document: the tree would then still hold this write's own entry,
// which must not read as "already landed".
func rereadDoc(t *models.HashTree, bs *fs.LocalBlobStorage, docID string) error {
	_ = t.Remove(docID) // an error only says it is gone
	t.Hash = ""
	if _, err := t.Mirror(bs); err != nil {
		return fmt.Errorf("cannot re-read the tree: %w", err)
	}
	return nil
}

// savePage replaces the .rm blob of pageID in docID with rm when the page's
// current blob hash is baseHash, under fs.UpdateTree: the check runs again on
// every generation conflict, so a tablet upload that lands first wins and
// this write returns ErrPageChanged. .content is not touched; the metadata
// version is bumped and lastModified set (an ink write is an edit).
// newHash is the page's blob hash afterwards; changed is false when rm was
// already the page's content.
func savePage(tree *models.HashTree, bs *fs.LocalBlobStorage, docID, pageID, baseHash string, rm []byte, nowMs int64) (newHash string, changed bool, err error) {
	newHash = sha256Hex(rm)
	entryName := docID + "/" + pageID + ".rm"
	retry := false
	err = fs.UpdateTree(tree, bs, func(t *models.HashTree) error {
		if retry {
			if err := rereadDoc(t, bs, docID); err != nil {
				return err
			}
		}
		retry = true
		doc, err := t.FindDoc(docID)
		if err != nil || doc.Deleted {
			return ErrVanished
		}
		var meta, content, page *models.HashEntry
		for _, f := range doc.Files {
			switch {
			case f.IsMetadata():
				meta = f
			case f.IsContent():
				content = f
			case f.EntryName == entryName:
				page = f
			}
		}
		if meta == nil || content == nil {
			return errors.New("document has no metadata or content entry")
		}
		raw, err := readBlob(bs, content.Hash)
		if err != nil {
			return fmt.Errorf("cannot read content: %w", err)
		}
		if page == nil || !livePage(raw, pageID) {
			return ErrNoPage
		}
		if page.Hash != baseHash {
			if page.Hash == newHash {
				return errPageUnchanged // a retry of a write that landed
			}
			return ErrPageChanged
		}
		if baseHash == newHash {
			return errPageUnchanged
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
		page.Hash = newHash
		page.Size = int64(len(rm))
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

// SavePage replaces one page's .rm (an AI ink write from rm-pages) only if
// the page is unchanged since the caller read it (baseHash, the page blob's
// sha256 as page-watch events carry it), then tells the tablet to sync.
// Waits for a running sweep. Returns the page's new blob hash.
func (s *Service) SavePage(uid, docID, pageID, baseHash string, rm []byte) (string, error) {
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
	hash, changed, err := savePage(tree, s.storage.BlobStorage(uid), docID, pageID, baseHash, rm, s.Now().UnixMilli())
	if err != nil {
		return "", err
	}
	if changed {
		s.notifier.NotifySync(uid, SourceID)
	}
	return hash, nil
}
