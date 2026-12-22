package autoorganize

import (
	"bytes"
	"errors"
	"math/rand"
	"strings"
	"testing"
)

func TestIdxBetween(t *testing.T) {
	cases := [][2]string{{"", ""}, {"", "ba"}, {"ba", ""}, {"ba", "bb"}, {"ba", "bc"}, {"bz", "c"}, {"b", "b1"},
		{"gz", "gzn"}, {"a", "a01"}, {"", "1"}, {"zz", ""}, {"ba", "ba1"}}
	r := rand.New(rand.NewSource(1))
	for i := 0; i < 2000; i++ {
		a, b := randIdx(r), randIdx(r)
		if a == b {
			continue
		}
		if a > b {
			a, b = b, a
		}
		cases = append(cases, [2]string{a, b})
	}
	for _, c := range cases {
		got := idxBetween(c[0], c[1])
		if !(got > c[0] && (c[1] == "" || got < c[1])) || strings.HasSuffix(got, "0") {
			t.Fatalf("idxBetween(%q, %q) = %q", c[0], c[1], got)
		}
	}
	// keep splitting the same gap: still ordered
	lo, hi := "ba", "bb"
	for i := 0; i < 50; i++ {
		m := idxBetween(lo, hi)
		if !(m > lo && m < hi) {
			t.Fatalf("split %d: %q not in (%q, %q)", i, m, lo, hi)
		}
		lo = m
	}
}

func randIdx(r *rand.Rand) string {
	n := 1 + r.Intn(4)
	b := make([]byte, n)
	for i := range b {
		b[i] = idxDigits[r.Intn(len(idxDigits))]
	}
	if b[n-1] == '0' {
		b[n-1] = '1'
	}
	return string(b)
}

const opsContent = `{"cPages":{"pages":[` +
	`{"id":"a","idx":{"timestamp":"1:2","value":"ba"},"template":{"timestamp":"1:2","value":"P Lines small"}},` +
	`{"id":"gone","idx":{"timestamp":"1:2","value":"bb"},"deleted":{"timestamp":"1:7","value":1}},` +
	`{"id":"b","idx":{"timestamp":"1:2","value":"bc"}}` +
	`]},"pageCount":2,"other":{"keep":true}}`

func TestPatchContentInsertPage(t *testing.T) {
	out, err := patchContentInsertPage([]byte(opsContent), "a", "b", "n", 1700000000000)
	if err != nil {
		t.Fatal(err)
	}
	info := ParseContent(out)
	if got := strings.Join(info.PageOrder, ","); got != "a,n,b" {
		t.Fatalf("order %s", got)
	}
	for _, want := range []string{`"value":"P Lines small"`, `"pageCount":3`, `"other":{"keep":true}`, `"timestamp":"1:8"`, `"modifed":"1700000000000"`} {
		if !bytes.Contains(out, []byte(want)) {
			t.Errorf("missing %s in %s", want, out)
		}
	}
	// the new idx sits after the removed page's, so restoring that one keeps its place before n
	if bytes.Contains(out, []byte(`"value":"bb"},"modifed"`)) {
		t.Errorf("idx collides with the removed page: %s", out)
	}
	start, err := patchContentInsertPage([]byte(opsContent), "", "a", "s", 1)
	if err != nil || strings.Join(ParseContent(start).PageOrder, ",") != "s,a,b" {
		t.Fatalf("at start: %v %v", ParseContent(start).PageOrder, err)
	}
	end, err := patchContentInsertPage([]byte(opsContent), "b", "", "e", 1)
	if err != nil || strings.Join(ParseContent(end).PageOrder, ",") != "a,b,e" {
		t.Fatalf("at end: %v %v", ParseContent(end).PageOrder, err)
	}
	for _, c := range [][2]string{{"a", ""}, {"b", "a"}, {"x", "b"}, {"", "b"}} {
		if _, err := patchContentInsertPage([]byte(opsContent), c[0], c[1], "n", 1); !errors.Is(err, ErrPageChanged) {
			t.Errorf("not neighbours %v: %v", c, err)
		}
	}
	if _, err := patchContentInsertPage([]byte(opsContent), "a", "b", "gone", 1); !errors.Is(err, ErrPageExists) {
		t.Errorf("taken id: %v", err)
	}
}

func TestPatchContentSetDeleted(t *testing.T) {
	out, err := patchContentSetDeleted([]byte(opsContent), "a", true, 5)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(ParseContent(out).PageOrder, ","); got != "b" {
		t.Fatalf("after remove: %s", got)
	}
	if !bytes.Contains(out, []byte(`"deleted":{"timestamp":"1:8","value":1}`)) || !bytes.Contains(out, []byte(`"pageCount":1`)) {
		t.Fatalf("mark: %s", out)
	}
	if _, err := patchContentSetDeleted(out, "b", true, 6); !errors.Is(err, ErrLastPage) {
		t.Fatalf("last page: %v", err)
	}
	back, err := patchContentSetDeleted([]byte(opsContent), "gone", false, 7)
	if err != nil || strings.Join(ParseContent(back).PageOrder, ",") != "a,gone,b" {
		t.Fatalf("restore keeps its place: %v %v", ParseContent(back).PageOrder, err)
	}
	if !bytes.Contains(back, []byte(`"deleted":{"timestamp":"1:8","value":0}`)) {
		t.Fatalf("restore mark: %s", back)
	}
	for _, c := range []struct {
		id  string
		del bool
	}{{"gone", true}, {"a", false}, {"nope", true}} {
		if _, err := patchContentSetDeleted([]byte(opsContent), c.id, c.del, 1); !errors.Is(err, ErrNoSuchPage) {
			t.Errorf("%v: %v", c, err)
		}
	}
}

func TestInsertRemoveRestoreOnTheServer(t *testing.T) {
	ft, storage := newHarness(t, uid, true)
	ft.Notebook("nb", "inbox", "")
	for _, p := range []string{"p1", "p2"} {
		if err := ft.SetPage("nb", p, rmBytes(p)); err != nil {
			t.Fatal(err)
		}
	}
	if err := ft.Sync(); err != nil {
		t.Fatal(err)
	}
	svc, n, _ := newService(t, storage)
	blank := rmBytes("")
	order := func() string { return strings.Join(ParseContent(mustJSON(t, ft.ServerContent("nb"))).PageOrder, ",") }

	if err := svc.InsertPage(uid, "nb", "p1", "p2", "new", []byte("junk")); !errors.Is(err, ErrNotRM) {
		t.Fatalf("not rm: %v", err)
	}
	if err := svc.InsertPage(uid, "nb", "p2", "p1", "new", blank); !errors.Is(err, ErrPageChanged) {
		t.Fatalf("not neighbours: %v", err)
	}
	if err := svc.InsertPage(uid, "missing", "", "", "new", blank); !errors.Is(err, ErrVanished) {
		t.Fatalf("missing doc: %v", err)
	}
	if err := svc.InsertPage(uid, "nb", "p1", "p2", "new", blank); err != nil {
		t.Fatal(err)
	}
	if got := order(); got != "p1,new,p2" {
		t.Fatalf("order after insert: %s", got)
	}
	if err := svc.InsertPage(uid, "nb", "p1", "p2", "new", blank); err != nil || n.count() != 1 {
		t.Fatalf("retry: %v, notified %d", err, n.count())
	}
	// the new page can be written on like any other
	if _, err := svc.SavePage(uid, "nb", "new", sha256Hex(blank), rmBytes("first line")); err != nil {
		t.Fatalf("save on the inserted page: %v", err)
	}
	if err := svc.SetPageDeleted(uid, "nb", "p1", true); err != nil {
		t.Fatal(err)
	}
	if got := order(); got != "new,p2" {
		t.Fatalf("order after remove: %s", got)
	}
	if got := ft.ServerBlob("nb", "nb/p1.rm"); !bytes.Equal(got, rmBytes("p1")) {
		t.Fatalf("removed page's ink must stay: %q", got)
	}
	if err := svc.SetPageDeleted(uid, "nb", "p1", false); err != nil {
		t.Fatal(err)
	}
	if got := order(); got != "p1,new,p2" {
		t.Fatalf("order after restore: %s", got)
	}
	// the tablet, pulling everything, has the pages in that order
	if err := ft.Load(); err != nil {
		t.Fatal(err)
	}
	if got := ft.Docs["nb"].RM["new"]; !bytes.Equal(got, rmBytes("first line")) {
		t.Fatalf("tablet page = %q", got)
	}
}
