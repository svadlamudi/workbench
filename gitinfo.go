package main

// gitinfo.go: git blame and history of a line range, and what a GitHub link to a file needs, for
// the editor's Git and Open In menus. It also holds the git runner the tools endpoints share
// (filebase.go, findinfiles.go).

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	gitToolTimeout  = 10 * time.Second
	maxRangeLines   = 5000 // lines in one blame or history range
	historyDefault  = 20   // commits in a history answer
	historyMax      = 50
	maxHistoryBytes = 4 << 20 // git log -L output read; past it the history is cut, whole commits at a time
)

// notCommitted is the commit git blame gives lines that are not committed yet.
var notCommitted = strings.Repeat("0", 40)

func init() {
	routeRegistrars = append(routeRegistrars, registerGitInfo)
}

func registerGitInfo(s *server, mux *http.ServeMux) {
	mux.HandleFunc("GET /api/git/blame", s.handleBlame)
	mux.HandleFunc("POST /api/git/blame", s.handleBlame)
	mux.HandleFunc("GET /api/git/history", s.handleHistory)
	mux.HandleFunc("GET /api/git/remote", s.handleRemote)
}

// ---- running git ----

// gitError is a git command that failed: its exit status (-1 when it did not run or was killed)
// and what it printed on stderr.
type gitError struct {
	code int
	msg  string
}

func (e *gitError) Error() string {
	if e.msg != "" {
		return e.msg
	}
	return fmt.Sprintf("git exited with status %d", e.code)
}

// gitToolDropEnv are variables the tools' git commands never inherit: they would point git at
// another repository, change how it reads the pathspecs the commands build, or translate the
// messages the endpoints read.
var gitToolDropEnv = map[string]bool{
	"GIT_DIR": true, "GIT_WORK_TREE": true, "GIT_INDEX_FILE": true, "GIT_COMMON_DIR": true,
	"GIT_OBJECT_DIRECTORY": true, "GIT_ALTERNATE_OBJECT_DIRECTORIES": true, "GIT_NAMESPACE": true,
	"GIT_LITERAL_PATHSPECS": true, "GIT_GLOB_PATHSPECS": true, "GIT_NOGLOB_PATHSPECS": true, "GIT_ICASE_PATHSPECS": true,
	"GIT_OPTIONAL_LOCKS": true, "GIT_TERMINAL_PROMPT": true, "LANGUAGE": true, "LC_ALL": true, "LC_CTYPE": true,
	"LC_MESSAGES": true,
}

// gitToolEnviron is the environment of the tools' git commands: the server's, without
// gitToolDropEnv, with no optional locks (a search or a blame never rewrites the index), no
// prompts, git's messages untranslated, and a UTF-8 character type: the server's own when it is
// UTF-8, else C.UTF-8. Without one, git matches bytes, so a case-insensitive search would not
// find "café" for "CAFÉ" and a regex's "." would match half an "é"; a service started without
// LANG has none.
func gitToolEnviron() []string {
	ctype := cmp.Or(os.Getenv("LC_ALL"), os.Getenv("LC_CTYPE"), os.Getenv("LANG"))
	if lc := strings.ToLower(ctype); !strings.Contains(lc, "utf-8") && !strings.Contains(lc, "utf8") {
		ctype = "C.UTF-8"
	}
	var env []string
	for _, kv := range os.Environ() {
		if k, _, _ := strings.Cut(kv, "="); !gitToolDropEnv[k] {
			env = append(env, kv)
		}
	}
	return append(env, "LC_CTYPE="+ctype, "LC_MESSAGES=C", "GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0")
}

func gitToolCmd(ctx context.Context, dir string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-c", gitNoHooks, "-C", dir}, args...)...)
	cmd.Env = gitToolEnviron()
	cmd.WaitDelay = time.Second
	return cmd
}

// gitTool runs git in dir and returns what it printed. A failure is a *gitError.
func gitTool(ctx context.Context, dir string, stdin io.Reader, args ...string) ([]byte, error) {
	cmd := gitToolCmd(ctx, dir, args...)
	cmd.Stdin = stdin
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return out, asGitError(err, stderr.String())
	}
	return out, nil
}

// gitToolCapped is gitTool for commands that can print a lot: it reads at most limit bytes and then
// stops git, reporting cut.
func gitToolCapped(ctx context.Context, dir string, limit int64, args ...string) (out []byte, cut bool, err error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := gitToolCmd(ctx, dir, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return nil, false, err
	}
	if err := cmd.Start(); err != nil {
		return nil, false, asGitError(err, "")
	}
	out, rerr := io.ReadAll(io.LimitReader(pipe, limit+1))
	if cut = int64(len(out)) > limit; cut {
		out = out[:limit]
		cancel()
	}
	werr := cmd.Wait()
	switch {
	case cut:
		return out, true, nil
	case rerr != nil:
		return out, false, rerr
	case werr != nil:
		return out, false, asGitError(werr, stderr.String())
	}
	return out, false, nil
}

func asGitError(err error, stderr string) error {
	code := -1
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		code = ee.ExitCode()
	}
	msg := strings.TrimSpace(stderr)
	if msg == "" {
		msg = err.Error()
	}
	return &gitError{code: code, msg: strings.TrimPrefix(msg, "fatal: ")}
}

// ---- the file a git request is about ----

// gitToolFile is a request's file and the repo holding it.
type gitToolFile struct {
	toolFile
	repo string // the repo's root directory, symlinks resolved
	rel  string // the file relative to it, with slashes, as git names it
}

// gitToolFileOf is toolFileOf for the git endpoints, which also need the repo holding the file. It
// writes the error answer and returns false when the request names no such file.
func (s *server) gitToolFileOf(w http.ResponseWriter, r *http.Request) (gitToolFile, bool) {
	f, ok := s.toolFileOf(w, r)
	if !ok {
		return gitToolFile{}, false
	}
	repo, ok := innermostRepo(f.root, f.real)
	if !ok {
		httpErr(w, http.StatusBadRequest, errors.New(noRepoReason))
		return gitToolFile{}, false
	}
	return gitToolFile{toolFile: f, repo: repo, rel: relSlash(repo, f.real)}, true
}

// gitLineRange reads start and end, 0-based inclusive lines, at most maxRangeLines apart.
func gitLineRange(q url.Values) (int, int, error) {
	a, err1 := strconv.Atoi(q.Get("start"))
	b, err2 := strconv.Atoi(q.Get("end"))
	if err1 != nil || err2 != nil || a < 0 || b < a || b-a >= maxRangeLines {
		return 0, 0, fmt.Errorf("bad line range: start and end are 0-based lines, end not before start, at most %d lines", maxRangeLines)
	}
	return a, b, nil
}

// gitStatusCode is the answer to a git command that failed: 504 when it ran out of time, else 400,
// git's message telling what was wrong with the request.
func gitStatusCode(ctx context.Context, err error) int {
	if ctx.Err() != nil {
		return http.StatusGatewayTimeout
	}
	return http.StatusBadRequest
}

// isGitObjectID reports whether s is a full object name: 40 hex digits (SHA-1) or 64 (SHA-256).
func isGitObjectID(s string) bool {
	if len(s) != 40 && len(s) != 64 {
		return false
	}
	for _, c := range s {
		if !('0' <= c && c <= '9' || 'a' <= c && c <= 'f') {
			return false
		}
	}
	return true
}

// ---- blame ----

type blameLine struct {
	Line   int    `json:"line"`   // 0-based in the file (or the posted contents)
	Commit string `json:"commit"` // all zeros: not committed yet
	Orig   int    `json:"orig"`   // 0-based line in that commit
}

type blameCommit struct {
	Author  string `json:"author"`
	Mail    string `json:"mail"`
	Time    int64  `json:"time"` // unix seconds
	Summary string `json:"summary"`
	File    string `json:"file"` // the file's name in that commit
}

type blameResult struct {
	Lines   []blameLine             `json:"lines"`
	Commits map[string]*blameCommit `json:"commits"`
}

// handleBlame is GET /api/git/blame?project&path&start&end (0-based, inclusive lines of the working
// file): who last changed each line, from git blame --porcelain -L. Lines that are not committed
// come back with an all-zero commit, and so does every line of a file git does not track yet. POST
// takes the editor's unsaved text as a text/plain body, blamed with --contents, so the lines are
// the ones the editor shows; its parameters stay in the URL.
func (s *server) handleBlame(w http.ResponseWriter, r *http.Request) {
	var contents []byte
	posted := r.Method == http.MethodPost
	if posted {
		body, code, err := blameBody(r, maxFileSize)
		if err != nil {
			httpErr(w, code, err)
			return
		}
		contents = body
	}
	f, ok := s.gitToolFileOf(w, r)
	if !ok {
		return
	}
	a, b, err := gitLineRange(r.URL.Query())
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	if !posted {
		if contents, err = readBlameFile(f.path); err != nil {
			httpErr(w, readFileStatus(err), err)
			return
		}
	}
	n := blameLineCount(contents)
	if a >= n {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("line %d is past the end of the file (%d lines)", a+1, n))
		return
	}
	b = min(b, n-1)
	args := []string{"blame", "--porcelain", "-L", fmt.Sprintf("%d,%d", a+1, b+1)}
	var stdin io.Reader
	if posted {
		args, stdin = append(args, "--contents", "-"), bytes.NewReader(contents)
	}
	ctx, cancel := context.WithTimeout(r.Context(), gitToolTimeout)
	defer cancel()
	out, err := gitTool(ctx, f.repo, stdin, append(args, "--", f.rel)...)
	switch {
	case err != nil && untrackedByHead(err):
		writeJSON(w, uncommittedBlame(a, b, f.rel))
	case err != nil:
		httpErr(w, gitStatusCode(ctx, err), err)
	default:
		writeJSON(w, parseBlamePorcelain(string(out)))
	}
}

// blameBody reads the text POST /api/git/blame blames, refusing the form encodings: their
// parameters belong in the URL, and reading them would consume the body. It answers the status
// for an error.
func blameBody(r *http.Request, limit int64) ([]byte, int, error) {
	switch mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt {
	case "application/x-www-form-urlencoded", "multipart/form-data":
		return nil, http.StatusUnsupportedMediaType, errors.New("send the text as a text/plain body; parameters go in the URL")
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil {
		return nil, http.StatusBadRequest, err
	}
	if int64(len(body)) > limit {
		return nil, http.StatusRequestEntityTooLarge, fmt.Errorf("body larger than %d bytes", limit)
	}
	return body, 0, nil
}

// readFileStatus is the answer to readBlameFile failing: 404 for a missing file, else 400.
func readFileStatus(err error) int {
	if errors.Is(err, fs.ErrNotExist) {
		return http.StatusNotFound
	}
	return http.StatusBadRequest
}

// readBlameFile reads the working file, at most maxFileSize bytes.
func readBlameFile(path string) ([]byte, error) {
	fi, err := os.Stat(path)
	switch {
	case err != nil:
		return nil, err
	case !fi.Mode().IsRegular():
		return nil, fmt.Errorf("%s is not a file", path)
	case fi.Size() > maxFileSize:
		return nil, fmt.Errorf("%s is larger than %d bytes", path, maxFileSize)
	}
	return os.ReadFile(path)
}

// blameLineCount counts the lines of a text as git blame does, a last line without a newline
// included.
func blameLineCount(text []byte) int {
	n := bytes.Count(text, []byte("\n"))
	if len(text) > 0 && text[len(text)-1] != '\n' {
		n++
	}
	return n
}

// untrackedByHead reports whether git failed because HEAD lacks the file, or there is no HEAD yet:
// everything in it is uncommitted.
func untrackedByHead(err error) bool {
	var ge *gitError
	return errors.As(err, &ge) && (strings.Contains(ge.msg, "no such path") || strings.Contains(ge.msg, "no such ref: HEAD") ||
		strings.Contains(ge.msg, "There is no path"))
}

// uncommittedBlame is the blame of lines no commit has: all of them uncommitted.
func uncommittedBlame(a, b int, rel string) blameResult {
	res := blameResult{Lines: []blameLine{}, Commits: map[string]*blameCommit{
		notCommitted: {Author: "Not Committed Yet", Summary: "Not committed yet", File: rel},
	}}
	for l := a; l <= b; l++ {
		res.Lines = append(res.Lines, blameLine{Line: l, Commit: notCommitted, Orig: l})
	}
	return res
}

// parseBlamePorcelain reads git blame --porcelain: a "<sha> <orig> <final> [<n>]" header per line,
// the commit's fields the first time it appears, then the line itself after a tab.
func parseBlamePorcelain(out string) blameResult {
	res := blameResult{Lines: []blameLine{}, Commits: map[string]*blameCommit{}}
	var cur *blameCommit
	var line blameLine
	for l := range strings.SplitSeq(out, "\n") {
		if strings.HasPrefix(l, "\t") {
			res.Lines = append(res.Lines, line)
			continue
		}
		f := strings.Fields(l)
		if len(f) >= 3 && isGitObjectID(f[0]) {
			orig, _ := strconv.Atoi(f[1])
			final, _ := strconv.Atoi(f[2])
			line = blameLine{Line: final - 1, Commit: f[0], Orig: orig - 1}
			if cur = res.Commits[f[0]]; cur == nil {
				cur = &blameCommit{}
				res.Commits[f[0]] = cur
			}
			continue
		}
		if cur == nil {
			continue
		}
		key, val, _ := strings.Cut(l, " ")
		switch key {
		case "author":
			cur.Author = val
		case "author-mail":
			cur.Mail = strings.Trim(val, "<>")
		case "author-time":
			cur.Time, _ = strconv.ParseInt(val, 10, 64)
		case "summary":
			cur.Summary = val
		case "filename":
			cur.File = val
		}
	}
	return res
}

// ---- history ----

type lineLogEntry struct {
	Commit  string `json:"commit"`
	Author  string `json:"author"`
	Mail    string `json:"mail"`
	Time    int64  `json:"time"` // unix seconds
	Subject string `json:"subject"`
	Patch   string `json:"patch"` // the range's diff in this commit
}

type historyResult struct {
	Commits     []lineLogEntry `json:"commits"`
	Start       int            `json:"start"`                 // the lines of HEAD's version followed, 0-based inclusive
	End         int            `json:"end"`                   // (-1 when there is nothing to follow)
	Mapped      bool           `json:"mapped"`                // they differ from the lines asked for: the file has uncommitted changes
	Uncommitted bool           `json:"uncommitted,omitempty"` // the lines asked for are all uncommitted, or HEAD lacks the file: no history
	Truncated   bool           `json:"truncated"`             // the history goes on: more than limit commits, or too long to send
}

// handleHistory is GET /api/git/history?project&path&start&end&limit: the commits that changed a
// range of the working file (0-based, inclusive lines), newest first, each with the range's diff
// in that commit, from git log -L (limit commits, 20 by default, at most 50). git log follows lines
// of HEAD's version, so when the working file differs from it the range is first mapped onto
// HEAD's lines through git diff; start and end in the answer are the lines of HEAD followed.
func (s *server) handleHistory(w http.ResponseWriter, r *http.Request) {
	f, ok := s.gitToolFileOf(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	a, b, err := gitLineRange(q)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 || limit > historyMax {
		limit = historyDefault
	}
	ctx, cancel := context.WithTimeout(r.Context(), gitToolTimeout)
	defer cancel()
	res := historyResult{Commits: []lineLogEntry{}, Start: -1, End: -1}
	head, err := gitTool(ctx, f.repo, nil, "rev-parse", "--verify", "--quiet", "HEAD^{commit}")
	if err != nil { // no commit yet
		res.Uncommitted = true
		writeJSON(w, res)
		return
	}
	commit := strings.TrimSpace(string(head))
	entry, err := treeEntry(ctx, f.repo, commit, f.rel)
	if err != nil {
		httpErr(w, gitStatusCode(ctx, err), err)
		return
	}
	if entry.kind != "blob" { // HEAD lacks the file
		res.Uncommitted = true
		writeJSON(w, res)
		return
	}
	text, code, err := historyText(ctx, f, entry)
	if err != nil {
		httpErr(w, code, err)
		return
	}
	n := blameLineCount(text)
	if a >= n {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("line %d is past the end of the file (%d lines)", a+1, n))
		return
	}
	b = min(b, n-1)
	ha, hb := a+1, b+1
	if f.exists { // a deleted file's lines are HEAD's already
		diff, err := gitTool(ctx, f.repo, nil, "--literal-pathspecs", "diff", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", commit, "--", f.rel)
		if err != nil {
			httpErr(w, gitStatusCode(ctx, err), err)
			return
		}
		ha, hb = headRange(parseHunkSpans(string(diff)), ha, hb)
	}
	if ha > hb {
		res.Uncommitted = true
		writeJSON(w, res)
		return
	}
	res.Start, res.End, res.Mapped = ha-1, hb-1, ha != a+1 || hb != b+1
	out, cut, err := gitToolCapped(ctx, f.repo, maxHistoryBytes, "log", "--no-color", "--no-ext-diff", "--no-textconv", "--no-show-signature",
		"-n", strconv.Itoa(limit+1), "--format=%x1e%H%x1f%an%x1f%ae%x1f%at%x1f%s", fmt.Sprintf("-L%d,%d:%s", ha, hb, f.rel), commit)
	if err != nil {
		httpErr(w, gitStatusCode(ctx, err), err)
		return
	}
	res.Commits = parseLineLog(string(out))
	if cut && len(res.Commits) > 0 {
		res.Commits = res.Commits[:len(res.Commits)-1] // the last one may be cut short
	}
	res.Truncated = cut || len(res.Commits) > limit
	res.Commits = res.Commits[:min(len(res.Commits), limit)]
	writeJSON(w, res)
}

// historyText is the text whose lines a history request names, to clamp them: the working file,
// or HEAD's version (entry) of a deleted one. It answers the status for an error.
func historyText(ctx context.Context, f gitToolFile, entry gitTreeEntry) ([]byte, int, error) {
	if f.exists {
		text, err := readBlameFile(f.path)
		return text, readFileStatus(err), err
	}
	if entry.size > maxFileSize {
		return nil, http.StatusBadRequest, fmt.Errorf("%s is larger than %d bytes", f.rel, maxFileSize)
	}
	text, err := gitTool(ctx, f.repo, nil, "cat-file", "blob", entry.id)
	return text, gitStatusCode(ctx, err), err
}

func parseLineLog(out string) []lineLogEntry {
	list := []lineLogEntry{}
	for chunk := range strings.SplitSeq(out, "\x1e") {
		head, patch, _ := strings.Cut(chunk, "\n")
		f := strings.Split(head, "\x1f")
		if len(f) != 5 {
			continue
		}
		t, _ := strconv.ParseInt(f[3], 10, 64)
		list = append(list, lineLogEntry{Commit: f[0], Author: f[1], Mail: f[2], Time: t, Subject: f[4], Patch: strings.Trim(patch, "\n")})
	}
	return list
}

// hunkSpan is the header of a -U0 hunk: 1-based starts and line counts; a start whose count is 0
// is the line the run follows.
type hunkSpan struct{ oldStart, oldCount, newStart, newCount int }

func parseHunkSpans(diff string) []hunkSpan {
	var hunks []hunkSpan
	for _, m := range hunkRe.FindAllStringSubmatch(diff, -1) {
		num := func(s string, def int) int {
			if s == "" {
				return def
			}
			n, _ := strconv.Atoi(s)
			return n
		}
		hunks = append(hunks, hunkSpan{num(m[1], 0), num(m[2], 1), num(m[3], 0), num(m[4], 1)})
	}
	return hunks
}

// headRange maps lines a..b (1-based, inclusive) of the working file onto HEAD's version, through
// the hunks of a -U0 diff from HEAD to it. A start inside a changed run takes the run's first line
// in HEAD and an end its last; a run HEAD lacks (an addition) maps a start to the line after it and
// an end to the line before, so a range made only of added lines comes back empty (start > end).
func headRange(hunks []hunkSpan, a, b int) (int, int) {
	return toHeadLine(hunks, a, false), toHeadLine(hunks, b, true)
}

func toHeadLine(hunks []hunkSpan, line int, end bool) int {
	delta := 0
	for _, h := range hunks {
		if h.newCount == 0 { // lines removed after new line h.newStart
			if h.newStart >= line {
				break
			}
			delta += h.oldCount
			continue
		}
		last := h.newStart + h.newCount - 1
		if line > last {
			delta += h.oldCount - h.newCount
			continue
		}
		if line < h.newStart {
			break
		}
		switch {
		case h.oldCount == 0 && end:
			return h.oldStart
		case h.oldCount == 0:
			return h.oldStart + 1
		case end:
			return h.oldStart + h.oldCount - 1
		}
		return h.oldStart
	}
	return line + delta
}

// ---- GitHub location ----

// gitRemoteResp is what GET /api/git/remote answers.
type gitRemoteResp struct {
	Repo     string `json:"repo"`     // the repo's root directory
	Rel      string `json:"rel"`      // the file relative to it, with slashes
	Remote   string `json:"remote"`   // the remote links point at: the branch's, else origin
	Web      string `json:"web"`      // https://github.com/<org>/<repo>, "" when that remote is not on GitHub
	Blob     string `json:"blob"`     // web/blob/<ref>/<rel>, "" without web; add #L<a>-L<b>, after ?plain=1 for Markdown
	Ref      string `json:"ref"`      // what blob points at
	RefKind  string `json:"refKind"`  // "commit" (HEAD, pushed), "branch" (the upstream), "default" (the default branch) or "local"
	Branch   string `json:"branch"`   // the checked-out branch, "" when detached
	Head     string `json:"head"`     // HEAD's commit, "" before the first
	Upstream string `json:"upstream"` // e.g. origin/me/PROJ-123, "" without one
	Pushed   bool   `json:"pushed"`   // a branch of the remote has HEAD, so a /blob/<head> link resolves
	Default  string `json:"default"`  // the remote's default branch, e.g. main
	Tracked  bool   `json:"tracked"`  // HEAD has the file
	Dirty    bool   `json:"dirty"`    // the file differs from HEAD (or git does not track it): line numbers may not match
}

// handleRemote is GET /api/git/remote?project&path: what a GitHub link to the file needs. blob points
// at HEAD's commit when a branch of the remote has it (the default branch included), else at the
// upstream branch, else at the remote's default branch; refKind says which, so the page can tell
// the user when the link may show other lines.
func (s *server) handleRemote(w http.ResponseWriter, r *http.Request) {
	f, ok := s.gitToolFileOf(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), gitToolTimeout)
	defer cancel()
	writeJSON(w, gitRemoteInfo(ctx, f.repo, f.rel))
}

func gitRemoteInfo(ctx context.Context, repo, rel string) gitRemoteResp {
	out := func(args ...string) string {
		b, err := gitTool(ctx, repo, nil, args...)
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(b))
	}
	ri := gitRemoteResp{Repo: repo, Rel: rel, Remote: "origin", Head: out("rev-parse", "--verify", "--quiet", "HEAD^{commit}")}
	ri.Branch = out("symbolic-ref", "--quiet", "--short", "HEAD")
	if ri.Branch != "" {
		if r := out("config", "--get", "branch."+ri.Branch+".remote"); r != "" && r != "." {
			ri.Remote = r
		}
		ri.Upstream = out("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}")
	}
	ri.Web = githubWebURL(cmp.Or(out("remote", "get-url", ri.Remote), out("config", "--get", "remote."+ri.Remote+".url")))
	ri.Default = strings.TrimPrefix(out("symbolic-ref", "--quiet", "--short", "refs/remotes/"+ri.Remote+"/HEAD"), ri.Remote+"/")
	if ri.Default == "" {
		for _, b := range []string{"main", "master"} {
			if out("rev-parse", "--verify", "--quiet", "refs/remotes/"+ri.Remote+"/"+b) != "" {
				ri.Default = b
				break
			}
		}
	}
	if ri.Head != "" {
		ri.Pushed = out("for-each-ref", "--count=1", "--contains", ri.Head, "--format=%(refname)", "refs/remotes/"+ri.Remote) != ""
		ri.Tracked = out("--literal-pathspecs", "ls-tree", "--name-only", ri.Head, "--", rel) != ""
	}
	ri.Dirty = !ri.Tracked || out("--literal-pathspecs", "status", "--porcelain", "--", rel) != ""
	switch upstream := strings.TrimPrefix(ri.Upstream, ri.Remote+"/"); {
	case ri.Pushed:
		ri.Ref, ri.RefKind = ri.Head, "commit"
	case ri.Upstream != "" && upstream != ri.Upstream:
		ri.Ref, ri.RefKind = upstream, "branch"
	case ri.Default != "":
		ri.Ref, ri.RefKind = ri.Default, "default"
	default:
		ri.Ref, ri.RefKind = cmp.Or(ri.Branch, ri.Head), "local"
	}
	if ri.Web != "" && ri.Ref != "" {
		ri.Blob = ri.Web + "/blob/" + escapeURLSegments(ri.Ref) + "/" + escapeURLSegments(rel)
	}
	return ri
}

// escapeURLSegments escapes each /-separated segment of a ref or path for a URL path.
func escapeURLSegments(s string) string {
	parts := strings.Split(s, "/")
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	return strings.Join(parts, "/")
}

var scpRemoteRe = regexp.MustCompile(`^[\w.-]+@([\w.-]+):(.+)$`)

// githubWebURL turns a remote's URL (https, ssh or scp-like) into https://github.com/<org>/<repo>,
// or "" for a remote elsewhere.
func githubWebURL(remote string) string {
	host, path := "", ""
	if m := scpRemoteRe.FindStringSubmatch(remote); m != nil {
		host, path = m[1], m[2]
	} else if u, err := url.Parse(remote); err == nil && u.Host != "" {
		host, path = u.Hostname(), u.Path
	}
	path = strings.TrimSuffix(strings.Trim(path, "/"), ".git")
	if !strings.EqualFold(host, "github.com") || strings.Count(path, "/") != 1 || strings.ContainsAny(path, " ?#%") {
		return ""
	}
	return "https://github.com/" + path
}
