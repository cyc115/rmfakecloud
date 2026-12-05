package autoorganize

import (
	"bytes"
	"errors"
	"testing"
)

func rmBytes(s string) []byte {
	return append(append([]byte{}, rmV6Header...), s...)
}

func TestSavePage(t *testing.T) {
	ft, storage := newHarness(t, uid, true)
	ft.Notebook("nb", "Daily", "")
	old := rmBytes("mike's ink")
	if err := ft.SetPage("nb", "p1", old); err != nil {
		t.Fatal(err)
	}
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	svc, n, _ := newService(t, storage)
	base := sha256Hex(old)
	version := ft.ServerDoc("nb").Version

	if _, err := svc.SavePage(uid, "nb", "p1", base, []byte("junk")); !errors.Is(err, ErrNotRM) {
		t.Fatalf("not rm: %v", err)
	}
	if _, err := svc.SavePage(uid, "missing", "p1", base, old); !errors.Is(err, ErrVanished) {
		t.Fatalf("missing doc: %v", err)
	}
	if _, err := svc.SavePage(uid, "nb", "p9", base, old); !errors.Is(err, ErrNoPage) {
		t.Fatalf("missing page: %v", err)
	}
	if _, err := svc.SavePage(uid, "nb", "p1", sha256Hex([]byte("stale")), rmBytes("ai")); !errors.Is(err, ErrPageChanged) {
		t.Fatalf("stale base: %v", err)
	}
	if n.count() != 0 {
		t.Fatalf("refused writes notified: %d", n.count())
	}

	ink := rmBytes("mike's ink + ai ink")
	hash, err := svc.SavePage(uid, "nb", "p1", base, ink)
	if err != nil || hash != sha256Hex(ink) {
		t.Fatalf("save: %q %v", hash, err)
	}
	if got := ft.ServerBlob("nb", "nb/p1.rm"); !bytes.Equal(got, ink) {
		t.Fatalf("server page = %q", got)
	}
	if d := ft.ServerDoc("nb"); d.Version != version+1 {
		t.Fatalf("version %d, want %d", d.Version, version+1)
	}
	if m := ft.ServerMetaRaw("nb"); m["version"] != float64(version+1) || m["lastOpenedTool"] != "fineliner" {
		t.Fatalf("metadata: %v", m)
	}
	if n.count() != 1 {
		t.Fatalf("notify count %d", n.count())
	}
	// a retry of the same write is a no-op, not a conflict
	if h, err := svc.SavePage(uid, "nb", "p1", base, ink); err != nil || h != hash || n.count() != 1 {
		t.Fatalf("retry: %q %v %d", h, err, n.count())
	}
	// the old base no longer matches a different write
	if _, err := svc.SavePage(uid, "nb", "p1", base, rmBytes("other")); !errors.Is(err, ErrPageChanged) {
		t.Fatalf("old base after save: %v", err)
	}
}

// the tablet uploads between rm-pages' read and its write: 409, Mike's ink stays
func TestSavePageLosesToATabletUpload(t *testing.T) {
	ft, storage := newHarness(t, uid, true)
	ft.Notebook("nb", "Daily", "")
	first := rmBytes("v1")
	if err := ft.SetPage("nb", "p1", first); err != nil {
		t.Fatal(err)
	}
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	svc, n, _ := newService(t, storage)
	if _, err := svc.storage.GetCachedTree(uid); err != nil { // the service's tree is cached before the upload
		t.Fatal(err)
	}
	second := rmBytes("v2 written on the tablet")
	if err := ft.SetPage("nb", "p1", second); err != nil {
		t.Fatal(err)
	}
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SavePage(uid, "nb", "p1", sha256Hex(first), rmBytes("v1 + ai")); !errors.Is(err, ErrPageChanged) {
		t.Fatalf("want ErrPageChanged, got %v", err)
	}
	if got := ft.ServerBlob("nb", "nb/p1.rm"); !bytes.Equal(got, second) {
		t.Fatalf("tablet's page overwritten: %q", got)
	}
	if n.count() != 0 {
		t.Fatalf("notified: %d", n.count())
	}
}

func TestSavePageRefusesSync10(t *testing.T) {
	_, storage := newHarness(t, uid, false)
	svc, _, _ := newService(t, storage)
	if _, err := svc.SavePage(uid, "nb", "p1", "x", rmBytes("")); err == nil {
		t.Fatal("sync10 user accepted")
	}
}
