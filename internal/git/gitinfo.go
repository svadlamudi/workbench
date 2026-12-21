package git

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
	GitToolTimeout  = 10 * time.Second
	maxRangeLines   = 5000 // lines in one blame or history range
	HistoryDefault  = 20   // commits in a history answer
	HistoryMax      = 50
	MaxHistoryBytes = 4 << 20 // git log -L output read; past it the history is cut, whole commits at a time
)

// NotCommitted is the commit git blame gives lines that are not committed yet.
var NotCommitted = strings.Repeat("0", 40)

// ---- running git ----

// GitError is a git command that failed: its exit status (-1 when it did not run or was killed)
// and what it printed on stderr.
type GitError struct {
	Code int    `json:"-"`
	Msg  string `json:"-"`
}

func (e *GitError) Error() string {
	if e.Msg != "" {
		return e.Msg
	}
	return fmt.Sprintf("git exited with status %d", e.Code)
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

// GitToolEnviron is the environment of the tools' git commands: the server's, without
// gitToolDropEnv, with no optional locks (a search or a blame never rewrites the index), no
// prompts, git's messages untranslated, and a UTF-8 character type: the server's own when it is
// UTF-8, else C.UTF-8. Without one, git matches bytes, so a case-insensitive search would not
// find "café" for "CAFÉ" and a regex's "." would match half an "é"; a service started without
// LANG has none.
func GitToolEnviron() []string {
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

func GitToolCmd(ctx context.Context, dir string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-c", GitNoHooks, "-C", dir}, args...)...)
	cmd.Env = GitToolEnviron()
	cmd.WaitDelay = time.Second
	return cmd
}

// GitTool runs git in dir and returns what it printed. A failure is a *GitError.
func GitTool(ctx context.Context, dir string, stdin io.Reader, args ...string) ([]byte, error) {
	return GitToolEnv(ctx, dir, nil, stdin, args...)
}

// GitToolEnv is GitTool with env added to the tools' environment.
func GitToolEnv(ctx context.Context, dir string, env []string, stdin io.Reader, args ...string) ([]byte, error) {
	cmd := GitToolCmd(ctx, dir, args...)
	cmd.Env = append(cmd.Env, env...)
	cmd.Stdin = stdin
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return out, AsGitError(err, stderr.String())
	}
	return out, nil
}

// GitToolCapped is GitTool for commands that can print a lot: it reads at most limit bytes and then
// stops git, reporting cut.
func GitToolCapped(ctx context.Context, dir string, limit int64, args ...string) (out []byte, cut bool, err error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := GitToolCmd(ctx, dir, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return nil, false, err
	}
	if err := cmd.Start(); err != nil {
		return nil, false, AsGitError(err, "")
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
		return out, false, AsGitError(werr, stderr.String())
	}
	return out, false, nil
}

func AsGitError(err error, stderr string) error {
	code := -1
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		code = ee.ExitCode()
	}
	msg := strings.TrimSpace(stderr)
	if msg == "" {
		msg = err.Error()
	}
	return &GitError{Code: code, Msg: strings.TrimPrefix(msg, "fatal: ")}
}

// ---- the file a git request is about ----

// GitLineRange reads start and end, 0-based inclusive lines, at most maxRangeLines apart.
func GitLineRange(q url.Values) (int, int, error) {
	a, err1 := strconv.Atoi(q.Get("start"))
	b, err2 := strconv.Atoi(q.Get("end"))
	if err1 != nil || err2 != nil || a < 0 || b < a || b-a >= maxRangeLines {
		return 0, 0, fmt.Errorf("bad line range: start and end are 0-based lines, end not before start, at most %d lines", maxRangeLines)
	}
	return a, b, nil
}

// GitStatusCode is the answer to a git command that failed: 504 when it ran out of time, else 400,
// git's message telling what was wrong with the request.
func GitStatusCode(ctx context.Context, err error) int {
	if ctx.Err() != nil {
		return http.StatusGatewayTimeout
	}
	return http.StatusBadRequest
}

// IsGitObjectID reports whether s is a full object name: 40 hex digits (SHA-1) or 64 (SHA-256).
func IsGitObjectID(s string) bool {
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

type BlameLine struct {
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

type BlameResult struct {
	Lines   []BlameLine             `json:"lines"`
	Commits map[string]*blameCommit `json:"commits"`
}

// BlameBody reads the text POST /api/git/blame blames, refusing the form encodings: their
// parameters belong in the URL, and reading them would consume the body. It answers the status
// for an error.
func BlameBody(r *http.Request, limit int64) ([]byte, int, error) {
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

// ReadFileStatus is the answer to ReadBlameFile failing: 404 for a missing file, else 400.
func ReadFileStatus(err error) int {
	if errors.Is(err, fs.ErrNotExist) {
		return http.StatusNotFound
	}
	return http.StatusBadRequest
}

// ReadBlameFile reads the working file, at most MaxFileSize bytes.
func ReadBlameFile(path string) ([]byte, error) {
	fi, err := os.Stat(path)
	switch {
	case err != nil:
		return nil, err
	case !fi.Mode().IsRegular():
		return nil, fmt.Errorf("%s is not a file", path)
	case fi.Size() > MaxFileSize:
		return nil, fmt.Errorf("%s is larger than %d bytes", path, MaxFileSize)
	}
	return os.ReadFile(path)
}

// BlameLineCount counts the lines of a text as git blame does, a last line without a newline
// included.
func BlameLineCount(text []byte) int {
	n := bytes.Count(text, []byte("\n"))
	if len(text) > 0 && text[len(text)-1] != '\n' {
		n++
	}
	return n
}

// UntrackedByHead reports whether git failed because HEAD lacks the file, or there is no HEAD yet:
// everything in it is uncommitted.
func UntrackedByHead(err error) bool {
	var ge *GitError
	return errors.As(err, &ge) && (strings.Contains(ge.Msg, "no such path") || strings.Contains(ge.Msg, "no such ref: HEAD") ||
		strings.Contains(ge.Msg, "There is no path"))
}

// UncommittedBlame is the blame of lines no commit has: all of them uncommitted.
func UncommittedBlame(a, b int, rel string) BlameResult {
	res := BlameResult{Lines: []BlameLine{}, Commits: map[string]*blameCommit{
		NotCommitted: {Author: "Not Committed Yet", Summary: "Not committed yet", File: rel},
	}}
	for l := a; l <= b; l++ {
		res.Lines = append(res.Lines, BlameLine{Line: l, Commit: NotCommitted, Orig: l})
	}
	return res
}

// ParseBlamePorcelain reads git blame --porcelain: a "<sha> <orig> <final> [<n>]" header per line,
// the commit's fields the first time it appears, then the line itself after a tab.
func ParseBlamePorcelain(out string) BlameResult {
	res := BlameResult{Lines: []BlameLine{}, Commits: map[string]*blameCommit{}}
	var cur *blameCommit
	var line BlameLine
	for l := range strings.SplitSeq(out, "\n") {
		if strings.HasPrefix(l, "\t") {
			res.Lines = append(res.Lines, line)
			continue
		}
		f := strings.Fields(l)
		if len(f) >= 3 && IsGitObjectID(f[0]) {
			orig, _ := strconv.Atoi(f[1])
			final, _ := strconv.Atoi(f[2])
			line = BlameLine{Line: final - 1, Commit: f[0], Orig: orig - 1}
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

type LineLogEntry struct {
	Commit  string `json:"commit"`
	Author  string `json:"author"`
	Mail    string `json:"mail"`
	Time    int64  `json:"time"` // unix seconds
	Subject string `json:"subject"`
	Patch   string `json:"patch"` // the range's diff in this commit
}

type HistoryResult struct {
	Commits     []LineLogEntry `json:"commits"`
	Start       int            `json:"start"`                 // the lines of HEAD's version followed, 0-based inclusive
	End         int            `json:"end"`                   // (-1 when there is nothing to follow)
	Mapped      bool           `json:"mapped"`                // they differ from the lines asked for: the file has uncommitted changes
	Uncommitted bool           `json:"uncommitted,omitempty"` // the lines asked for are all uncommitted, or HEAD lacks the file: no history
	Truncated   bool           `json:"truncated"`             // the history goes on: more than limit commits, or too long to send
}

func ParseLineLog(out string) []LineLogEntry {
	list := []LineLogEntry{}
	for chunk := range strings.SplitSeq(out, "\x1e") {
		head, patch, _ := strings.Cut(chunk, "\n")
		f := strings.Split(head, "\x1f")
		if len(f) != 5 {
			continue
		}
		t, _ := strconv.ParseInt(f[3], 10, 64)
		list = append(list, LineLogEntry{Commit: f[0], Author: f[1], Mail: f[2], Time: t, Subject: f[4], Patch: strings.Trim(patch, "\n")})
	}
	return list
}

// hunkSpan is the header of a -U0 hunk: 1-based starts and line counts; a start whose count is 0
// is the line the run follows.
type hunkSpan struct{ oldStart, oldCount, newStart, newCount int }

func ParseHunkSpans(diff string) []hunkSpan {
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

// HeadRange maps lines a..b (1-based, inclusive) of the working file onto HEAD's version, through
// the hunks of a -U0 diff from HEAD to it. A start inside a changed run takes the run's first line
// in HEAD and an end its last; a run HEAD lacks (an addition) maps a start to the line after it and
// an end to the line before, so a range made only of added lines comes back empty (start > end).
func HeadRange(hunks []hunkSpan, a, b int) (int, int) {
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

// GitRemoteResp is what GET /api/git/remote answers.
type GitRemoteResp struct {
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

func GitRemoteInfo(ctx context.Context, repo, rel string) GitRemoteResp {
	out := func(args ...string) string {
		b, err := GitTool(ctx, repo, nil, args...)
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(b))
	}
	ri := GitRemoteResp{Repo: repo, Rel: rel, Remote: "origin", Head: out("rev-parse", "--verify", "--quiet", "HEAD^{commit}")}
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

// GitTreeEntry is a path's entry in a commit's tree: kind is blob, tree or commit (a submodule),
// "" when the commit lacks the path.
type GitTreeEntry struct {
	Kind string `json:"-"`
	ID   string `json:"-"`
	Size int64  `json:"-"`
}

const MaxFileSize = 8 << 20

// AskspaceBranchRe is a branch name that is safe as git's argument; askspaceBranch checks the
// rest of git's rules.
var AskspaceBranchRe = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$`)

const AskspaceMerged = "MERGED" // gh's state of a merged pull request
