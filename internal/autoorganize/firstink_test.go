package autoorganize

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/ddvk/rmfakecloud/internal/storage/fs"
	"github.com/ddvk/rmfakecloud/internal/storage/models"
)

// inkPDF a synced PDF "d" with pages p1 (ink), p2 and p3 (none), and a second
// PDF "raw" the tablet never opened (no page list)
func inkPDF(t *testing.T) (*fakeTablet, *fs.FileSystemStorage) {
	t.Helper()
	ft, storage := newHarness(t, uid, true)
	d := ft.PDFv1("d", "Paper", "", []string{"p1", "p2", "p3"})
	d.RM = map[string][]byte{"p1": rmBytes("old ink")}
	raw := ft.PDFv1("raw", "Unopened", "", nil)
	raw.RawContent = []byte("{\n\t\"fileType\": \"pdf\",\n\t\"pageCount\": 0,\n\t\"pages\": []\n}\n")
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	return ft, storage
}

// newContent a .content with a page list, as rm-pages sends it
func newContent(ids ...string) []byte {
	pages := []map[string]any{}
	for i, id := range ids {
		pages = append(pages, map[string]any{"id": id, "idx": map[string]any{"timestamp": "1:2", "value": fmt.Sprintf("b%c", 'a'+i)},
			"redir": map[string]any{"timestamp": "1:2", "value": i}})
	}
	b, _ := json.Marshal(map[string]any{"fileType": "pdf", "formatVersion": 2, "pageCount": len(ids), "cPages": map[string]any{"pages": pages}})
	return b
}

// hashes entry name to blob hash of a doc on the server, rebuilt from blobs
func hashes(ft *fakeTablet, id string) map[string]string {
	out := map[string]string{}
	for _, f := range ft.ServerDoc(id).Files {
		out[f.EntryName] = f.Hash
	}
	return out
}

func rootOf(t *testing.T, storage *fs.FileSystemStorage) string {
	t.Helper()
	h, _, err := storage.BlobStorage(uid).GetRootIndex()
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func cachedTree(t *testing.T, storage *fs.FileSystemStorage) *models.HashTree {
	t.Helper()
	tree, err := storage.GetCachedTree(uid)
	if err != nil {
		t.Fatal(err)
	}
	return tree
}

// sameBut fails unless after is before with exactly the entries in want
// changed or added (the metadata always changes)
func sameBut(t *testing.T, doc string, before, after, want map[string]string) {
	t.Helper()
	meta := doc + ".metadata"
	if after[meta] == before[meta] {
		t.Error("metadata not bumped")
	}
	for name, h := range after {
		w := before[name]
		if v, ok := want[name]; ok {
			w = v
		}
		if name != meta && h != w {
			t.Errorf("%s = %s, want %s", name, h, w)
		}
	}
	for name := range want {
		if before[name] == "" {
			before[name] = want[name]
		}
	}
	if len(after) != len(before) {
		t.Errorf("entries %v, want %v", after, before)
	}
}

func TestFirstInk(t *testing.T) {
	ft, storage := inkPDF(t)
	svc, n, _ := newService(t, storage)
	before, other, version := hashes(ft, "d"), hashes(ft, "raw"), ft.ServerDoc("d").Version
	ink := rmBytes("first ink")

	hash, err := svc.FirstInk(uid, "d", "p2", ink, nil, "")
	if err != nil || hash != sha256Hex(ink) {
		t.Fatalf("first ink: %q %v", hash, err)
	}
	sameBut(t, "d", before, hashes(ft, "d"), map[string]string{"d/p2.rm": hash})
	if got := ft.ServerBlob("d", "d/p2.rm"); !bytes.Equal(got, ink) {
		t.Fatalf("server page = %q", got)
	}
	if got := hashes(ft, "raw"); fmt.Sprint(got) != fmt.Sprint(other) {
		t.Fatalf("other document changed: %v", got)
	}
	m := ft.ServerMetaRaw("d")
	if m["version"] != float64(version+1) || m["lastModified"] != ms(svc.Now()) || m["lastOpenedTool"] != "fineliner" {
		t.Fatalf("metadata: %v", m)
	}
	if n.count() != 1 {
		t.Fatalf("notify count %d", n.count())
	}

	// a retry that landed: nothing written, no second notification
	root := rootOf(t, storage)
	if h, err := svc.FirstInk(uid, "d", "p2", ink, nil, ""); err != nil || h != hash {
		t.Fatalf("retry: %q %v", h, err)
	}
	if rootOf(t, storage) != root || n.count() != 1 {
		t.Fatalf("retry wrote or notified (%d)", n.count())
	}
	// and the page is now an ordinary one
	if _, err := svc.SavePage(uid, "d", "p2", hash, rmBytes("more")); err != nil {
		t.Fatalf("save after first ink: %v", err)
	}
	if _, err := svc.FirstInk(uid, "d", "p2", ink, nil, ""); !errors.Is(err, ErrPageChanged) {
		t.Fatalf("retry after a later edit: %v", err)
	}
	// a device downloading everything gets it
	if err := ft.Load(); err != nil {
		t.Fatal(err)
	}
	if got := ft.Docs["d"].RM["p2"]; !bytes.Equal(got, rmBytes("more")) {
		t.Fatalf("tablet page = %q", got)
	}
}

func TestFirstInkWithContent(t *testing.T) {
	ft, storage := inkPDF(t)
	svc, n, _ := newService(t, storage)
	before := hashes(ft, "raw")
	content, ink := newContent("n1", "n2"), rmBytes("first ink")

	hash, err := svc.FirstInk(uid, "raw", "n2", ink, content, before["raw.content"])
	if err != nil || hash != sha256Hex(ink) {
		t.Fatalf("first ink: %q %v", hash, err)
	}
	sameBut(t, "raw", before, hashes(ft, "raw"), map[string]string{"raw/n2.rm": hash, "raw.content": sha256Hex(content)})
	if got := ft.ServerBlob("raw", "raw.content"); !bytes.Equal(got, content) {
		t.Fatalf("content = %s", got)
	}
	// the retry still names the old .content: it landed, so 200 and not a conflict
	root := rootOf(t, storage)
	if h, err := svc.FirstInk(uid, "raw", "n2", ink, content, before["raw.content"]); err != nil || h != hash {
		t.Fatalf("retry: %q %v", h, err)
	}
	if rootOf(t, storage) != root || n.count() != 1 {
		t.Fatalf("retry wrote or notified (%d)", n.count())
	}
	// other bytes for the same page, and another page from the old .content
	if _, err := svc.FirstInk(uid, "raw", "n2", rmBytes("x"), content, before["raw.content"]); !errors.Is(err, ErrPageChanged) {
		t.Fatalf("other ink: %v", err)
	}
	if _, err := svc.FirstInk(uid, "raw", "n1", rmBytes("x"), content, before["raw.content"]); !errors.Is(err, ErrContentChanged) {
		t.Fatalf("stale content: %v", err)
	}
	if _, err := svc.FirstInk(uid, "raw", "n1", rmBytes("x"), nil, ""); err != nil {
		t.Fatalf("next page without content: %v", err)
	}
}

func TestFirstInkRefusals(t *testing.T) {
	ft, storage := inkPDF(t)
	ft.Notebook("nb", "Notes", "")
	ft.SetPage("nb", "p1", rmBytes("x"))
	ft.Docs["nb"].RM = nil // a page without ink
	epub := ft.PDFv1("epub", "Book", "", []string{"p1"})
	epub.Content["fileType"] = "epub" // the harness gives it a .pdf file, as the tablet does
	ft.PDFv1("nopdf", "Lost", "", []string{"p1"})
	cp := ft.PDFv1("cp", "Page list", "", nil)
	cp.RawContent = newContent("c1", "c2")
	empty := ft.PDFv1("emptylist", "Empty cPages", "", nil)
	empty.RawContent = newContent()
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	// drop the .pdf entry of "nopdf"
	bs := storage.BlobStorage(uid)
	err := fs.UpdateTree(cachedTree(t, storage), bs, func(tr *models.HashTree) error {
		d, err := tr.FindDoc("nopdf")
		if err != nil {
			return err
		}
		var kept []*models.HashEntry
		for _, f := range d.Files {
			if f.EntryName != "nopdf.pdf" {
				kept = append(kept, f)
			}
		}
		d.Files = kept
		raw := ft.ServerBlob("nopdf", "nopdf.metadata")
		return fs.CommitDocMetadata(tr, d, bs, sha256Hex(raw), bytes.NewReader(raw))
	})
	if err != nil {
		t.Fatal(err)
	}
	deleted := []byte(`{"fileType":"pdf","cPages":{"pages":[{"id":"n1","idx":{"value":"ba"},"deleted":{"value":1}},{"id":"n2","idx":{"value":"bb"}}]}}`)
	base := func(doc string) string { return hashes(ft, doc)[doc+".content"] }
	ink, good := rmBytes("ink"), newContent("n1")
	svc, n, _ := newService(t, storage)
	root := rootOf(t, storage)
	for name, c := range map[string]struct {
		doc, page   string
		rm, content []byte
		base        string
		want        error
	}{
		"not rm":                  {"d", "p2", []byte("junk"), nil, "", ErrNotRM},
		"notebook":                {"nb", "p1", ink, nil, "", ErrNotPDF},
		"epub with a .pdf":        {"epub", "p1", ink, nil, "", ErrNotPDF},
		"no .pdf file":            {"nopdf", "p1", ink, nil, "", ErrNotPDF},
		"content without base":    {"raw", "n1", ink, good, "", ErrBadContent},
		"empty content, no base":  {"raw", "n1", ink, []byte{}, "", ErrBadContent},
		"base without content":    {"raw", "n1", ink, nil, base("raw"), ErrBadContent},
		"content not json":        {"raw", "n1", ink, []byte("{"), base("raw"), ErrBadContent},
		"content with a tail":     {"raw", "n1", ink, append(append([]byte{}, good...), "{}"...), base("raw"), ErrBadContent},
		"content json null":       {"raw", "n1", ink, []byte("null"), base("raw"), ErrBadContent},
		"content of an epub":      {"raw", "n1", ink, bytes.Replace(good, []byte(`"pdf"`), []byte(`"epub"`), 1), base("raw"), ErrBadContent},
		"content without page":    {"raw", "n9", ink, good, base("raw"), ErrBadContent},
		"content, page deleted":   {"raw", "n1", ink, deleted, base("raw"), ErrBadContent},
		"content, unsafe page id": {"raw", "a:b\nc", ink, newContent("a:b\nc"), base("raw"), ErrBadContent},
		"missing doc":             {"nope", "p2", ink, nil, "", ErrVanished},
		"missing page":            {"d", "p9", ink, nil, "", ErrNoPage},
		"no page list":            {"raw", "n1", ink, nil, "", ErrNoPage},
		"page has ink":            {"d", "p1", ink, nil, "", ErrPageChanged},
		"stale content":           {"raw", "n1", ink, good, sha256Hex([]byte("old")), ErrContentChanged},
		"flat page list":          {"d", "n1", ink, good, base("d"), ErrHasPageList},
		"cPages page list":        {"cp", "n1", ink, good, base("cp"), ErrHasPageList},
		"empty cPages page list":  {"emptylist", "n1", ink, good, base("emptylist"), ErrHasPageList},
		// the page has ink: that answer comes before the .content one
		"has ink, stale content": {"d", "p1", ink, newContent("p1"), sha256Hex([]byte("old")), ErrPageChanged},
	} {
		if h, err := svc.FirstInk(uid, c.doc, c.page, c.rm, c.content, c.base); !errors.Is(err, c.want) || h != "" {
			t.Errorf("%s: %q %v, want %v", name, h, err, c.want)
		}
	}
	if rootOf(t, storage) != root || n.count() != 0 {
		t.Fatalf("a refused write changed the root or notified (%d)", n.count())
	}
}

// a page the tablet deleted keeps its ink; the same bytes are not a landed retry
func TestFirstInkRetryOfADeletedPage(t *testing.T) {
	ft, storage := inkPDF(t)
	svc, _, _ := newService(t, storage)
	base, content, ink := hashes(ft, "raw")["raw.content"], newContent("n1", "n2"), rmBytes("ink")
	if _, err := svc.FirstInk(uid, "raw", "n1", ink, content, base); err != nil {
		t.Fatal(err)
	}
	if err := svc.SetPageDeleted(uid, "raw", "n1", true); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.FirstInk(uid, "raw", "n1", ink, nil, ""); !errors.Is(err, ErrNoPage) {
		t.Fatalf("without content: %v", err)
	}
	if _, err := svc.FirstInk(uid, "raw", "n1", ink, content, base); !errors.Is(err, ErrPageChanged) {
		t.Fatalf("with content: %v", err)
	}
}

// the tablet uploads ink on the page after the service read its tree: the
// generation conflict re-runs the checks and the tablet's ink stays
func TestFirstInkLosesToATabletUpload(t *testing.T) {
	ft, storage := inkPDF(t)
	stale := cachedTree(t, storage)
	theirs := rmBytes("written on the tablet")
	ft.Docs["d"].RM["p2"] = theirs
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	root := rootOf(t, storage)
	if _, _, err := firstInk(stale, storage.BlobStorage(uid), "d", "p2", rmBytes("web"), nil, "", 1); !errors.Is(err, ErrPageChanged) {
		t.Fatalf("want ErrPageChanged, got %v", err)
	}
	if got := ft.ServerBlob("d", "d/p2.rm"); !bytes.Equal(got, theirs) || rootOf(t, storage) != root {
		t.Fatalf("tablet's ink overwritten: %q", got)
	}

	// the same through the service, with a cached tree older than the upload
	svc, n, _ := newService(t, storage)
	cachedTree(t, storage)
	ft.Docs["d"].RM["p3"] = theirs
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.FirstInk(uid, "d", "p3", rmBytes("web"), nil, ""); !errors.Is(err, ErrPageChanged) || n.count() != 0 {
		t.Fatalf("want ErrPageChanged, got %v (%d notifications)", err, n.count())
	}

	// the tablet opened the PDF meanwhile: its page list stays
	base := hashes(ft, "raw")["raw.content"]
	stale = cachedTree(t, storage)
	ft.Docs["raw"].RawContent = newContent("t1")
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	if _, _, err := firstInk(stale, storage.BlobStorage(uid), "raw", "n1", rmBytes("web"), newContent("n1"), base, 1); !errors.Is(err, ErrContentChanged) {
		t.Fatalf("want ErrContentChanged, got %v", err)
	}
	if got := ft.ServerBlob("raw", "raw.content"); !bytes.Equal(got, newContent("t1")) {
		t.Fatalf("tablet's page list overwritten: %s", got)
	}
}

// a conflict whose re-read fails must be an error: the tree in memory still
// holds this write's own entry, which is not a write that landed
func TestFirstInkConflictWithAnUnreadableTree(t *testing.T) {
	for _, broken := range []string{"root index", "document index"} {
		t.Run(broken, func(t *testing.T) {
			ft, storage := inkPDF(t)
			stale := cachedTree(t, storage)
			ft.Docs["d"].RM["p2"] = rmBytes("written on the tablet")
			if err := ft.Sync(); err != nil {
				t.Fatal(err)
			}
			hash := rootOf(t, storage)
			if broken == "document index" {
				hash = ft.ServerDoc("d").Hash
			}
			if err := os.Remove(filepath.Join(blobDir(storage), hash)); err != nil {
				t.Fatal(err)
			}
			h, changed, err := firstInk(stale, storage.BlobStorage(uid), "d", "p2", rmBytes("web"), nil, "", 1)
			if err == nil {
				t.Fatalf("reported as landed: %q %v", h, changed)
			}
		})
	}
}

// race runs the two writes at once, each on its own tree read beforehand (two
// processes; the service's lock would serialise them)
func race(t *testing.T, storage *fs.FileSystemStorage, a, b func(*models.HashTree) error) (errA, errB error) {
	t.Helper()
	ta, tb := cachedTree(t, storage), cachedTree(t, storage)
	start := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); <-start; errA = a(ta) }()
	go func() { defer wg.Done(); <-start; errB = b(tb) }()
	close(start)
	wg.Wait()
	return errA, errB
}

const raceRounds = 300

func racePDF(t *testing.T) (*fakeTablet, *fs.FileSystemStorage) {
	t.Helper()
	ft, storage := newHarness(t, uid, true)
	var ids []string
	for i := 0; i < raceRounds; i++ {
		ids = append(ids, fmt.Sprintf("p%d", i))
	}
	d := ft.PDFv1("d", "Paper", "", ids)
	d.RM = map[string][]byte{"saved": rmBytes("0")}
	d.Content["pages"] = append(d.Content["pages"].([]any), "saved")
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	return ft, storage
}

func TestFirstInkRaceOnOnePage(t *testing.T) {
	ft, storage := racePDF(t)
	bs := storage.BlobStorage(uid)
	content := hashes(ft, "d")["d.content"]
	want := map[string]string{}
	wins := map[string]int{}
	for i := 0; i < raceRounds; i++ {
		page := fmt.Sprintf("p%d", i)
		inkA, inkB := rmBytes(fmt.Sprint("a", i)), rmBytes(fmt.Sprint("b", i))
		write := func(rm []byte) func(*models.HashTree) error {
			return func(tr *models.HashTree) error {
				_, changed, err := firstInk(tr, bs, "d", page, rm, nil, "", int64(i))
				if err == nil && !changed {
					return errors.New("reported as a retry")
				}
				return err
			}
		}
		errA, errB := race(t, storage, write(inkA), write(inkB))
		switch {
		case errA == nil && errors.Is(errB, ErrPageChanged):
			want["d/"+page+".rm"] = sha256Hex(inkA)
			wins["a"]++
		case errB == nil && errors.Is(errA, ErrPageChanged):
			want["d/"+page+".rm"] = sha256Hex(inkB)
			wins["b"]++
		default:
			t.Fatalf("round %d: a %v, b %v", i, errA, errB)
		}
	}
	t.Logf("wins: %v", wins)
	got := hashes(ft, "d")
	for name, h := range want {
		if got[name] != h {
			t.Errorf("%s = %s, want the winner's %s", name, got[name], h)
		}
	}
	// .metadata, .content, .pdf, saved.rm and one entry per page
	if len(got) != raceRounds+4 || got["d.content"] != content {
		t.Errorf("%d entries, content %s", len(got), got["d.content"])
	}
	if v := ft.ServerDoc("d").Version; v != 1+raceRounds {
		t.Errorf("version %d, want %d", v, 1+raceRounds)
	}
	if err := ft.Load(); err != nil { // every blob is readable
		t.Fatal(err)
	}
}

// the same page, both with the first page list
func TestFirstInkRaceWithContent(t *testing.T) {
	ft, storage := inkPDF(t)
	bs := storage.BlobStorage(uid)
	const rounds = 50
	for i := 0; i < rounds; i++ {
		d := ft.PDFv1(fmt.Sprint("r", i), "Unopened", "", nil)
		d.RawContent = []byte(fmt.Sprintf(`{"fileType":"pdf","pages":[],"n":%d}`, i))
	}
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < rounds; i++ {
		id := fmt.Sprint("r", i)
		base := sha256Hex(ft.Docs[id].RawContent)
		contents := [][]byte{newContent("n1"), newContent("n1", "n2")}
		inks := [][]byte{rmBytes("a"), rmBytes("b")}
		write := func(k int) func(*models.HashTree) error {
			return func(tr *models.HashTree) error {
				_, _, err := firstInk(tr, bs, id, "n1", inks[k], contents[k], base, int64(i))
				return err
			}
		}
		errA, errB := race(t, storage, write(0), write(1))
		win := 0
		if errA != nil {
			win = 1
			errA, errB = errB, errA
		}
		if errA != nil || !errors.Is(errB, ErrPageChanged) {
			t.Fatalf("round %d: winner %v, loser %v", i, errA, errB)
		}
		got := hashes(ft, id)
		if got[id+"/n1.rm"] != sha256Hex(inks[win]) || got[id+".content"] != sha256Hex(contents[win]) {
			t.Fatalf("round %d: the winner's ink and page list are mixed up: %v", i, got)
		}
	}
}

func TestFirstInkRaceWithAnotherPage(t *testing.T) {
	ft, storage := racePDF(t)
	bs := storage.BlobStorage(uid)
	saved := rmBytes("0")
	for i := 0; i < raceRounds; i++ {
		page := fmt.Sprintf("p%d", i)
		next := rmBytes(fmt.Sprint("saved ", i))
		errA, errB := race(t, storage, func(tr *models.HashTree) error {
			_, _, err := firstInk(tr, bs, "d", page, rmBytes(page), nil, "", int64(i))
			return err
		}, func(tr *models.HashTree) error {
			_, _, err := savePage(tr, bs, "d", "saved", sha256Hex(saved), next, int64(i))
			return err
		})
		if errA != nil || errB != nil {
			t.Fatalf("round %d: first ink %v, save %v", i, errA, errB)
		}
		saved = next
	}
	got := hashes(ft, "d")
	if got["d/saved.rm"] != sha256Hex(saved) || len(got) != raceRounds+4 {
		t.Fatalf("saved page %s, %d entries", got["d/saved.rm"], len(got))
	}
	for i := 0; i < raceRounds; i++ {
		page := fmt.Sprintf("p%d", i)
		if got["d/"+page+".rm"] != sha256Hex(rmBytes(page)) {
			t.Errorf("%s lost", page)
		}
	}
}

// through the service, as two requests: one 200, one conflict, one notification
func TestFirstInkConcurrentRequests(t *testing.T) {
	_, storage := racePDF(t)
	svc, n, _ := newService(t, storage)
	for i := 0; i < 50; i++ {
		page := fmt.Sprintf("p%d", i)
		write := func(s string) func(*models.HashTree) error {
			return func(*models.HashTree) error {
				_, err := svc.FirstInk(uid, "d", page, rmBytes(s), nil, "")
				return err
			}
		}
		errA, errB := race(t, storage, write("a"), write("b"))
		if (errA == nil) == (errB == nil) || !errors.Is(errors.Join(errA, errB), ErrPageChanged) {
			t.Fatalf("round %d: %v, %v", i, errA, errB)
		}
		if n.count() != i+1 {
			t.Fatalf("round %d: %d notifications", i, n.count())
		}
	}
}

func blobDir(storage *fs.FileSystemStorage) string {
	return filepath.Join(storage.UserDataPath(uid), fs.SyncFolder)
}

// A crash (or a full disk) at each step after the .rm blob: the write stops
// there, the document reads as before, and a retry lands. The step fails
// because its blob's path is taken by a directory, or the root is read-only.
func TestFirstInkCrashBeforeTheRoot(t *testing.T) {
	content, ink := newContent("n1"), rmBytes("first ink")
	for _, step := range []string{"rm half written", "content", "metadata", "document index", "root"} {
		t.Run(step, func(t *testing.T) {
			ft, storage := inkPDF(t)
			svc, n, c := newService(t, storage)
			before, root := hashes(ft, "raw"), rootOf(t, storage)
			rawMeta := ft.ServerBlob("raw", "raw.metadata")
			meta, err := patchMetadataEdit(rawMeta, ft.ServerDoc("raw").Version+1, c.Now().UnixMilli())
			if err != nil {
				t.Fatal(err)
			}
			path := func(hash string) string { return filepath.Join(blobDir(storage), hash) }
			block := func(hash string) func() {
				if err := os.Mkdir(path(hash), 0700); err != nil {
					t.Fatal(err)
				}
				return func() { os.Remove(path(hash)) }
			}
			repair := func() {}
			switch step {
			case "rm half written": // the process died inside the first write
				if err := os.WriteFile(path(sha256Hex(ink)), ink[:10], 0600); err != nil {
					t.Fatal(err)
				}
			case "content":
				repair = block(sha256Hex(content))
			case "metadata":
				repair = block(sha256Hex(meta))
			case "document index":
				idx, err := models.HashEntries([]*models.HashEntry{
					{EntryName: "raw.metadata", Hash: sha256Hex(meta)}, {EntryName: "raw.content", Hash: sha256Hex(content)},
					{EntryName: "raw.pdf", Hash: before["raw.pdf"]}, {EntryName: "raw/n1.rm", Hash: sha256Hex(ink)}})
				if err != nil {
					t.Fatal(err)
				}
				repair = block(idx)
			case "root":
				if os.Geteuid() == 0 {
					t.Skip("root ignores file modes")
				}
				if err := os.Chmod(path("root"), 0400); err != nil {
					t.Fatal(err)
				}
				repair = func() { os.Chmod(path("root"), 0600) }
			}
			if step != "rm half written" {
				if h, err := svc.FirstInk(uid, "raw", "n1", ink, content, before["raw.content"]); err == nil {
					t.Fatalf("the write did not fail: %q", h)
				}
				if b, err := os.ReadFile(path(sha256Hex(ink))); err != nil || !bytes.Equal(b, ink) {
					t.Fatalf("the .rm blob was not written before the failure: %v", err)
				}
			}
			if got := hashes(ft, "raw"); fmt.Sprint(got) != fmt.Sprint(before) || rootOf(t, storage) != root {
				t.Fatalf("the document changed: %v, want %v", got, before)
			}
			if got := ft.ServerBlob("raw", "raw.metadata"); !bytes.Equal(got, rawMeta) || n.count() != 0 {
				t.Fatalf("metadata changed or notified: %s", got)
			}
			repair()
			h, err := svc.FirstInk(uid, "raw", "n1", ink, content, before["raw.content"])
			if err != nil || h != sha256Hex(ink) || n.count() != 1 {
				t.Fatalf("retry: %q %v (%d notifications)", h, err, n.count())
			}
			if got := ft.ServerBlob("raw", "raw/n1.rm"); !bytes.Equal(got, ink) {
				t.Fatalf("page after retry = %q", got)
			}
			if got := ft.ServerBlob("raw", "raw.content"); !bytes.Equal(got, content) {
				t.Fatalf("content after retry = %s", got)
			}
		})
	}
}

func TestFirstInkRefusesSync10(t *testing.T) {
	_, storage := newHarness(t, uid, false)
	svc, _, _ := newService(t, storage)
	if _, err := svc.FirstInk(uid, "d", "p2", rmBytes(""), nil, ""); !errors.Is(err, ErrSync10) {
		t.Fatalf("sync10: %v", err)
	}
}
