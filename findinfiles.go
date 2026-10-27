package main

// findinfiles.go: GET /api/findinfiles, Find in Files: git grep across a project's repos. Each repo
// gets its own git grep over its tracked and untracked files (ignored ones stay out). A project
// root that is no repo gets one more, git grep --no-index over the root's own files and plain
// directories, with every repo below it excluded by pathspec: --max-depth cannot keep that search
// out of the repos, as git grep ignores it once a pathspec has wildcards, which file masks do.
// Matches carry the ranges git itself matched, read from its colour codes, so highlights always
// agree with the engine that searched: fixed strings, PCRE, or POSIX ERE where git lacks PCRE.

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

const (
	findTimeout    = 10 * time.Second
	findMaxLines   = 2000    // matching lines in one answer, shared fairly among the repos
	findMaxPerFile = 100     // matching lines per file (git grep --max-count)
	findMaxText    = 400     // bytes of a matching line sent, around its first match
	findTextBefore = 80      // ... of them before the first match
	findMaxRanges  = 50      // highlighted ranges per line
	findMaxLine    = 8 << 20 // bytes of a matching line read
	findMaxQuery   = 1000
	findMaxMasks   = 20
	findMaxMask    = 200
	findScanDepth  = 4     // how deep a search looks for repos itself, before the project's first index
	findScanDirs   = 20000 // ... and how many directories it looks at
	findProbePath  = ".workbench-regex-check"
)

// findIndexWait is how long a search waits for its project's first index, which lists the repos.
var findIndexWait = 5 * time.Second

// git paints matches in grepMarkColor, an unusual 24-bit colour, so that source text never holds its
// escape sequence; the rest of git's output stays unpainted.
const (
	grepMarkColor = "#0b1d2e"
	grepMarkStart = "\x1b[38;2;11;29;46m"
	grepMarkEnd   = "\x1b[m"
)

// Search engines, as the answer names them.
const (
	engineFixed = "fixed"
	enginePCRE  = "pcre"
	engineERE   = "ere"
)

// grepNoPCRE is set once git turns out to lack PCRE: regular expressions are POSIX ERE from then on.
var grepNoPCRE atomic.Bool

func init() {
	routeRegistrars = append(routeRegistrars, func(s *server, mux *http.ServeMux) {
		mux.HandleFunc("GET /api/findinfiles", s.handleFindInFiles)
	})
}

type grepMask struct {
	glob    string
	exclude bool
}

type grepOpts struct {
	query     string
	matchCase bool
	word      bool
	regex     bool
	masks     []grepMask
	dir       string // the project-relative directory searched, with slashes; "" for all
	engine    string // engineFixed, enginePCRE or engineERE
}

type grepMatch struct {
	Path   string   `json:"path"`   // absolute
	Rel    string   `json:"rel"`    // relative to the project, with slashes
	Repo   string   `json:"repo"`   // the repo searched, relative to the project ("" for the root, or a root that is no repo)
	Line   int      `json:"line"`   // 0-based
	Col    int      `json:"col"`    // UTF-16 column of the first match in the whole line
	Text   string   `json:"text"`   // the line, cut to 400 bytes around its first match
	Cut    int      `json:"cut"`    // UTF-16 units cut from the start of the line
	Ranges [][2]int `json:"ranges"` // UTF-16 [start, end) of the matches within text
}

type grepResult struct {
	Matches   []grepMatch `json:"matches"`
	Files     int         `json:"files"`              // files with matches in the answer
	Truncated bool        `json:"truncated"`          // there are more matches than the answer holds
	TimedOut  bool        `json:"timedOut,omitempty"` // the search ran out of time: matches are what came so far
	Engine    string      `json:"engine"`             // "fixed", "pcre" or "ere"
	Millis    int64       `json:"ms"`
	Errors    []string    `json:"errors,omitempty"` // repos whose search failed, and notes
}

// handleFindInFiles is GET /api/findinfiles?project&q[&case=1][&word=1][&regex=1][&mask=…][&dir=…]:
// up to 2000 matching lines across the project's repos (100 per file), shared fairly among the
// repos when there are more, sorted by path and line. case=1 matches case, which is ignored by
// default; word=1 matches whole words; regex=1 takes q as a regular expression, PCRE when git has
// it and else POSIX ERE (engine says which), and answers 400 with git's message for a bad one.
// mask is a comma-separated list of file masks, "!" marking those to leave out; a mask without a
// slash matches file names in every directory. dir limits the search to a project directory.
// Files with unsaved edits are searched as saved.
func (s *server) handleFindInFiles(w http.ResponseWriter, r *http.Request) {
	p, err := s.toolProject(r.URL.Query().Get("project"))
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	o, err := parseGrepOpts(r.URL.Query())
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	root := p.cfg.Path
	if !projectDirExists(root, o.dir) {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("no directory %q in the project", o.dir))
		return
	}
	start := time.Now()
	ctx, cancel := context.WithTimeout(r.Context(), findTimeout)
	defer cancel()
	if o.engine, err = grepEngine(ctx, root, o); err != nil {
		var pe *grepPatternError
		if errors.As(err, &pe) {
			httpErr(w, http.StatusBadRequest, err)
		} else {
			httpErr(w, http.StatusInternalServerError, err)
		}
		return
	}
	repos, note := searchRepos(ctx, p)
	res := grepProject(ctx, root, repos, o, findMaxLines)
	if note != "" {
		res.Errors = append([]string{note}, res.Errors...)
	}
	res.Engine = o.engine
	res.Millis = time.Since(start).Milliseconds()
	writeJSON(w, res)
}

func parseGrepOpts(q url.Values) (grepOpts, error) {
	o := grepOpts{query: q.Get("q"), matchCase: q.Get("case") == "1", word: q.Get("word") == "1", regex: q.Get("regex") == "1"}
	if o.query == "" || len(o.query) > findMaxQuery || strings.ContainsAny(o.query, "\n\r\x00") || !utf8.ValidString(o.query) {
		return o, fmt.Errorf("bad query: 1 to %d bytes of text on one line", findMaxQuery)
	}
	var err error
	if o.dir, err = searchDir(q.Get("dir")); err != nil {
		return o, err
	}
	o.masks, err = parseMasks(q.Get("mask"))
	return o, err
}

// searchDir checks the directory a search is limited to: relative to the project, inside it.
func searchDir(dir string) (string, error) {
	dir = filepath.ToSlash(dir)
	if strings.HasPrefix(dir, "/") || strings.ContainsFunc(dir, unicode.IsControl) {
		return "", errors.New("bad dir: a directory relative to the project")
	}
	switch dir = path.Clean(dir); {
	case dir == ".":
		return "", nil
	case dir == ".." || strings.HasPrefix(dir, "../"):
		return "", errors.New("bad dir: a directory relative to the project")
	}
	return dir, nil
}

// projectDirExists reports whether dir, relative to root, is a directory that stays inside root
// once symlinks are resolved.
func projectDirExists(root, dir string) bool {
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return false
	}
	real, err := filepath.EvalSymlinks(filepath.Join(root, filepath.FromSlash(dir)))
	if err != nil || !pathInside(realRoot, real) {
		return false
	}
	fi, err := os.Stat(real)
	return err == nil && fi.IsDir()
}

// parseMasks reads the comma-separated file masks of a search.
func parseMasks(s string) ([]grepMask, error) {
	var masks []grepMask
	for m := range strings.SplitSeq(s, ",") {
		m = strings.TrimSpace(m)
		exclude := strings.HasPrefix(m, "!")
		m = strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(strings.TrimPrefix(m, "!")), "./"), "/")
		if m == "" {
			continue
		}
		if len(m) > findMaxMask || strings.ContainsFunc(m, unicode.IsControl) || slices.Contains(strings.Split(m, "/"), "..") {
			return nil, fmt.Errorf("bad file mask %q", m)
		}
		masks = append(masks, grepMask{glob: m, exclude: exclude})
	}
	if len(masks) > findMaxMasks {
		return nil, fmt.Errorf("at most %d file masks", findMaxMasks)
	}
	return masks, nil
}

// grepPatternError is a regular expression git refuses.
type grepPatternError struct{ msg string }

func (e *grepPatternError) Error() string { return "bad regular expression: " + e.msg }

// grepEngine picks the engine of a search and checks a regular expression with it, by running git
// grep on no files at all: git compiles the pattern first and stops at a bad one. The check is
// git's own, so it agrees with the search whatever regex library git has.
func grepEngine(ctx context.Context, root string, o grepOpts) (string, error) {
	if !o.regex {
		return engineFixed, nil
	}
	engine := enginePCRE
	if grepNoPCRE.Load() {
		engine = engineERE
	}
	for {
		_, err := gitTool(ctx, root, nil, "grep", "--no-index", engineFlag(engine), "-e", o.query, "--", ":(literal)"+findProbePath)
		var ge *gitError
		if err == nil || errors.As(err, &ge) && ge.code == 1 {
			return engine, nil
		}
		switch {
		case ge == nil || ctx.Err() != nil:
			return "", err
		case engine == enginePCRE && strings.Contains(ge.msg, "USE_LIBPCRE") && !strings.HasPrefix(ge.msg, "-e option"):
			grepNoPCRE.Store(true)
			engine = engineERE
		case ge.code == 128:
			return "", &grepPatternError{msg: strings.TrimPrefix(ge.msg, "-e option, ")}
		default:
			return "", err
		}
	}
}

func engineFlag(engine string) string {
	switch engine {
	case enginePCRE:
		return "-P"
	case engineERE:
		return "-E"
	}
	return "-F"
}

// searchRepos lists the project's repos for a search, project-relative with slashes ("" for the
// root). The index knows them: until the project's first index is done the search waits for it a
// little, and then looks for repos itself, a few levels deep, saying so in note.
func searchRepos(ctx context.Context, p *project) (repos []string, note string) {
	if waitFirstIndex(ctx, p, findIndexWait) {
		return projectRepoDirs(p), ""
	}
	return scanRepos(ctx, p.cfg.Path, findScanDepth, findScanDirs),
		fmt.Sprintf("the project is still being indexed: repositories more than %d directories deep are not searched", findScanDepth)
}

// waitFirstIndex waits until the project has been indexed once, at most wait.
func waitFirstIndex(ctx context.Context, p *project, wait time.Duration) bool {
	deadline := time.NewTimer(wait)
	defer deadline.Stop()
	tick := time.NewTicker(25 * time.Millisecond)
	defer tick.Stop()
	for {
		state, version, _ := p.status()
		switch {
		case version > 0:
			return true
		case strings.HasPrefix(state, "error"):
			return false
		}
		select {
		case <-ctx.Done():
			return false
		case <-deadline.C:
			return false
		case <-tick.C:
		}
	}
}

// projectRepoDirs lists the repos the index found, sorted.
func projectRepoDirs(p *project) []string {
	p.mu.RLock()
	repos := make([]string, 0, len(p.git))
	for rel := range p.git {
		repos = append(repos, filepath.ToSlash(rel))
	}
	p.mu.RUnlock()
	sort.Strings(repos)
	return repos
}

// scanRepos finds the repos at most depth directories below root as the index does: directories
// with a .git entry, outside the directories it never enters and those a repo ignores. It looks at
// no more than maxDirs directories.
func scanRepos(ctx context.Context, root string, depth, maxDirs int) []string {
	repos := []string{}
	ignored := map[string]bool{}
	type dir struct {
		rel   string
		depth int
	}
	queue := []dir{{"", 0}}
	for seen := 0; len(queue) > 0 && seen < maxDirs && ctx.Err() == nil; seen++ {
		d := queue[0]
		queue = queue[1:]
		abs := filepath.Join(root, filepath.FromSlash(d.rel))
		if _, err := os.Lstat(filepath.Join(abs, ".git")); err == nil {
			repos = append(repos, d.rel)
			for _, ig := range repoIgnoredDirs(ctx, abs) {
				ignored[path.Join(d.rel, ig)] = true
			}
		}
		if d.depth == depth {
			continue
		}
		ents, _ := os.ReadDir(abs)
		for _, e := range ents {
			rel := path.Join(d.rel, e.Name())
			if e.IsDir() && !alwaysSkip[e.Name()] && !ignored[rel] {
				queue = append(queue, dir{rel, d.depth + 1})
			}
		}
	}
	sort.Strings(repos)
	return repos
}

// repoIgnoredDirs lists what the repo at dir ignores, relative to it with slashes, as the index
// reads it (gitIgnoredPaths).
func repoIgnoredDirs(ctx context.Context, dir string) []string {
	out, err := gitTool(ctx, dir, nil, "ls-files", "-o", "-i", "--exclude-standard", "--directory", "-z")
	if err != nil {
		return nil
	}
	var list []string
	for s := range strings.SplitSeq(string(out), "\x00") {
		if s = strings.TrimSuffix(s, "/"); s != "" {
			list = append(list, s)
		}
	}
	return list
}

// grepJob is one git grep of a search.
type grepJob struct {
	repo string   // the repo searched, project-relative; "" for the root, repo or not
	dir  string   // where git runs
	args []string // git's arguments
}

// grepJobs plans the git greps of a search: one for each repo the searched directory reaches (the
// innermost repo holding it, and the repos inside it), and, when no repo holds it, one over the
// root's own files and plain directories with every repo in reach excluded.
func grepJobs(root string, repos []string, o grepOpts) []grepJob {
	var jobs []grepJob
	skip := skipPathspecs(o.dir)
	owner, owned := ownerRepo(o.dir, repos)
	if !owned {
		var excl []string
		for _, r := range repos {
			if o.dir == "" || strings.HasPrefix(r, o.dir+"/") {
				excl = append(excl, r)
			}
		}
		jobs = append(jobs, grepJob{dir: root, args: grepArgs(o, true, grepPathspecs(o.masks, o.dir, excl, skip))})
	}
	for _, r := range repos {
		base := ""
		switch {
		case o.dir == "" || strings.HasPrefix(r, o.dir+"/"):
		case owned && r == owner:
			base = strings.TrimPrefix(strings.TrimPrefix(o.dir, r), "/")
		default:
			continue
		}
		jobs = append(jobs, grepJob{repo: r, dir: filepath.Join(root, filepath.FromSlash(r)), args: grepArgs(o, false, grepPathspecs(o.masks, base, nil, skip))})
	}
	return jobs
}

// ownerRepo is the innermost repo holding dir, or false when none does: dir is in a root that is
// no repo.
func ownerRepo(dir string, repos []string) (string, bool) {
	owner, owned := "", false
	for _, r := range repos {
		if (r == "" || dir == r || strings.HasPrefix(dir, r+"/")) && (!owned || len(r) > len(owner)) {
			owner, owned = r, true
		}
	}
	return owner, owned
}

// skipPathspecs keep the directories the index never enters (node_modules, .cache) out of a search,
// unless the search is inside one.
func skipPathspecs(dir string) []string {
	var specs []string
	for name := range alwaysSkip {
		if name != ".git" && !slices.Contains(strings.Split(dir, "/"), name) {
			specs = append(specs, ":(exclude,glob)**/"+name+"/**")
		}
	}
	sort.Strings(specs)
	return specs
}

// grepPathspecs are the pathspecs of one git grep, relative to where it runs: the file masks, as
// case-insensitive globs below base (a mask without a slash matches in every directory), or else
// base itself ("" for everything); then the literal paths of excludes left out, then extra.
func grepPathspecs(masks []grepMask, base string, excludes, extra []string) []string {
	prefix := ""
	if base != "" {
		prefix = globEscape(base) + "/"
	}
	var specs []string
	include := false
	for _, m := range masks {
		g := m.glob
		if !strings.Contains(g, "/") {
			g = "**/" + g
		}
		magic := ":(glob,icase)"
		if m.exclude {
			magic = ":(exclude,glob,icase)"
		} else {
			include = true
		}
		specs = append(specs, magic+prefix+g)
	}
	if !include {
		if base == "" {
			specs = append(specs, ".")
		} else {
			specs = append(specs, ":(literal)"+base)
		}
	}
	for _, e := range excludes {
		specs = append(specs, ":(exclude,literal)"+e)
	}
	return append(specs, extra...)
}

// globEscape quotes the characters a glob pathspec gives a meaning, for a literal directory name
// such as a Next.js "[id]".
func globEscape(s string) string {
	var b strings.Builder
	for _, r := range s {
		if strings.ContainsRune(`\*?[`, r) {
			b.WriteByte('\\')
		}
		b.WriteRune(r)
	}
	return b.String()
}

// grepArgs builds one git grep. Its output is "path NUL line NUL column NUL text" per matching line,
// the matches in text painted with grepMarkColor and nothing else painted. --no-recurse-submodules
// overrides a submodule.recurse config, which would refuse --untracked (and submodules are repos of
// their own here).
func grepArgs(o grepOpts, noIndex bool, pathspecs []string) []string {
	args := []string{"-c", "color.grep.matchSelected=" + grepMarkColor, "-c", "color.grep.matchContext=" + grepMarkColor}
	for _, k := range []string{"selected", "context", "filename", "lineNumber", "column", "separator", "function"} {
		args = append(args, "-c", "color.grep."+k+"=normal")
	}
	args = append(args, "grep", "--color=always", "-n", "-I", "--column", "--null", "--no-recurse-submodules",
		"--max-count", strconv.Itoa(findMaxPerFile))
	if noIndex {
		args = append(args, "--no-index", "--exclude-standard")
	} else {
		args = append(args, "--untracked")
	}
	if !o.matchCase {
		args = append(args, "-i")
	}
	if o.word {
		args = append(args, "-w")
	}
	args = append(args, engineFlag(o.engine), "-e", o.query, "--")
	return append(args, pathspecs...)
}

// grepPart is what one git grep found.
type grepPart struct {
	matches   []grepMatch
	truncated bool // it stopped at its limit or the deadline
	timedOut  bool
	err       error
}

// grepProject runs a search's git greps in parallel, each stopping at limit matching lines, and
// merges them, sharing limit fairly among them.
func grepProject(ctx context.Context, root string, repos []string, o grepOpts, limit int) grepResult {
	jobs := grepJobs(root, repos, o)
	parts := make([]grepPart, len(jobs))
	var wg sync.WaitGroup
	sem := make(chan struct{}, max(2, runtime.NumCPU()/2))
	for i, job := range jobs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
				parts[i] = runGrepJob(ctx, root, job, limit)
			case <-ctx.Done():
				parts[i] = grepPart{truncated: true, timedOut: errors.Is(ctx.Err(), context.DeadlineExceeded)}
			}
		}()
	}
	wg.Wait()
	return mergeGrepParts(parts, limit)
}

// runGrepJob runs one git grep and reads its matches, at most limit; git exits 1 when nothing
// matched.
func runGrepJob(ctx context.Context, root string, job grepJob, limit int) grepPart {
	jctx, stop := context.WithCancel(ctx)
	defer stop()
	cmd := gitToolCmd(jctx, job.dir, job.args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.StdoutPipe()
	if err != nil {
		return grepPart{err: err}
	}
	if err := cmd.Start(); err != nil {
		return grepPart{err: fmt.Errorf("git grep: %w", err)}
	}
	var part grepPart
	br := bufio.NewReaderSize(out, 64<<10)
	for {
		line, err := grepReadLine(br, findMaxLine)
		if err != nil {
			break
		}
		m, ok := parseGrepLine(line)
		if !ok {
			continue
		}
		if len(part.matches) == limit {
			part.truncated = true
			break
		}
		m.Repo = job.repo
		m.Rel = path.Join(job.repo, m.Rel)
		m.Path = filepath.Join(root, filepath.FromSlash(m.Rel))
		part.matches = append(part.matches, m)
	}
	if part.truncated {
		stop()
	}
	werr := cmd.Wait()
	var ee *exec.ExitError
	switch {
	case part.truncated || werr == nil:
	case ctx.Err() != nil:
		part.truncated, part.timedOut = true, errors.Is(ctx.Err(), context.DeadlineExceeded)
	case errors.As(werr, &ee) && ee.ExitCode() == 1 && stderr.Len() == 0:
	default:
		msg := strings.TrimPrefix(strings.TrimSpace(stderr.String()), "fatal: ")
		part.err = fmt.Errorf("git grep in %s: %s", cmp.Or(job.repo, "."), cmp.Or(msg, werr.Error()))
	}
	return part
}

// grepReadLine reads one line of r, without its newline, keeping at most limit bytes of it; the
// rest of a longer line is read and dropped. It returns io.EOF after the last line.
func grepReadLine(r *bufio.Reader, limit int) ([]byte, error) {
	var line []byte
	for {
		frag, err := r.ReadSlice('\n')
		if room := limit - len(line); room > 0 {
			line = append(line, frag[:min(len(frag), room)]...)
		}
		switch {
		case errors.Is(err, bufio.ErrBufferFull):
			continue
		case err != nil && len(line) == 0:
			return nil, err
		}
		return bytes.TrimSuffix(line, []byte("\n")), nil
	}
}

// mergeGrepParts puts the parts' matches together, each part keeping its fairQuotas share of limit,
// sorted by path and line.
func mergeGrepParts(parts []grepPart, limit int) grepResult {
	res := grepResult{Matches: []grepMatch{}}
	counts := make([]int, len(parts))
	for i, p := range parts {
		counts[i] = len(p.matches)
	}
	quotas := fairQuotas(counts, limit)
	files := map[string]bool{}
	for i, p := range parts {
		if p.err != nil {
			res.Errors = append(res.Errors, p.err.Error())
		}
		res.Truncated = res.Truncated || p.truncated || quotas[i] < counts[i]
		res.TimedOut = res.TimedOut || p.timedOut
		for _, m := range p.matches[:quotas[i]] {
			res.Matches = append(res.Matches, m)
			files[m.Path] = true
		}
	}
	sort.SliceStable(res.Matches, func(i, j int) bool {
		a, b := res.Matches[i], res.Matches[j]
		return a.Rel < b.Rel || a.Rel == b.Rel && a.Line < b.Line
	})
	res.Files = len(files)
	return res
}

// fairQuotas shares limit among parts that found counts: smaller parts keep all they found, and
// what they leave goes in equal shares to the larger ones, so a repo with many matches cannot
// crowd out the others.
func fairQuotas(counts []int, limit int) []int {
	order := make([]int, len(counts))
	for i := range order {
		order[i] = i
	}
	sort.SliceStable(order, func(a, b int) bool { return counts[order[a]] < counts[order[b]] })
	quotas := make([]int, len(counts))
	left := limit
	for k, i := range order {
		quotas[i] = min(counts[i], left/(len(order)-k))
		left -= quotas[i]
	}
	return quotas
}

// parseGrepLine reads one line of grepArgs' output; Rel is relative to where git ran.
func parseGrepLine(b []byte) (grepMatch, bool) {
	f := bytes.SplitN(b, []byte{0}, 4)
	if len(f) != 4 {
		return grepMatch{}, false
	}
	line, err1 := strconv.Atoi(string(f[1]))
	col, err2 := strconv.Atoi(string(f[2]))
	if err1 != nil || err2 != nil || line < 1 || col < 1 {
		return grepMatch{}, false
	}
	plain, ranges := stripGrepMarks(f[3])
	m := grepMatch{Rel: string(f[0]), Line: line - 1, Ranges: [][2]int{}}
	m.Text, m.Cut, m.Col, m.Ranges = matchWindow(plain, ranges, col-1)
	return m, true
}

// stripGrepMarks takes git's paint off a line: the plain line and the byte ranges [start, end)
// that were painted. A CRLF file's CR goes too. Only the ranges matchWindow can show are kept: the
// first findMaxRanges, starting less than findMaxText bytes after the first.
func stripGrepMarks(b []byte) ([]byte, [][2]int) {
	plain := make([]byte, 0, len(b))
	var ranges [][2]int
	start := -1
	keep := func(s int) bool {
		return len(ranges) <= findMaxRanges && (len(ranges) == 0 || s < ranges[0][0]+findMaxText)
	}
	for i := 0; i < len(b); {
		switch {
		case start < 0 && bytes.HasPrefix(b[i:], []byte(grepMarkStart)):
			start = len(plain)
			i += len(grepMarkStart)
		case start >= 0 && bytes.HasPrefix(b[i:], []byte(grepMarkEnd)):
			if keep(start) {
				ranges = append(ranges, [2]int{start, len(plain)})
			}
			start = -1
			i += len(grepMarkEnd)
		default:
			plain = append(plain, b[i])
			i++
		}
	}
	if start >= 0 && keep(start) {
		ranges = append(ranges, [2]int{start, len(plain)})
	}
	if n := len(plain); n > 0 && plain[n-1] == '\r' {
		plain = plain[:n-1]
	}
	kept := ranges[:0]
	for _, r := range ranges {
		if r[1] = min(r[1], len(plain)); r[1] > r[0] {
			kept = append(kept, r)
		}
	}
	return plain, kept
}

// matchWindow cuts a long line to findMaxText bytes around its first match, on character
// boundaries, and turns byte offsets into the UTF-16 ones Monaco counts in; each byte that is not
// UTF-8 becomes one U+FFFD. It returns the text, the UTF-16 units cut from the line's start, the
// first match's UTF-16 column in the whole line (from first, git's byte column, when no range is
// known) and at most findMaxRanges ranges within the text. It holds no more than the window in
// memory, however long the line.
func matchWindow(plain []byte, ranges [][2]int, first int) (text string, cut, col int, out [][2]int) {
	if len(ranges) > 0 {
		first = ranges[0][0]
	}
	first = min(max(first, 0), len(plain))
	from := 0
	if len(plain) > findMaxText {
		from = max(0, first-findTextBefore)
	}
	// The characters up to the first match: from and first move back to the start of the character
	// they fall in, and cut and col count the UTF-16 units before them.
	snapFrom := 0
	for i, n := 0, 0; i <= first; {
		if i <= from {
			snapFrom, cut = i, n
		}
		col = n
		if i == len(plain) {
			break
		}
		r, size := utf8.DecodeRune(plain[i:])
		if i+size > first {
			break
		}
		i += size
		n += utf16.RuneLen(r)
	}
	from = snapFrom
	to := len(plain)
	if len(plain) > findMaxText {
		to = min(len(plain), from+findMaxText)
	}
	// The window's characters: u maps a byte offset from from to its UTF-16 offset from cut, -1
	// inside a character; the window ends before a character that would cross to.
	u := make([]int, to-from+1)
	k, n := 0, 0
	for k < to-from {
		r, size := utf8.DecodeRune(plain[from+k:])
		if k+size > to-from {
			break
		}
		u[k] = n
		for j := 1; j < size; j++ {
			u[k+j] = -1
		}
		n += utf16.RuneLen(r)
		k += size
	}
	u[k], u, to = n, u[:k+1], from+k
	down := func(x int) int {
		for x > 0 && u[x] < 0 {
			x--
		}
		return x
	}
	up := func(x int) int {
		for x < len(u)-1 && u[x] < 0 {
			x++
		}
		return x
	}
	out = [][2]int{}
	for _, r := range ranges {
		s, e := max(r[0], from), min(r[1], to)
		if s >= e {
			continue
		}
		out = append(out, [2]int{u[down(s-from)], u[up(e-from)]})
		if len(out) == findMaxRanges {
			break
		}
	}
	return grepLossyText(plain[from:to]), cut, col, out
}

// grepLossyText is b as a string with each byte that is not UTF-8 replaced by U+FFFD, as
// matchWindow counts them.
func grepLossyText(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	var sb strings.Builder
	for len(b) > 0 {
		r, size := utf8.DecodeRune(b)
		sb.WriteRune(r)
		b = b[size:]
	}
	return sb.String()
}
