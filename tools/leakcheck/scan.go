package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"unicode/utf8"
)

var (
	imageExts    = []string{".png", ".jpg", ".jpeg", ".gif", ".webp", ".webm", ".mp4"}
	printableRun = regexp.MustCompile(`[\x20-\x7e\t]{6,}`)
)

// match is a deny pattern's match in a text, by its byte offsets.
type match struct {
	pattern, start, end int
}

// finding is a reported match: on a line of a file (place "12"), in a printable run of a binary file
// (place "@340", its offset), in a file's path (place ""), or in a commit's or tag's field or message
// (no file; place "author email", "message:3" …).
type finding struct {
	commit  string
	file    string
	place   string
	pattern int
	text    string
}

// image is an image whose sha256 images-reviewed.txt does not list.
type image struct {
	commit, file, sum string
}

// content is what a file's contents hold: their findings, file and commit left to the caller, and
// their sha256.
type content struct {
	findings []finding
	sum      string
}

// report is what a check read and found.
type report struct {
	read     string
	skipped  int
	refusal  string
	findings []finding
	images   []image
}

// fileCheck is what tree mode found in one file; gone when git lists a file the work tree lacks.
type fileCheck struct {
	findings []finding
	image    *image
	skipped  bool
	gone     bool
	err      error
}

// checkTree reads every file of the tree at root.
func (l *lists) checkTree(root string) (*report, error) {
	files, err := treeFiles(root)
	if err != nil {
		return nil, err
	}
	checks := make([]fileCheck, len(files))
	parallel(len(files), func(i int) { checks[i] = l.checkFile(root, files[i]) })
	r := &report{refusal: "take each term out of the tree"}
	read := 0
	for _, c := range checks {
		if c.err != nil {
			return nil, c.err
		}
		if !c.gone {
			read++
		}
		r.findings = append(r.findings, c.findings...)
		if c.image != nil {
			r.images = append(r.images, *c.image)
		}
		if c.skipped {
			r.skipped++
		}
	}
	r.read = "read " + count(read, "file", "files")
	return r, nil
}

// checkFile checks a file of the tree: its path and, unless exclude.txt names it, its contents. A
// symbolic link's contents are its target, as git keeps them.
func (l *lists) checkFile(root, file string) fileCheck {
	full := filepath.Join(root, filepath.FromSlash(file))
	info, err := os.Lstat(full)
	if errors.Is(err, fs.ErrNotExist) {
		return fileCheck{gone: true}
	}
	if err != nil {
		return fileCheck{err: err}
	}
	c := fileCheck{findings: l.pathFindings("", file)}
	switch {
	case l.excluded(file):
		c.skipped = true
		return c
	case info.IsDir():
		return c
	}
	var data []byte
	if info.Mode()&fs.ModeSymlink != 0 {
		target, err := os.Readlink(full)
		data, c.err = []byte(target), err
	} else {
		data, c.err = os.ReadFile(full)
	}
	if c.err != nil {
		return c
	}
	found := l.checkContent(data)
	for _, f := range found.findings {
		f.file = file
		c.findings = append(c.findings, f)
	}
	if l.unreviewed(file, found.sum) {
		c.image = &image{file: file, sum: found.sum}
	}
	return c
}

// checkContent checks a file's contents: each line of a text file, or each printable run of 6 or
// more bytes of a binary one (a NUL in its first 8000 bytes, as git tells them apart).
func (l *lists) checkContent(data []byte) content {
	sum := sha256.Sum256(data)
	c := content{sum: hex.EncodeToString(sum[:])}
	if bytes.IndexByte(data[:min(len(data), 8000)], 0) >= 0 {
		for _, run := range printableRun.FindAllIndex(data, -1) {
			text := string(data[run[0]:run[1]])
			for _, m := range l.matches(text) {
				c.findings = append(c.findings, m.finding("@"+strconv.Itoa(run[0]), text))
			}
		}
		return c
	}
	lines := strings.Split(string(data), "\n")
	if lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	for i, line := range lines {
		line = strings.TrimSuffix(line, "\r")
		for _, m := range l.matches(line) {
			c.findings = append(c.findings, m.finding(strconv.Itoa(i+1), line))
		}
	}
	return c
}

func (l *lists) pathFindings(commit, file string) []finding {
	var found []finding
	for _, m := range l.matches(file) {
		found = append(found, finding{commit: commit, file: file, pattern: m.pattern})
	}
	return found
}

// matches answers the deny matches in text that no allow match covers.
func (l *lists) matches(text string) []match {
	var found []match
	var allowed [][]int
	allowRead := false
	for _, p := range l.deny {
		for _, m := range p.re.FindAllStringIndex(text, -1) {
			if !allowRead {
				for _, a := range l.allow {
					allowed = append(allowed, a.FindAllStringIndex(text, -1)...)
				}
				allowRead = true
			}
			if !slices.ContainsFunc(allowed, func(a []int) bool { return a[0] <= m[0] && m[1] <= a[1] }) {
				found = append(found, match{pattern: p.n, start: m[0], end: m[1]})
			}
		}
	}
	return found
}

func (l *lists) unreviewed(file, sum string) bool {
	return slices.Contains(imageExts, strings.ToLower(path.Ext(file))) && !l.reviewed[sum]
}

func (m match) finding(place, text string) finding {
	return finding{place: place, pattern: m.pattern, text: excerpt(text, m.start, m.end)}
}

// excerpt answers the text around text[start:end]: all of it when it is short, else about 160
// bytes from a little before the match; tabs as spaces and other control characters as '?'.
func excerpt(text string, start, end int) string {
	const width, before = 160, 60
	if len(text) > width {
		lo := max(0, start-before)
		hi := min(len(text), max(end, lo+width))
		for lo > 0 && !utf8.RuneStart(text[lo]) {
			lo--
		}
		for hi < len(text) && !utf8.RuneStart(text[hi]) {
			hi++
		}
		cut := text[lo:hi]
		if lo > 0 {
			cut = "…" + cut
		}
		if hi < len(text) {
			cut += "…"
		}
		text = cut
	}
	return strings.Map(func(r rune) rune {
		switch {
		case r == '\t':
			return ' '
		case r < 0x20 || r == 0x7f:
			return '?'
		}
		return r
	}, strings.TrimSpace(text))
}

// treeFiles lists the files tree mode reads, as sorted slash paths relative to root: what git lists
// when root is the top of a work tree, else a walk.
func treeFiles(root string) ([]string, error) {
	if !isWorkTreeTop(root) {
		return walkFiles(root)
	}
	out, err := git(root, "ls-files", "-z", "-co", "--exclude-standard")
	if err != nil {
		return nil, err
	}
	files := strings.Split(strings.TrimSuffix(out, "\x00"), "\x00")
	slices.Sort(files)
	return slices.DeleteFunc(slices.Compact(files), func(f string) bool { return f == "" }), nil
}

func isWorkTreeTop(root string) bool {
	top, err := git(root, "rev-parse", "--show-toplevel")
	if err != nil {
		return false
	}
	want, err := filepath.Abs(root)
	if err != nil {
		return false
	}
	if resolved, err := filepath.EvalSymlinks(want); err == nil {
		want = resolved
	}
	return filepath.Clean(strings.TrimSpace(top)) == want
}

// walkFiles lists the files under root but .git, those in node_modules folders and those the root
// .gitignore names (the build outputs), as sorted slash paths.
func walkFiles(root string) ([]string, error) {
	ignored, err := rootIgnores(root)
	if err != nil {
		return nil, err
	}
	var files []string
	err = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		skip := d.Name() == ".git" || (d.IsDir() && d.Name() == "node_modules") || ignored(rel)
		switch {
		case rel == ".":
		case skip && d.IsDir():
			return filepath.SkipDir
		case !skip && !d.IsDir():
			files = append(files, rel)
		}
		return nil
	})
	slices.Sort(files)
	return files, err
}

// rootIgnores answers whether the .gitignore at root names a slash path: a line holding a slash
// (but at its end) names it from the root, any other line a file or folder name anywhere; each is a
// glob as path.Match takes it.
func rootIgnores(root string) (func(string) bool, error) {
	data, err := readOptional(filepath.Join(root, ".gitignore"))
	if err != nil {
		return nil, err
	}
	var anchored, names []string
	for _, line := range strings.Split(data, "\n") {
		line = strings.TrimSuffix(strings.TrimSpace(line), "/")
		switch {
		case line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "!"):
		case strings.Contains(line, "/"):
			anchored = append(anchored, strings.TrimPrefix(line, "/"))
		default:
			names = append(names, line)
		}
	}
	matches := func(globs []string, name string) bool {
		return slices.ContainsFunc(globs, func(g string) bool {
			ok, _ := path.Match(g, name)
			return ok
		})
	}
	return func(rel string) bool { return matches(anchored, rel) || matches(names, path.Base(rel)) }, nil
}

// parallel calls do(i) for each i below n, on as many goroutines as there are CPUs.
func parallel(n int, do func(i int)) {
	var next atomic.Int64
	var wg sync.WaitGroup
	for range min(n, runtime.NumCPU()) {
		wg.Go(func() {
			for i := int(next.Add(1) - 1); i < n; i = int(next.Add(1) - 1) {
				do(i)
			}
		})
	}
	wg.Wait()
}

func (r *report) clean() bool {
	return len(r.findings) == 0 && len(r.images) == 0
}

// print writes each finding and each image not reviewed to stdout, and what was read and found to
// stderr.
func (r *report) print(stdout, stderr io.Writer, dir string) {
	for _, f := range r.findings {
		fmt.Fprintln(stdout, f)
	}
	for _, im := range r.images {
		fmt.Fprintln(stdout, im)
	}
	read := r.read
	if r.skipped > 0 {
		read += fmt.Sprintf(", contents of %d skipped by exclude.txt", r.skipped)
	}
	if r.clean() {
		fmt.Fprintf(stderr, "leakcheck: clean: %s (deny-list in %s)\n", read, dir)
		return
	}
	fmt.Fprintf(stderr, "leakcheck: %s: %s (deny-list in %s)\n", r.counts(), read, dir)
	fmt.Fprintf(stderr, "leakcheck: %s; an image passes once listed in images-reviewed.txt, after a look at it\n", r.refusal)
}

// counts tells the matches, the places and files they are in, and the images not reviewed.
func (r *report) counts() string {
	var parts []string
	if len(r.findings) > 0 {
		places, files, paths := map[string]bool{}, map[string]bool{}, 0
		for _, f := range r.findings {
			places[f.commit+"\x00"+f.file+"\x00"+f.place] = true
			if f.file != "" {
				files[f.file] = true
			}
			if f.file != "" && f.place == "" {
				paths++
			}
		}
		s := fmt.Sprintf("%s on %s", count(len(r.findings), "match", "matches"), count(len(places), "location", "locations"))
		if len(files) > 0 {
			s += " in " + count(len(files), "file", "files")
		}
		if paths > 0 {
			s += fmt.Sprintf(" (%d on paths)", paths)
		}
		parts = append(parts, s)
	}
	if len(r.images) > 0 {
		parts = append(parts, count(len(r.images), "image", "images")+" not reviewed")
	}
	return strings.Join(parts, ", ")
}

func (f finding) String() string {
	at := strings.TrimSpace(f.commit + " " + f.file)
	switch {
	case f.file == "":
		return fmt.Sprintf("%s %s: pattern #%d: %s", at, f.place, f.pattern, f.text)
	case f.place == "":
		return fmt.Sprintf("%s: pattern #%d in the path", at, f.pattern)
	}
	return fmt.Sprintf("%s:%s: pattern #%d: %s", at, f.place, f.pattern, f.text)
}

func (im image) String() string {
	return strings.TrimSpace(im.commit+" "+im.file) + ": image not reviewed, sha256 " + im.sum
}

func count(n int, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return strconv.Itoa(n) + " " + many
}
