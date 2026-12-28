package fs

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/danjacques/gofslock/fslock"
	"github.com/ddvk/rmfakecloud/internal/common"
	"github.com/ddvk/rmfakecloud/internal/config"
	"github.com/ddvk/rmfakecloud/internal/storage"
	"github.com/ddvk/rmfakecloud/internal/storage/exporter"
	"github.com/ddvk/rmfakecloud/internal/storage/models"
	"github.com/google/uuid"
	log "github.com/sirupsen/logrus"
)

const cachedTreeName = ".tree"

// serves as root modification log and generation number source
const historyFile = ".root.history"

// rootLockWait is how long a root-blob read or write waits for the
// non-blocking history lock before giving up with fslock.ErrLockHeld. Each
// holder keeps it for one stat + checksum or one append (milliseconds), so
// this only matters when the tablet syncs while another client (the web UI,
// the automation API) is writing the root in a burst.
const rootLockWait = 3 * time.Second
const rootBlob = "root"

// GetCachedTree returns the cached blob tree for the user
func (fs *FileSystemStorage) GetCachedTree(uid string) (t *models.HashTree, err error) {
	blobStorage := &LocalBlobStorage{
		uid: uid,
		fs:  fs,
	}

	cachePath := path.Join(fs.getUserPath(uid), cachedTreeName)

	tree, err := models.LoadTree(cachePath)
	if err != nil {
		return nil, err
	}
	tree.SchemaVersion = fs.Cfg.HashSchemaVersion
	// LoadBlob waits up to rootLockWait for a concurrent root read or
	// write to release the history lock.
	changed, err := tree.Mirror(blobStorage)
	if err != nil {
		if errors.Is(err, fslock.ErrLockHeld) {
			log.Errorf("root blob lock still held after %v (uid=%s)", rootLockWait, uid)
		}
		return nil, err
	}
	if changed {
		err = tree.Save(cachePath)
		if err != nil {
			return nil, err
		}
	}
	return tree, nil
}

// SaveCachedTree saves the cached tree
func (fs *FileSystemStorage) SaveCachedTree(uid string, t *models.HashTree) error {
	cachePath := path.Join(fs.getUserPath(uid), cachedTreeName)
	return t.Save(cachePath)
}

func (fs *FileSystemStorage) BlobStorage(uid string) *LocalBlobStorage {
	return &LocalBlobStorage{
		fs:  fs,
		uid: uid,
	}
}

// ExportRmDoc exports a document as a zip of all blobs
func (fs *FileSystemStorage) ExportRmDoc(uid, docid string) (io.ReadCloser, error) {
	tree, err := fs.GetCachedTree(uid)
	if err != nil {
		return nil, err
	}
	doc, err := tree.FindDoc(docid)
	if err != nil {
		return nil, err
	}
	ls := fs.BlobStorage(uid)

	reader, writer := io.Pipe()
	go func() {
		zw := zip.NewWriter(writer)
		var writeErr error
		for _, entry := range doc.Files {
			blob, err := ls.GetReader(entry.Hash)
			if err != nil {
				writeErr = err
				break
			}
			fw, err := zw.Create(entry.EntryName)
			if err != nil {
				blob.Close()
				writeErr = err
				break
			}
			_, err = io.Copy(fw, blob)
			blob.Close()
			if err != nil {
				writeErr = err
				break
			}
		}
		if writeErr != nil {
			log.Error(writeErr)
			zw.Close()
			writer.CloseWithError(writeErr)
			return
		}
		zw.Close()
		writer.Close()
	}()
	return reader, nil
}

// Export exports a document
func (fs *FileSystemStorage) Export(uid, docid string) (r io.ReadCloser, err error) {
	tree, err := fs.GetCachedTree(uid)
	if err != nil {
		return nil, err
	}
	doc, err := tree.FindDoc(docid)
	if err != nil {
		return nil, err
	}
	ls := fs.BlobStorage(uid)

	archive, err := models.ArchiveFromHashDoc(doc, ls)
	if err != nil {
		return nil, err
	}
	reader, writer := io.Pipe()
	go func() {
		rerr := exporter.RenderRmapi(archive, writer)
		if rerr != nil {
			log.Error(rerr)
			writer.CloseWithError(rerr)
			return
		}
		writer.Close()
	}()
	return reader, err
}

// UpdateBlobDocument updates metadata
func (fs *FileSystemStorage) UpdateBlobDocument(uid, docID, name, parent string) (err error) {
	tree, err := fs.GetCachedTree(uid)
	if err != nil {
		return err
	}

	log.Info("updateBlobDocument: ", docID, "new name:", name)
	blobStorage := fs.BlobStorage(uid)

	return updateTree(tree, blobStorage, func(t *models.HashTree) error {
		if err := checkParent(t, docID, parent); err != nil {
			return err
		}
		return setNameAndParent(t, blobStorage, docID, name, parent)
	})
}

// setNameAndParent writes docID's new parent and, when not empty, its new name
// into the tree. The caller checked the parent.
func setNameAndParent(t *models.HashTree, blobStorage *LocalBlobStorage, docID, name, parent string) error {
	hashDoc, err := t.FindDoc(docID)
	if err != nil {
		return err
	}
	log.Info("updateBlobDocument: ", hashDoc.DocumentName)
	if name != "" {
		hashDoc.DocumentName = name
	}
	hashDoc.Parent = parent
	hashDoc.Version++

	metadataHash, metadataReader, err := hashDoc.MetadataReader()
	if err != nil {
		return err
	}
	return CommitDocMetadata(t, hashDoc, blobStorage, metadataHash, metadataReader)
}

// errNothingToDo ends updateTree without writing a new root
var errNothingToDo = errors.New("nothing to do")

// MoveBlobDocuments moves documents and folders into parent ("" = the root,
// "trash" = the Trash) in one commit: all of them, or none when one cannot go
// there. Items already in parent are left alone.
func (fs *FileSystemStorage) MoveBlobDocuments(uid string, docIDs []string, parent string) error {
	tree, err := fs.GetCachedTree(uid)
	if err != nil {
		return err
	}
	blobStorage := fs.BlobStorage(uid)
	err = updateTree(tree, blobStorage, func(t *models.HashTree) error {
		move := make([]string, 0, len(docIDs))
		for _, id := range docIDs {
			d, err := t.FindDoc(id)
			if err != nil {
				return err
			}
			if err := checkParent(t, id, parent); err != nil {
				return err
			}
			if d.Parent != parent {
				move = append(move, id)
			}
		}
		if len(move) == 0 {
			return errNothingToDo
		}
		for _, id := range move {
			if err := setNameAndParent(t, blobStorage, id, "", parent); err != nil {
				return err
			}
		}
		return nil
	})
	if errors.Is(err, errNothingToDo) {
		return nil
	}
	return err
}

// ErrNotInTrash only what is in the Trash can be deleted for good
var ErrNotInTrash = errors.New("not in the Trash")

// PurgeBlobDocuments removes items of the Trash from the tree for good, a
// folder with everything inside it, in one commit: all of them, or none when
// one is not in the Trash. The blobs stay on disk, unreferenced.
func (fs *FileSystemStorage) PurgeBlobDocuments(uid string, docIDs []string) error {
	tree, err := fs.GetCachedTree(uid)
	if err != nil {
		return err
	}
	return updateTree(tree, fs.BlobStorage(uid), func(t *models.HashTree) error {
		parents := make(map[string]string, len(t.Docs))
		for _, d := range t.Docs {
			parents[d.EntryName] = d.Parent
		}
		// under id is one of the ids or inside one of them
		under := func(id string, ids map[string]bool) bool {
			for seen := map[string]bool{}; id != "" && !seen[id]; id = parents[id] {
				if ids[id] {
					return true
				}
				seen[id] = true
			}
			return false
		}
		trash, chosen := map[string]bool{trashParent: true}, map[string]bool{}
		for _, id := range docIDs {
			if _, ok := parents[id]; !ok {
				return fmt.Errorf("%s not found", id)
			}
			if !under(id, trash) {
				return fmt.Errorf("%w: %s", ErrNotInTrash, id)
			}
			chosen[id] = true
		}
		for id := range parents {
			if under(id, chosen) {
				if err := t.Remove(id); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

// ErrBadParent the new parent is not the root, the trash or a folder outside
// the moved item
var ErrBadParent = errors.New("cannot move there")

// trashParent the parent of a document in the Trash
const trashParent = "trash"

// checkParent parent is "" (root), "trash" or a folder that is neither docID
// nor inside it (a folder moved into itself would leave the tree)
func checkParent(t *models.HashTree, docID, parent string) error {
	if parent == "" || parent == trashParent {
		return nil
	}
	seen := map[string]bool{}
	for id := parent; id != "" && id != trashParent && !seen[id]; {
		seen[id] = true
		if id == docID {
			return fmt.Errorf("%w: a folder cannot go inside itself", ErrBadParent)
		}
		d, err := t.FindDoc(id)
		if err != nil {
			return fmt.Errorf("%w: no folder %s", ErrBadParent, id)
		}
		if id == parent && d.CollectionType != common.CollectionType {
			return fmt.Errorf("%w: %s is not a folder", ErrBadParent, d.DocumentName)
		}
		id = d.Parent
	}
	return nil
}

// CommitDocMetadata stores a new metadata blob for hashDoc, points the doc's
// metadata entry at it, rehashes the doc, writes the doc index and rehashes the tree.
// It is the shared tail of every metadata-only document update.
func CommitDocMetadata(t *models.HashTree, hashDoc *models.HashDoc, blobStorage *LocalBlobStorage, metadataHash string, metadataReader io.Reader) error {
	err := blobStorage.Write(metadataHash, metadataReader)
	if err != nil {
		return err
	}

	//update the metadata hash
	for _, hashEntry := range hashDoc.Files {
		if hashEntry.IsMetadata() {
			hashEntry.Hash = metadataHash
			break
		}
	}
	hashDoc.Rehash()
	hashDocReader, err := hashDoc.IndexReader()
	if err != nil {
		return err
	}

	err = blobStorage.Write(hashDoc.Hash, hashDocReader)
	if err != nil {
		return err
	}

	t.Rehash()
	return nil
}

// CreateBlobFolder creates a new folder
func (fs *FileSystemStorage) CreateBlobFolder(uid, foldername, parent string) (doc *storage.Document, err error) {
	docID := uuid.New().String()
	tree, err := fs.GetCachedTree(uid)
	if err != nil {
		return nil, err
	}

	log.Info("Creating blob folder ", foldername, " parent: ", parent)

	blobStorage := fs.BlobStorage(uid)

	metadata := models.MetadataFile{
		DocumentName:     foldername,
		CollectionType:   common.CollectionType,
		Parent:           parent,
		Version:          1,
		CreatedTime:      models.FromTime(time.Now()),
		LastModified:     models.FromTime(time.Now()),
		Synced:           true,
		MetadataModified: true,
	}

	metadataReader, metahash, size, err := createMetadataFile(metadata)
	log.Info("meta hash: ", metahash)
	err = blobStorage.Write(metahash, metadataReader)
	if err != nil {
		return nil, err
	}

	metadataEntry := models.NewHashEntry(metahash, docID+storage.MetadataFileExt, size)
	hashDoc := models.NewHashDocWithMeta(docID, metadata)
	err = hashDoc.AddFile(metadataEntry)

	if err != nil {
		return nil, err
	}
	hashDocReader, err := hashDoc.IndexReader()
	if err != nil {
		return nil, err
	}

	err = blobStorage.Write(hashDoc.Hash, hashDocReader)
	if err != nil {
		return nil, err
	}

	err = updateTree(tree, blobStorage, func(t *models.HashTree) error {
		return t.Add(hashDoc)
	})

	if err != nil {
		return nil, err
	}

	doc = &storage.Document{
		ID:     docID,
		Type:   common.CollectionType,
		Parent: parent,
		Name:   foldername,
	}
	return doc, nil
}

func UpdateTree(tree *models.HashTree, storage *LocalBlobStorage, treeMutation func(t *models.HashTree) error) error {
	return updateTree(tree, storage, treeMutation)
}

// updates the tree and saves the new root
func updateTree(tree *models.HashTree, storage *LocalBlobStorage, treeMutation func(t *models.HashTree) error) error {
	for i := 0; i < 3; i++ {
		err := treeMutation(tree)
		if err != nil {
			return err
		}

		rootIndexReader, err := tree.RootIndex()
		if err != nil {
			return err
		}
		err = storage.Write(tree.Hash, rootIndexReader)
		if err != nil {
			return err
		}

		gen, err := storage.WriteRootIndex(tree.Generation, tree.Hash)
		//the tree has been updated
		if err == ErrorWrongGeneration {
			tree.Mirror(storage)
			continue
		}
		if err != nil {
			return err
		}
		log.Info("got new root gen ", gen)
		tree.Generation = gen
		//TODO: concurrency
		err = storage.fs.SaveCachedTree(storage.uid, tree)

		if err != nil {
			return err
		}

		return nil
	}
	return errors.New("could not update")
}

// CreateBlobDocument creates a new document
func (fs *FileSystemStorage) CreateBlobDocument(uid, filename, parent string, stream io.Reader) (doc *storage.Document, err error) {
	ext := path.Ext(filename)
	switch ext {
	case storage.EpubFileExt, storage.PdfFileExt, storage.RmDocFileExt:
	default:
		return nil, errors.New("unsupported extension: " + ext)
	}

	if ext == storage.RmDocFileExt {
		return fs.createFromRmDoc(uid, parent, stream)
	}

	blobPath := fs.getUserBlobPath(uid)
	docid := uuid.New().String()
	docName := strings.TrimSuffix(filename, ext)

	tree, err := fs.GetCachedTree(uid)
	if err != nil {
		return nil, err
	}

	log.Info("Creating metadata... parent: ", parent)

	metadata := models.MetadataFile{
		DocumentName:     docName,
		CollectionType:   common.DocumentType,
		Parent:           parent,
		Version:          1,
		CreatedTime:      models.FromTime(time.Now()),
		LastModified:     models.FromTime(time.Now()),
		Synced:           true,
		MetadataModified: true,
	}

	blobStorage := fs.BlobStorage(uid)
	r, metahash, size, err := createMetadataFile(metadata)
	blobStorage.Write(metahash, r)
	if err != nil {
		return nil, err
	}

	payloadEntry := models.NewHashEntry(metahash, docid+storage.MetadataFileExt, size)
	if err != nil {
		return
	}

	hashDoc := models.NewHashDocWithMeta(docid, metadata)
	hashDoc.PayloadType = strings.TrimPrefix(ext, ".")

	err = hashDoc.AddFile(payloadEntry)
	if err != nil {
		return
	}

	content := createContent(ext)

	contentReader := strings.NewReader(content)
	contentHash, size, err := models.Hash(contentReader)
	if err != nil {
		return
	}
	_, err = contentReader.Seek(0, io.SeekStart)
	if err != nil {
		return
	}
	err = blobStorage.Write(contentHash, contentReader)
	if err != nil {
		return
	}
	payloadEntry = models.NewHashEntry(contentHash, docid+storage.ContentFileExt, size)

	err = hashDoc.AddFile(payloadEntry)
	if err != nil {
		return
	}

	// given that the payload can be huge
	// calculate the hash while streaming the payload to the storage
	// then rename it
	tmpdoc, err := os.CreateTemp(blobPath, "blob-upload")
	if err != nil {
		return
	}
	defer tmpdoc.Close()
	defer os.Remove(tmpdoc.Name())

	tee := io.TeeReader(stream, tmpdoc)
	payloadHash, size, err := models.Hash(tee)
	if err != nil {
		return nil, err
	}
	tmpdoc.Close()
	payloadFilename := path.Join(blobPath, payloadHash)
	log.Debug("new payload name: ", payloadFilename)
	err = os.Rename(tmpdoc.Name(), payloadFilename)
	if err != nil {
		return nil, err
	}
	payloadEntry = models.NewHashEntry(payloadHash, docid+ext, size)
	err = hashDoc.AddFile(payloadEntry)

	if err != nil {
		return nil, err
	}

	indexReader, err := hashDoc.IndexReader()
	if err != nil {
		return nil, err
	}
	err = blobStorage.Write(hashDoc.Hash, indexReader)
	if err != nil {
		return nil, err
	}

	err = updateTree(tree, blobStorage, func(t *models.HashTree) error {
		return tree.Add(hashDoc)
	})

	if err != nil {
		return
	}

	doc = &storage.Document{
		ID:     docid,
		Type:   common.DocumentType,
		Parent: "",
		Name:   docName,
	}
	return
}

func (fs *FileSystemStorage) createFromRmDoc(uid, parent string, stream io.Reader) (*storage.Document, error) {
	data, err := io.ReadAll(stream)
	if err != nil {
		return nil, err
	}

	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, err
	}

	var metadataEntry *zip.File
	for _, f := range zr.File {
		if strings.HasSuffix(f.Name, storage.MetadataFileExt) {
			metadataEntry = f
			break
		}
	}
	if metadataEntry == nil {
		return nil, errors.New("rmdoc: no .metadata file found in archive")
	}

	docid := strings.TrimSuffix(metadataEntry.Name, storage.MetadataFileExt)

	mr, err := metadataEntry.Open()
	if err != nil {
		return nil, err
	}
	metaBytes, err := io.ReadAll(mr)
	mr.Close()
	if err != nil {
		return nil, err
	}

	var metadata models.MetadataFile
	if err := json.Unmarshal(metaBytes, &metadata); err != nil {
		return nil, err
	}

	if parent != "" {
		metadata.Parent = parent
	}
	metadata.Synced = true
	metadata.MetadataModified = true

	blobStorage := fs.BlobStorage(uid)

	metaReader := bytes.NewReader(metaBytes)
	metaHash, metaSize, err := models.Hash(metaReader)
	if err != nil {
		return nil, err
	}
	metaReader.Seek(0, io.SeekStart)
	if err := blobStorage.Write(metaHash, metaReader); err != nil {
		return nil, err
	}

	hashDoc := models.NewHashDocWithMeta(docid, metadata)
	hashDoc.PayloadType = metadata.DocumentName

	for _, f := range zr.File {
		if strings.HasSuffix(f.Name, storage.ContentFileExt) {
			cr, err := f.Open()
			if err == nil {
				var contentFile models.ContentFile
				contentBytes, err := io.ReadAll(cr)
				cr.Close()
				if err == nil {
					if json.Unmarshal(contentBytes, &contentFile) == nil && contentFile.FileType != "" {
						hashDoc.PayloadType = contentFile.FileType
					}
				}
			}
			break
		}
	}

	entry := models.NewHashEntry(metaHash, metadataEntry.Name, metaSize)
	if err := hashDoc.AddFile(entry); err != nil {
		return nil, err
	}

	for _, f := range zr.File {
		if f.Name == metadataEntry.Name {
			continue
		}

		rc, err := f.Open()
		if err != nil {
			return nil, err
		}
		fileData, err := io.ReadAll(rc)
		rc.Close()
		if err != nil {
			return nil, err
		}

		reader := bytes.NewReader(fileData)
		fileHash, fileSize, err := models.Hash(reader)
		if err != nil {
			return nil, err
		}
		reader.Seek(0, io.SeekStart)
		if err := blobStorage.Write(fileHash, reader); err != nil {
			return nil, err
		}

		entry := models.NewHashEntry(fileHash, f.Name, fileSize)
		if err := hashDoc.AddFile(entry); err != nil {
			return nil, err
		}
	}

	indexReader, err := hashDoc.IndexReader()
	if err != nil {
		return nil, err
	}
	if err := blobStorage.Write(hashDoc.Hash, indexReader); err != nil {
		return nil, err
	}

	tree, err := fs.GetCachedTree(uid)
	if err != nil {
		return nil, err
	}
	err = updateTree(tree, blobStorage, func(t *models.HashTree) error {
		return tree.Add(hashDoc)
	})
	if err != nil {
		return nil, err
	}

	return &storage.Document{
		ID:     docid,
		Type:   metadata.CollectionType,
		Parent: metadata.Parent,
		Name:   metadata.DocumentName,
	}, nil
}

func createMetadataFile(metadata models.MetadataFile) (r io.Reader, filehash string, size int64, err error) {
	jsn, err := json.Marshal(metadata)
	if err != nil {
		return
	}
	reader := bytes.NewReader(jsn)
	filehash, size, err = models.Hash(reader)
	if err != nil {
		return
	}
	reader.Seek(0, io.SeekStart)
	r = reader
	return
}

// GetBlobURL return a url for a file to store
func (fs *FileSystemStorage) GetBlobURL(uid, blobid string, write bool) (docurl string, exp time.Time, err error) {
	uploadRL := fs.Cfg.StorageURL
	exp = time.Now().Add(time.Minute * config.ReadStorageExpirationInMinutes)
	strExp := strconv.FormatInt(exp.Unix(), 10)

	scope := ReadScope
	if write {
		scope = WriteScope
	}

	signature, err := SignURLParams([]string{uid, blobid, strExp, scope}, fs.Cfg.JWTSecretKey)
	if err != nil {
		return
	}

	params := url.Values{
		paramUID:       {uid},
		paramBlobID:    {blobid},
		paramExp:       {strExp},
		paramSignature: {signature},
		paramScope:     {scope},
	}

	blobURL := uploadRL + routeBlob + "?" + params.Encode()
	log.Debugln("blobUrl: ", blobURL)
	return blobURL, exp, nil
}

// lockRoot takes the root history lock, waiting up to rootLockWait while
// another reader or writer holds it. gofslock is non-blocking, so a tablet
// sync racing a burst of web-UI moves used to fail at once with
// ErrLockHeld (GlitchTip #298-#300, 2026-12-13).
func lockRoot(historyPath string) (fslock.Handle, error) {
	deadline := time.Now().Add(rootLockWait)
	sleep := 5 * time.Millisecond
	for {
		lock, err := fslock.Lock(historyPath)
		if err == nil || !errors.Is(err, fslock.ErrLockHeld) || time.Now().After(deadline) {
			return lock, err
		}
		time.Sleep(sleep)
		if sleep < 100*time.Millisecond {
			sleep *= 2
		}
	}
}

// LoadBlob Opens a blob by id
func (fs *FileSystemStorage) LoadBlob(uid, blobid string) (reader io.ReadCloser, gen int64, size int64, hash string, err error) {
	generation := int64(0)
	blobPath := path.Join(fs.getUserBlobPath(uid), common.Sanitize(blobid))
	log.Debugln("Fullpath:", blobPath)
	if blobid == rootBlob {
		historyPath := path.Join(fs.getUserBlobPath(uid), historyFile)
		lock, err := lockRoot(historyPath)
		if err != nil {
			// A lock still held after rootLockWait is reported by the caller
			// (GetCachedTree, the sync handler). Anything else (a missing user
			// dir) is an error here.
			if errors.Is(err, fslock.ErrLockHeld) {
				log.Debugf("root blob lock held (uid=%s)", uid)
			} else {
				log.Errorf("cannot obtain lock for root blob (uid=%s): %v", uid, err)
			}
			return nil, 0, 0, "", err
		}
		defer lock.Unlock()

		fi, err1 := os.Stat(historyPath)
		if err1 == nil {
			generation = generationFromFileSize(fi.Size())
		}
	}

	fi, err := os.Stat(blobPath)
	if err != nil || fi.IsDir() {
		return nil, generation, 0, "", ErrorNotFound
	}

	osFile, err := os.Open(blobPath)
	if err != nil {
		log.Errorf("cannot open blob %v", err)
		return
	}
	//TODO: cache the crc32c
	hash, err = common.CRC32CFromReader(osFile)
	if err != nil {
		log.Errorf("cannot get crc32c hash %v", err)
		return
	}
	_, err = osFile.Seek(0, 0)
	if err != nil {
		log.Errorf("cannot rewind file %v", err)
		return
	}
	reader = osFile
	return reader, generation, fi.Size(), "crc32c=" + hash, err
}

// StoreBlob stores a document
func (fs *FileSystemStorage) StoreBlob(uid, id string, stream io.Reader, lastGen int64) (generation int64, err error) {
	generation = 1

	reader := stream
	if id == rootBlob {
		historyPath := path.Join(fs.getUserBlobPath(uid), historyFile)
		var lock fslock.Handle
		lock, err = lockRoot(historyPath)
		if err != nil {
			log.Errorf("cannot obtain lock for root blob write after %v (uid=%s): %v", rootLockWait, uid, err)
			return 0, err
		}
		defer lock.Unlock()

		currentGen := int64(0)
		fi, err1 := os.Stat(historyPath)
		if err1 == nil {
			currentGen = generationFromFileSize(fi.Size())
		}

		blobPath := path.Join(fs.getUserBlobPath(uid), common.Sanitize(id))
		_, blobErr := os.Stat(blobPath)
		rootExists := blobErr == nil

		if currentGen != lastGen && currentGen > 0 && rootExists {
			log.Warnf("wrong generation, currentGen %d, lastGen %d", currentGen, lastGen)
			return currentGen, ErrorWrongGeneration
		}

		var buf bytes.Buffer
		tee := io.TeeReader(stream, &buf)

		var hist *os.File
		hist, err = os.OpenFile(historyPath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
		if err != nil {
			return
		}
		defer hist.Close()
		t := time.Now().UTC().Format(time.RFC3339) + " "
		hist.WriteString(t)
		_, err = io.Copy(hist, tee)
		if err != nil {
			return
		}
		hist.WriteString("\n")

		reader = io.NopCloser(&buf)
		size, err1 := hist.Seek(0, io.SeekCurrent)
		if err1 != nil {
			err = err1
			return
		}
		generation = generationFromFileSize(size)
	}

	blobPath := path.Join(fs.getUserBlobPath(uid), common.Sanitize(id))
	log.Info("Write: ", blobPath)
	file, err := os.Create(blobPath)
	if err != nil {
		return
	}
	defer file.Close()
	_, err = io.Copy(file, reader)
	if err != nil {
		return
	}

	return
}

// use file size as generation
func generationFromFileSize(size int64) int64 {
	//time + 1 space + 64 hash + 1 newline
	return size / 86
}
