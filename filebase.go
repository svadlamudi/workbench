package main

// filebase.go: GET /api/file/base, a file's version in the commit its changes are against: the left
// side of the review diff. The commit is the one /api/changes diffs the file's repo against, where
// HEAD forked from the chosen base (gitBase), so the review and the Changes view agree. It also
// holds the checks every tools endpoint makes on a request's file.

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"
)

// fileBaseMax is the largest base version sent; a larger one is reported as GET /api/file reports
// a large file. A variable so tests can lower it.
var fileBaseMax int64 = maxFileSize

func init() {
	routeRegistrars = append(routeRegistrars, func(s *server, mux *http.ServeMux) {
		mux.HandleFunc("GET /api/file/base", s.handleFileBase)
	})
}

// ---- the file a tools request is about ----

// toolFile is a request's file, checked against the request's project.
type toolFile struct {
	p      *project
	path   string // absolute and clean, as requested
	real   string // with symlinks resolved; for a missing file, those of its deepest existing directory
	root   string // the project's root, symlinks resolved
	exists bool   // something exists at path
}

// toolFileOf reads a request's project and path and checks that the path lies inside that
// project's root once symlinks are resolved: GOROOT and the module cache, which GET /api/file also
// serves, are no project's. The file itself may be missing, as a file deleted since the base is.
// The parameters come from the URL, so a body is never read. It writes the error answer and
// returns false when the request names no such file.
func (s *server) toolFileOf(w http.ResponseWriter, r *http.Request) (toolFile, bool) {
	q := r.URL.Query()
	p, err := s.toolProject(q.Get("project"))
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return toolFile{}, false
	}
	f, err := resolveToolFile(p, q.Get("path"))
	switch {
	case errors.Is(err, errOutsideProject):
		httpErr(w, http.StatusForbidden, err)
		return toolFile{}, false
	case err != nil:
		httpErr(w, http.StatusBadRequest, err)
		return toolFile{}, false
	}
	return f, true
}

// toolProject is server.project for an id from the URL.
func (s *server) toolProject(id string) (*project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.projects[id]
	if p == nil {
		return nil, errors.New("unknown project")
	}
	p.startIndexing()
	return p, nil
}

var errOutsideProject = errors.New("path outside of the project")

// resolveToolFile checks that path, absolute, lies inside p's root once symlinks are resolved.
func resolveToolFile(p *project, path string) (toolFile, error) {
	if !filepath.IsAbs(path) {
		return toolFile{}, errors.New("path must be absolute")
	}
	clean := filepath.Clean(path)
	root, err := filepath.EvalSymlinks(p.cfg.Path)
	if err != nil {
		return toolFile{}, fmt.Errorf("project root: %w", err)
	}
	real, exists, err := evalSymlinksMissing(clean)
	if err != nil {
		return toolFile{}, err
	}
	if !pathInside(root, real) {
		return toolFile{}, errOutsideProject
	}
	return toolFile{p: p, path: clean, real: real, root: root, exists: exists}, nil
}

// evalSymlinksMissing resolves the symlinks in path. For a missing path it resolves its deepest
// existing ancestor and appends the rest as is.
func evalSymlinksMissing(path string) (real string, exists bool, err error) {
	if real, err = filepath.EvalSymlinks(path); err == nil {
		return real, true, nil
	}
	rest := ""
	for dir := path; errors.Is(err, fs.ErrNotExist); {
		rest = filepath.Join(filepath.Base(dir), rest)
		if parent := filepath.Dir(dir); parent != dir {
			dir = parent
		} else {
			break
		}
		if real, err = filepath.EvalSymlinks(dir); err == nil {
			return filepath.Join(real, rest), false, nil
		}
	}
	return "", false, fmt.Errorf("bad path: %w", err)
}

// pathInside reports whether path is dir or lies inside it; both are clean absolute paths.
func pathInside(dir, path string) bool {
	return path == dir || strings.HasPrefix(path, strings.TrimSuffix(dir, string(filepath.Separator))+string(filepath.Separator))
}

// innermostRepo finds the innermost git repo holding real, at or below the project root: the
// nearest directory with a .git entry (a directory, or a file in a worktree or submodule), as the
// index finds repos. Repos above the project root are none of its business.
func innermostRepo(root, real string) (string, bool) {
	for d := filepath.Dir(real); pathInside(root, d); d = filepath.Dir(d) {
		if _, err := os.Lstat(filepath.Join(d, ".git")); err == nil {
			return d, true
		}
		if d == root {
			break
		}
	}
	return "", false
}

// relSlash is path relative to dir, with slashes; "" for dir itself.
func relSlash(dir, path string) string {
	rel, err := filepath.Rel(dir, path)
	if err != nil || rel == "." {
		return ""
	}
	return filepath.ToSlash(rel)
}

// displayRel is a project file's path relative to the project, as the Changes view shows it.
func (f toolFile) displayRel() string {
	if pathInside(filepath.Clean(f.p.cfg.Path), f.path) {
		return filepath.FromSlash(relSlash(filepath.Clean(f.p.cfg.Path), f.path))
	}
	return filepath.FromSlash(relSlash(f.root, f.real))
}

// ---- the base version ----

// fileBaseResp is what GET /api/file/base answers.
type fileBaseResp struct {
	Path    string  `json:"path"`             // absolute, as requested
	Rel     string  `json:"rel"`              // relative to the project
	Repo    *string `json:"repo,omitempty"`   // the repo's directory relative to the project ("" for the root); absent outside a repo
	Exists  bool    `json:"exists"`           // the base commit has the file
	Content string  `json:"content"`          // the file in the base commit; for a binary or too large one, a message like GET /api/file's
	Commit  string  `json:"commit"`           // the base commit, "" when there is none (see reason)
	Short   string  `json:"short"`            // its first 8 digits, for the diff's header
	Label   string  `json:"label"`            // what the base is: the base branch (e.g. origin/main), the base asked for, or HEAD
	Binary  bool    `json:"binary,omitempty"` // content is a message: the base version is binary or too large
	Large   bool    `json:"large,omitempty"`  // ... too large: more than 8 MiB
	Size    int64   `json:"size"`             // the base version's size in bytes
	Working bool    `json:"working"`          // the working file exists
	Reason  string  `json:"reason,omitempty"` // why there is no base commit
}

const (
	noRepoReason    = "not in a git repository"
	noCommitsReason = "the repository has no commits yet"
)

// handleFileBase is GET /api/file/base?project&path[&base]: the file's version in the commit its
// changes are against, base naming the branch as GET /api/changes takes it ("" for the default,
// HEAD for uncommitted changes only). A file the base lacks (added, untracked) has exists false;
// a deleted file has working false and its content from the base; a file outside any repo, or in a
// repo without commits, has no commit and a reason. All of those answer 200.
func (s *server) handleFileBase(w http.ResponseWriter, r *http.Request) {
	f, ok := s.toolFileOf(w, r)
	if !ok {
		return
	}
	fi, err := os.Stat(f.path)
	if err == nil && fi.IsDir() {
		httpErr(w, http.StatusBadRequest, errors.New("is a directory"))
		return
	}
	res, err := fileBaseOf(r.Context(), f, err == nil, r.URL.Query().Get("base"))
	if err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, res)
}

func fileBaseOf(ctx context.Context, f toolFile, working bool, base string) (*fileBaseResp, error) {
	res := &fileBaseResp{Path: f.path, Rel: f.displayRel(), Working: working}
	repo, ok := innermostRepo(f.root, f.real)
	if !ok {
		res.Reason = noRepoReason
		return res, nil
	}
	repoRel := filepath.FromSlash(relSlash(f.root, repo))
	res.Repo = &repoRel
	named := ""
	if base == "" {
		base, named = f.p.srv.workspaceBase(f.p.cfg.Path)
		if nb, ok := f.p.srv.workspaceRepoBases(f.p.cfg.Path)[repoRel]; ok {
			base, named = nb.Base, nb.Label
		}
	}
	commit, label := gitBase(repo, base)
	if named != "" && label == base {
		label = named
	}
	if commit == "" {
		res.Reason = noCommitsReason
		return res, nil
	}
	ctx, cancel := context.WithTimeout(ctx, gitToolTimeout)
	defer cancel()
	if !isGitObjectID(commit) { // gitBase's fallback names HEAD
		out, err := gitTool(ctx, repo, nil, "rev-parse", "--verify", "--quiet", commit+"^{commit}")
		if err != nil {
			res.Reason = noCommitsReason
			return res, nil
		}
		commit = strings.TrimSpace(string(out))
	}
	res.Commit, res.Short, res.Label = commit, commit[:8], label
	entry, err := treeEntry(ctx, repo, commit, relSlash(repo, f.real))
	if err != nil {
		return nil, err
	}
	switch entry.kind {
	case "blob":
		res.Exists, res.Size = true, entry.size
	case "commit": // a submodule
		res.Exists, res.Binary, res.Content = true, true, "Subproject commit "+entry.id
		return res, nil
	default: // missing, or a directory
		return res, nil
	}
	if entry.size > fileBaseMax {
		res.Binary, res.Large = true, true
		res.Content = fmt.Sprintf("File too large to display (%d bytes)", entry.size)
		return res, nil
	}
	data, err := gitTool(ctx, repo, nil, "cat-file", "blob", entry.id)
	if err != nil {
		return nil, fmt.Errorf("reading %s at %s: %w", res.Rel, res.Short, err)
	}
	if isBinaryBlob(data) {
		res.Binary = true
		res.Content = fmt.Sprintf("Binary file (%d bytes)", len(data))
	} else {
		res.Content = string(data)
	}
	return res, nil
}

// isBinaryBlob is GET /api/file's test for a file it does not show as text: invalid UTF-8, or a
// NUL in the first 8000 bytes.
func isBinaryBlob(data []byte) bool {
	return !utf8.Valid(data) || strings.ContainsRune(string(data[:min(len(data), 8000)]), 0)
}

// gitTreeEntry is a path's entry in a commit's tree: kind is blob, tree or commit (a submodule),
// "" when the commit lacks the path.
type gitTreeEntry struct {
	kind string
	id   string
	size int64
}

// treeEntry looks a path up in a commit with git ls-tree, the path taken literally.
func treeEntry(ctx context.Context, repo, commit, rel string) (gitTreeEntry, error) {
	out, err := gitTool(ctx, repo, nil, "--literal-pathspecs", "ls-tree", "-l", "-z", commit, "--", rel)
	if err != nil {
		return gitTreeEntry{}, err
	}
	for rec := range strings.SplitSeq(string(out), "\x00") {
		meta, name, ok := strings.Cut(rec, "\t")
		f := strings.Fields(meta)
		if !ok || name != rel || len(f) != 4 {
			continue
		}
		size, _ := strconv.ParseInt(f[3], 10, 64)
		return gitTreeEntry{kind: f[1], id: f[2], size: size}, nil
	}
	return gitTreeEntry{}, nil
}
