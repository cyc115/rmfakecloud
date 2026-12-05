package ui

import (
	"bytes"
	"fmt"
	"regexp"
	"sort"
	"strconv"
)

// reorderPDF moves every object that is not a stream (page dictionaries, the
// page tree, resources, fonts) to the front of the file, keeping the bytes of
// each object as they are and writing a new cross-reference table.
//
// Why: pdf.js loads a page through range requests, and to find page N it reads
// the page dictionaries before it. rm-pages (pypdf) writes each page's
// dictionary next to its ink stream, so those dictionaries are spread over the
// whole file and "only the page I look at" still fetched most of it. With the
// small objects packed at the front, a page costs the front, the
// cross-reference table and that page's own streams.
//
// Only classic files are rewritten: one xref table, no incremental updates
// (/Prev), no cross-reference streams. Anything else, or anything that does not
// parse exactly, is returned unchanged.
func reorderPDF(data []byte) []byte {
	out, err := reorderPDFErr(data)
	if err != nil {
		return data
	}
	return out
}

var (
	reXrefSub  = regexp.MustCompile(`^(\d+) (\d+)$`)
	reObjStart = regexp.MustCompile(`^(\d+) (\d+) obj\b`)
)

type pdfObj struct {
	num, gen   int
	start, end int
	stream     bool
}

func reorderPDFErr(data []byte) ([]byte, error) {
	sx := bytes.LastIndex(data, []byte("startxref"))
	if sx < 0 {
		return nil, fmt.Errorf("no startxref")
	}
	fields := bytes.Fields(data[sx+len("startxref"):])
	if len(fields) < 1 {
		return nil, fmt.Errorf("no xref offset")
	}
	xref, err := strconv.Atoi(string(fields[0]))
	if err != nil || xref <= 0 || xref >= sx {
		return nil, fmt.Errorf("bad xref offset")
	}
	if !bytes.HasPrefix(data[xref:], []byte("xref")) {
		return nil, fmt.Errorf("not a classic xref table")
	}
	tr := bytes.Index(data[xref:sx], []byte("trailer"))
	if tr < 0 {
		return nil, fmt.Errorf("no trailer")
	}
	trailer := data[xref+tr : sx]
	if bytes.Contains(trailer, []byte("/Prev")) || bytes.Contains(trailer, []byte("/XRefStm")) {
		return nil, fmt.Errorf("incremental or hybrid file")
	}

	// the xref table: subsections "first count", then count 20-byte entries
	lines := bytes.Split(bytes.ReplaceAll(data[xref+len("xref"):xref+tr], []byte("\r"), []byte("\n")), []byte("\n"))
	var objs []pdfObj
	cur, left := 0, 0
	for _, l := range lines {
		l = bytes.TrimSpace(l)
		if len(l) == 0 {
			continue
		}
		if left == 0 {
			m := reXrefSub.FindSubmatch(l)
			if m == nil {
				return nil, fmt.Errorf("bad xref subsection %q", l)
			}
			cur, _ = strconv.Atoi(string(m[1]))
			left, _ = strconv.Atoi(string(m[2]))
			continue
		}
		f := bytes.Fields(l)
		if len(f) != 3 {
			return nil, fmt.Errorf("bad xref entry %q", l)
		}
		if string(f[2]) == "n" {
			off, err1 := strconv.Atoi(string(f[0]))
			gen, err2 := strconv.Atoi(string(f[1]))
			if err1 != nil || err2 != nil || off <= 0 || off >= xref {
				return nil, fmt.Errorf("bad xref entry %q", l)
			}
			objs = append(objs, pdfObj{num: cur, gen: gen, start: off})
		}
		cur++
		left--
	}
	if left != 0 || len(objs) == 0 {
		return nil, fmt.Errorf("short xref table")
	}

	sort.Slice(objs, func(i, j int) bool { return objs[i].start < objs[j].start })
	maxNum := 0
	for i := range objs {
		o := &objs[i]
		if i > 0 && o.start == objs[i-1].start {
			return nil, fmt.Errorf("two objects at one offset")
		}
		o.end = xref
		if i+1 < len(objs) {
			o.end = objs[i+1].start
		}
		body := data[o.start:o.end]
		m := reObjStart.FindSubmatch(body)
		if m == nil || string(m[1]) != strconv.Itoa(o.num) || string(m[2]) != strconv.Itoa(o.gen) {
			return nil, fmt.Errorf("object %d not at its offset", o.num)
		}
		if !bytes.Contains(body, []byte("endobj")) {
			return nil, fmt.Errorf("object %d has no endobj", o.num)
		}
		o.stream = bytes.Contains(body, []byte("endstream"))
		if o.num > maxNum {
			maxNum = o.num
		}
	}

	var buf bytes.Buffer
	buf.Grow(len(data) + 64)
	buf.Write(data[:objs[0].start]) // header and binary comment
	offsets := make(map[int]int, len(objs))
	gens := make(map[int]int, len(objs))
	for _, wantStream := range []bool{false, true} {
		for _, o := range objs {
			if o.stream != wantStream {
				continue
			}
			offsets[o.num] = buf.Len()
			gens[o.num] = o.gen
			body := data[o.start:o.end]
			buf.Write(body)
			if len(body) > 0 && body[len(body)-1] != '\n' && body[len(body)-1] != '\r' {
				buf.WriteByte('\n')
			}
		}
	}
	newXref := buf.Len()
	fmt.Fprintf(&buf, "xref\n0 %d\n", maxNum+1)
	for n := 0; n <= maxNum; n++ {
		if off, ok := offsets[n]; ok {
			fmt.Fprintf(&buf, "%010d %05d n\r\n", off, gens[n])
		} else if n == 0 {
			buf.WriteString("0000000000 65535 f\r\n")
		} else {
			buf.WriteString("0000000000 00000 f\r\n")
		}
	}
	buf.Write(trailer)
	fmt.Fprintf(&buf, "startxref\n%d\n%%%%EOF\n", newXref)
	return buf.Bytes(), nil
}
