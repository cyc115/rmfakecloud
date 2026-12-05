package ui

import (
	"bytes"
	"fmt"
	"regexp"
	"strconv"
	"testing"
)

// classicPDF a file in pypdf's layout: each page dict next to its stream
func classicPDF() []byte {
	var b bytes.Buffer
	b.WriteString("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
	off := map[int]int{}
	obj := func(n int, body string) {
		off[n] = b.Len()
		fmt.Fprintf(&b, "%d 0 obj\n%s\nendobj\n", n, body)
	}
	obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	obj(2, "<< /Type /Pages /Kids [ 3 0 R 5 0 R ] /Count 2 >>")
	obj(3, "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>")
	obj(4, "<< /Length 8 >>\nstream\nq 1 0 0 \nendstream")
	obj(5, "<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>")
	obj(6, "<< /Length 8 >>\nstream\nQ 0 1 0 \nendstream")
	x := b.Len()
	b.WriteString("xref\n0 7\n0000000000 65535 f \n")
	for n := 1; n <= 6; n++ {
		fmt.Fprintf(&b, "%010d 00000 n \n", off[n])
	}
	fmt.Fprintf(&b, "trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", x)
	return b.Bytes()
}

// objectsAt every object as the new xref table points to it
func objectsAt(t *testing.T, d []byte) map[int]string {
	t.Helper()
	m := regexp.MustCompile(`startxref\n(\d+)`).FindSubmatch(d)
	if m == nil {
		t.Fatal("no startxref")
	}
	x, _ := strconv.Atoi(string(m[1]))
	if !bytes.HasPrefix(d[x:], []byte("xref\n0 7\n")) {
		t.Fatalf("xref not at %d", x)
	}
	got := map[int]string{}
	for n, e := range bytes.Split(bytes.ReplaceAll(d[x+len("xref\n0 7\n"):], []byte("\r"), nil), []byte("\n"))[:7] {
		f := bytes.Fields(e)
		if string(f[2]) != "n" {
			continue
		}
		o, _ := strconv.Atoi(string(f[0]))
		end := bytes.Index(d[o:], []byte("endobj"))
		got[n] = string(d[o : o+end])
	}
	return got
}

func TestReorderPDFPacksDictsFirst(t *testing.T) {
	in := classicPDF()
	out := reorderPDF(in)
	if bytes.Equal(in, out) {
		t.Fatal("not rewritten")
	}
	before, after := objectsAt(t, in), objectsAt(t, out)
	if len(after) != 6 {
		t.Fatalf("objects: %d", len(after))
	}
	for n, body := range before {
		if after[n] != body {
			t.Fatalf("object %d changed: %q", n, after[n])
		}
	}
	// every page dict precedes every stream
	lastDict := bytes.LastIndex(out, []byte("/Type /Page "))
	firstStream := bytes.Index(out, []byte("stream\n"))
	if lastDict > firstStream {
		t.Fatalf("a page dict (%d) after a stream (%d)", lastDict, firstStream)
	}
	if !bytes.HasSuffix(out, []byte("%%EOF\n")) || !bytes.Contains(out, []byte("/Root 1 0 R")) {
		t.Fatal("trailer lost")
	}
}

func TestReorderPDFLeavesOtherFilesAlone(t *testing.T) {
	for name, d := range map[string][]byte{
		"incremental": bytes.Replace(classicPDF(), []byte("/Size 7"), []byte("/Size 7 /Prev 10"), 1),
		"xref stream": []byte("%PDF-1.7\n1 0 obj\n<< /Type /XRef >>\nstream\nx\nendstream\nendobj\nstartxref\n9\n%%EOF\n"),
		"garbage":     []byte("not a pdf"),
		"bad offset":  bytes.Replace(classicPDF(), []byte("0000000015 00000 n"), []byte("0000000016 00000 n"), 1),
	} {
		if out := reorderPDF(d); !bytes.Equal(out, d) {
			t.Errorf("%s: rewritten", name)
		}
	}
}
