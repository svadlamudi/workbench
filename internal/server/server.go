package server

import (
	"bytes"
	"cmp"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/svadlamudi/workbench/internal/board"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/lsp"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/textx"
	tourpkg "github.com/svadlamudi/workbench/internal/tour"
)

const (
	maxRawSize     = 32 << 20
	goplsIdleLimit = 45 * time.Minute
	// sharedCookie is the session cookie's name before it was named for the port (Z4-13): cookies are
	// kept per host, not per port, so a second instance's login overwrote the first's. legacyNameCookie
	// is its name before the rename to Workbench. Auth still takes a valid one of either and issues it
	// again under CookieName, so neither change sends anybody to the login page.
	sharedCookie     = "workbench"
	legacyNameCookie = "codebrowse"
)

// CookieName is the session cookie's name for an instance listening on listen: workbench-<port>, so
// instances on the ports of one host keep their own sessions; workbench for a listen with no port.
func CookieName(listen string) string {
	if _, port, err := net.SplitHostPort(listen); err == nil && port != "" {
		return sharedCookie + "-" + port
	}
	return sharedCookie
}

// cookieName is this instance's session cookie name.
func (s *Server) cookieName() string { return CookieName(s.Cfg.Listen) }

// loginFailDelay is how long a wrong password holds up the login attempts after it.
var loginFailDelay = time.Second

// ChangesIndexWait is how long GET /api/changes waits for its project's first index, which finds
// the repos the changes are in.
var ChangesIndexWait = 5 * time.Second

type Server struct {
	Cfg       *configpkg.Config   `json:"-"`
	Mu        sync.Mutex          `json:"-"`
	Projects  map[string]*Project `json:"-"`
	ReadRoots []string            `json:"-"`
	loginMu   sync.Mutex          // a login attempt's turn

	prefetches sync.WaitGroup // the reads POST /api/changes/prefetch started, which a stop waits for

	features      sync.Map // *PerServer → the feature's state for this server
	hooksMu       sync.Mutex
	stopHooks     []func(deadline time.Time) // StopFeatures
	settingsHooks []func(keys []string)      // settingsWritten
	Build         string                     // what the page runs (BuildID): every answer tells it (stampBuild)
}

// monacoVendor is the URL prefix of the vendored Monaco build. Its version is in the path, so
// browsers may keep its files for good.
const monacoVendor = "/vendor/monaco-0.57.0/"

func (s *Server) Routes(mux *http.ServeMux, static http.Handler) {
	mux.Handle("GET /", static)
	mux.Handle("GET "+monacoVendor, cacheForever(static))
	mux.HandleFunc("POST /login", s.HandleLogin)
	mux.HandleFunc("GET /api/session", s.handleSession)
	mux.HandleFunc("GET /api/projects", s.HandleProjects)
	mux.HandleFunc("POST /api/projects", s.handleAddProject)
	mux.HandleFunc("DELETE /api/projects", s.handleRemoveProject)
	mux.HandleFunc("POST /api/projects/settings", s.handleProjectSettings)
	mux.HandleFunc("POST /api/projects/reindex", s.handleReindex)
	mux.HandleFunc("GET /api/complete", s.handleComplete)
	mux.HandleFunc("GET /api/status", s.handleStatus)
	mux.HandleFunc("GET /api/tree", s.handleTree)
	mux.HandleFunc("GET /api/find", s.handleFind)
	mux.HandleFunc("GET /api/file", s.handleFile)
	mux.HandleFunc("GET /api/raw", s.handleRaw)
	mux.HandleFunc("GET /api/changes", s.handleChanges)
	mux.HandleFunc("POST /api/changes/prefetch", s.handleChangesPrefetch)
	mux.HandleFunc("GET /api/branches", s.handleBranches)
	mux.HandleFunc("GET /api/semantic", s.handleSemantic)
	mux.HandleFunc("GET /api/hints", s.handleHints)
	mux.HandleFunc("GET /api/symbols", s.handleSymbols)
	mux.HandleFunc("GET /api/wsymbols", s.handleWorkspaceSymbols)
	mux.HandleFunc("GET /api/definition", s.handleLocations("textDocument/definition"))
	mux.HandleFunc("GET /api/implementation", s.handleLocations("textDocument/implementation"))
	mux.HandleFunc("GET /api/typedefinition", s.handleLocations("textDocument/typeDefinition"))
	mux.HandleFunc("GET /api/references", s.handleReferences)
	mux.HandleFunc("GET /api/hover", s.handleHover)
	mux.HandleFunc("GET /api/tours", s.handleTours)
	mux.HandleFunc("DELETE /api/tours", s.handleDeleteTour)
	mux.HandleFunc("GET /api/highlights", s.handleHighlights)
	s.OnStop(func(deadline time.Time) {
		done := make(chan struct{})
		go func() { s.prefetches.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(time.Until(deadline)):
		}
	})
	for _, reg := range RouteRegistrars {
		reg(s, mux)
	}
	for _, start := range FeatureStarters {
		start(s)
	}
}

// ---- auth ----

func (s *Server) SessionToken() string {
	m := hmac.New(sha256.New, []byte(s.Cfg.Secret))
	m.Write([]byte("session:" + s.Cfg.Password))
	return hex.EncodeToString(m.Sum(nil))
}

// signedIn reports whether the request carries the session cookie, under its name or an old one.
func (s *Server) signedIn(r *http.Request) bool {
	return s.hasSessionCookie(r, s.cookieName()) || s.oldSessionCookie(r)
}

// oldSessionCookie reports whether the request carries the session under a name it had before.
func (s *Server) oldSessionCookie(r *http.Request) bool {
	return s.hasSessionCookie(r, sharedCookie) || s.hasSessionCookie(r, legacyNameCookie)
}

// hasSessionCookie reports whether the request's cookie of that name holds the session token.
func (s *Server) hasSessionCookie(r *http.Request, name string) bool {
	c, err := r.Cookie(name)
	return err == nil && subtle.ConstantTimeCompare([]byte(c.Value), []byte(s.SessionToken())) == 1
}

func (s *Server) Auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/login" || r.URL.Path == "/login.html" || r.URL.Path == "/favicon.svg" || r.URL.Path == "/api/session" {
			next.ServeHTTP(w, r)
			return
		}
		switch {
		case s.hasSessionCookie(r, s.cookieName()):
		case s.oldSessionCookie(r):
			s.setSessionCookie(w)
		case strings.HasPrefix(r.URL.Path, "/api/"):
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		default:
			http.Redirect(w, r, "/login.html", http.StatusFound)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// setSessionCookie gives the browser the session cookie. Strict, so no navigation from another site
// carries it, neither to Workbench nor to a listener on another port of this host, which gets it too.
// A link from another site lands on login.html, which offers to go on when the session is still good.
func (s *Server) setSessionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{Name: s.cookieName(), Value: s.SessionToken(), Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: 90 * 24 * 3600})
}

// HandleLogin checks the password. Attempts take turns and a wrong one keeps the turn for
// loginFailDelay, so passwords are tried one per delay however many requests arrive at once. A right
// one is not delayed unless wrong ones are ahead of it.
func (s *Server) HandleLogin(w http.ResponseWriter, r *http.Request) {
	password := r.FormValue("password") // read before taking a turn, so a slow body cannot hold it
	s.loginMu.Lock()
	ok := subtle.ConstantTimeCompare([]byte(password), []byte(s.Cfg.Password)) == 1
	if !ok {
		time.Sleep(loginFailDelay)
	}
	s.loginMu.Unlock()
	if !ok {
		http.Redirect(w, r, "/login.html?failed=1", http.StatusFound)
		return
	}
	s.setSessionCookie(w)
	// No fragment here, so the browser keeps the deep link login.html posted to (/login#p=…)
	http.Redirect(w, r, "/", http.StatusFound)
}

// handleSession tells login.html whether the session is still good. A link from another site arrives
// without the cookie although the browser has it; the page's own request sends it. It needs no login,
// and another origin cannot read the answer.
func (s *Server) handleSession(w http.ResponseWriter, r *http.Request) {
	httpx.WriteJSON(w, map[string]bool{"signedIn": s.signedIn(r)})
}

// ---- helpers ----

// cacheForever lets browsers cache the files next serves for a year without asking again. Directory
// listings are left alone, and the file server drops the header from its error answers.
func cacheForever(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) project(r *http.Request) (*Project, error) {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	p := s.Projects[r.FormValue("project")]
	if p == nil {
		return nil, errors.New("unknown project")
	}
	p.StartIndexing()
	return p, nil
}

// allowed resolves path and checks it lies inside a project, GOROOT or the module cache, or is a
// document of docs_dir or of a ticket space's docs folder (sharedDoc).
func (s *Server) allowed(path string) (string, error) {
	if !filepath.IsAbs(path) {
		return "", errors.New("path must be absolute")
	}
	clean := filepath.Clean(path)
	real, err := filepath.EvalSymlinks(clean)
	if err != nil {
		return "", err
	}
	roots := append([]string{}, s.ReadRoots...)
	s.Mu.Lock()
	for _, p := range s.Projects {
		roots = append(roots, p.Cfg.Path)
	}
	s.Mu.Unlock()
	for _, root := range roots {
		if root == "" {
			continue
		}
		rr, err := filepath.EvalSymlinks(root)
		if err != nil {
			continue
		}
		if real == rr || strings.HasPrefix(real, rr+string(filepath.Separator)) {
			return clean, nil
		}
	}
	if s.sharedDoc(real) {
		return clean, nil
	}
	return "", errors.New("path outside of projects")
}

// sharedDoc reports whether path, its symlinks resolved, is a Markdown file right in docs_dir, or right
// in the docs of a ticket's space (IsSpaceDocs): a ticket's plan, hand-off, QA report, review feedback
// or brief, which every workspace opens and edits as one of its own files (the Plan tab's Open in
// editor). A file not there yet resolves through its folder.
func (s *Server) sharedDoc(path string) bool {
	const ext = ".md"
	if !filepath.IsAbs(path) || !strings.EqualFold(filepath.Ext(path), ext) {
		return false
	}
	real, err := resolveExisting(path)
	if err != nil || !strings.EqualFold(filepath.Ext(real), ext) {
		return false
	}
	folder := filepath.Dir(real)
	dir, err := os.Stat(folder)
	if err != nil {
		return false
	}
	if docsDir, err := os.Stat(s.Cfg.EffectiveDocsDir()); err == nil && os.SameFile(dir, docsDir) {
		return true
	}
	return spacespkg.IsSpaceDocs(s.Cfg, folder, dir)
}

func posParams(r *http.Request) (path string, line, char int, err error) {
	path = r.FormValue("path")
	if line, err = strconv.Atoi(r.FormValue("line")); err != nil {
		return
	}
	char, err = strconv.Atoi(r.FormValue("char"))
	return
}

func textDocPos(path string, line, char int) map[string]any {
	return map[string]any{"textDocument": map[string]any{"uri": lsp.PathToURI(path)}, "position": map[string]any{"line": line, "character": char}}
}

func isGoFile(path string) bool {
	return strings.HasSuffix(path, ".go")
}

// lspFor returns the project's gopls and the validated path, or writes an error. A request about an
// unsaved buffer names the client and its version (v); 409 means Workbench holds another version,
// and the client sends its buffer again before retrying (prepareDoc).
func (s *Server) lspFor(w http.ResponseWriter, r *http.Request) (*lsp.LSPClient, string, bool) {
	p, err := s.project(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return nil, "", false
	}
	path, err := s.allowed(r.FormValue("path"))
	if err != nil {
		httpx.HTTPErr(w, http.StatusForbidden, err)
		return nil, "", false
	}
	if !s.prepareDoc(w, r, p, path) {
		return nil, "", false
	}
	l, err := p.gopls()
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return nil, "", false
	}
	return l, path, true
}

func reqCtx(r *http.Request, d time.Duration) (context.Context, context.CancelFunc) {
	return context.WithTimeout(r.Context(), d)
}

// ---- projects ----

// projectInfo is a row of GET /api/projects; Stack names a stack group's ticket and group (stacks.go).
type projectInfo struct {
	*configpkg.ProjectConfig
	State string     `json:"state"`
	Files int        `json:"files"`
	Stack *StackInfo `json:"stack,omitempty"`
}

func (s *Server) HandleProjects(w http.ResponseWriter, r *http.Request) {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	res := []projectInfo{}
	spaces := s.Cfg.EffectiveSpacesDir()
	for _, p := range s.Projects {
		st, _, n := p.Status()
		res = append(res, projectInfo{p.Cfg, st, n, stackInfoOf(spaces, p.Cfg.Path)})
	}
	sort.Slice(res, func(i, j int) bool { return strings.ToLower(res[i].Name) < strings.ToLower(res[j].Name) })
	httpx.WriteJSON(w, res)
}

func (s *Server) handleAddProject(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path string `json:"path"`
		Name string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	path := req.Path
	if strings.HasPrefix(path, "~/") {
		path = filepath.Join(os.Getenv("HOME"), path[2:])
	}
	path, err := filepath.Abs(path)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if fi, err := os.Stat(path); err != nil || !fi.IsDir() {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("%s is not a directory", path))
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = filepath.Base(path)
	}
	s.Mu.Lock()
	defer s.Mu.Unlock()
	s.Cfg.Hidden = slices.DeleteFunc(s.Cfg.Hidden, func(h string) bool { return h == path })
	for _, p := range s.Projects {
		if p.Cfg.Path == path {
			_ = s.Cfg.Save()
			httpx.WriteJSON(w, p.Cfg)
			return
		}
	}
	pc := &configpkg.ProjectConfig{ID: s.uniqueID(name), Name: name, Path: path}
	s.Cfg.Projects = append(s.Cfg.Projects, pc)
	if err := s.Cfg.Save(); err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	s.Projects[pc.ID] = NewProject(pc, s)
	slog.Info("added project", "id", pc.ID, "path", path)
	httpx.WriteJSON(w, pc)
}

func (s *Server) handleRemoveProject(w http.ResponseWriter, r *http.Request) {
	id := r.FormValue("project")
	s.Mu.Lock()
	defer s.Mu.Unlock()
	p := s.Projects[id]
	if p == nil {
		httpx.HTTPErr(w, http.StatusNotFound, errors.New("unknown project"))
		return
	}
	p.Stop()
	delete(s.Projects, id)
	if p.Cfg.Auto {
		s.Cfg.Hidden = append(s.Cfg.Hidden, p.Cfg.Path)
	}
	for i, pc := range s.Cfg.Projects {
		if pc.ID == id {
			s.Cfg.Projects = append(s.Cfg.Projects[:i], s.Cfg.Projects[i+1:]...)
			break
		}
	}
	if err := s.Cfg.Save(); err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	httpx.WriteJSON(w, map[string]bool{"ok": true})
}

func (s *Server) handleProjectSettings(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	s.Mu.Lock()
	defer s.Mu.Unlock()
	if v := r.FormValue("show_ignored"); v != "" {
		p.Cfg.ShowIgnored = v == "1"
	}
	if p.Cfg.Auto {
		// Persist the discovered project so its settings survive restarts.
		p.Cfg.Auto = false
		s.Cfg.Projects = append(s.Cfg.Projects, p.Cfg)
	}
	if err := s.Cfg.Save(); err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	httpx.WriteJSON(w, p.Cfg)
}

func (s *Server) handleReindex(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	p.reindex()
	httpx.WriteJSON(w, map[string]bool{"ok": true})
}

func (s *Server) handleComplete(w http.ResponseWriter, r *http.Request) {
	in := r.FormValue("path")
	if in == "" {
		in = "~/"
	}
	home := os.Getenv("HOME")
	expanded := in
	if strings.HasPrefix(in, "~/") {
		expanded = filepath.Join(home, in[2:])
		if strings.HasSuffix(in, "/") {
			expanded += "/"
		}
	}
	dir, prefix := filepath.Dir(expanded), filepath.Base(expanded)
	if strings.HasSuffix(expanded, "/") {
		dir, prefix = expanded, ""
	}
	ents, _ := os.ReadDir(dir)
	res := []string{}
	for _, e := range ents {
		if !e.IsDir() || !strings.HasPrefix(e.Name(), prefix) || (strings.HasPrefix(e.Name(), ".") && !strings.HasPrefix(prefix, ".")) {
			continue
		}
		full := filepath.Join(dir, e.Name())
		if strings.HasPrefix(in, "~/") {
			full = "~/" + strings.TrimPrefix(strings.TrimPrefix(full, home), "/")
		}
		res = append(res, full+"/")
		if len(res) >= 50 {
			break
		}
	}
	httpx.WriteJSON(w, res)
}

func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	st, ver, n := p.Status()
	gs := "stopped"
	if l := p.goplsIfRunning(); l != nil {
		gs = l.Status()
	}
	g := p.rootGit()
	httpx.WriteJSON(w, map[string]any{"index": st, "version": ver, "files": n, "gopls": gs, "branch": g.Branch, "dirty": g.Dirty})
}

func (s *Server) handleTree(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	dir := filepath.Clean(r.FormValue("dir"))
	if dir == "." || dir == "/" {
		dir = ""
	}
	if strings.HasPrefix(dir, "..") || filepath.IsAbs(dir) {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("bad dir"))
		return
	}
	ents, _ := p.children(dir, p.Cfg.ShowIgnored)
	if ents == nil {
		ents = []entry{}
	}
	httpx.WriteJSON(w, ents)
}

func (s *Server) handleFind(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	res := p.find(r.FormValue("q"), 80)
	if res == nil {
		res = []findResult{}
	}
	httpx.WriteJSON(w, res)
}

// ---- files ----

type fileResp struct {
	Path       string `json:"path"`
	Rel        string `json:"rel"`
	Content    string `json:"content"`
	Branch     string `json:"branch,omitempty"`
	Size       int64  `json:"size"`
	Binary     bool   `json:"binary,omitempty"`
	Mtime      int64  `json:"mtime"`
	Stamp      string `json:"stamp"`                // changes whenever the file does; compare with /api/stat
	Hash       string `json:"hash,omitempty"`       // sha256 of the content, the base of a save (text files only)
	EOL        string `json:"eol,omitempty"`        // "lf", "crlf" or "mixed"
	BOM        bool   `json:"bom,omitempty"`        // the content starts with a UTF-8 byte order mark
	Writable   bool   `json:"writable,omitempty"`   // PUT /api/file may replace it
	ReadOnly   string `json:"readonly,omitempty"`   // why a text file is not writable
	Generated  bool   `json:"generated,omitempty"`  // a Go file marked "Code generated ... DO NOT EDIT."
	ImportPath string `json:"importPath,omitempty"` // a Go file's package import path
}

func (s *Server) handleFile(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	path, err := s.allowed(r.FormValue("path"))
	if err != nil {
		httpx.HTTPErr(w, http.StatusForbidden, err)
		return
	}
	fi, err := os.Stat(path)
	if err != nil {
		httpx.HTTPErr(w, http.StatusNotFound, err)
		return
	}
	// The stamp comes from the stat before the read: content newer than its stamp only costs the
	// client a needless reload, while the reverse would hide a change.
	resp := fileResp{Path: path, Size: fi.Size(), Mtime: fi.ModTime().UnixMilli(), Stamp: fileStamp(fi), Rel: s.displayPath(p, path), Branch: GitBranch(filepath.Dir(path))}
	if fi.IsDir() {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("is a directory"))
		return
	}
	if fi.Size() > git.MaxFileSize {
		resp.Binary = true
		resp.Content = fmt.Sprintf("File too large to display (%d bytes)", fi.Size())
		httpx.WriteJSON(w, resp)
		return
	}
	data, err := os.ReadFile(path)
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	if !utf8.Valid(data) || strings.ContainsRune(string(data[:min(len(data), 8000)]), 0) {
		resp.Binary = true
		resp.Content = fmt.Sprintf("Binary file (%d bytes)", fi.Size())
	} else {
		resp.Content = string(data)
		s.editMeta(p, path, data, &resp)
	}
	httpx.WriteJSON(w, resp)
}

// handleChanges answers the project's changes. A request before the project's first index, which
// finds the repos, waits for it a little, as a search does; an answer made before it anyway says so.
func (s *Server) handleChanges(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	WaitFirstIndex(r.Context(), p, ChangesIndexWait)
	pc := *p.SharedChanges(r.FormValue("base")) // a copy: the read is shared with other callers
	state, version, _ := p.Status()
	pc.Indexing = version == 0 && !strings.HasPrefix(state, "error")
	httpx.WriteJSON(w, &pc)
}

// handleChangesPrefetch is POST /api/changes/prefetch?project=&base=, the rail's hover or press of a
// workspace: GET /api/changes's read of it started now (Project.PrefetchChanges), so that the switch
// that follows finds its repos kept. 202 at once, with no body.
func (s *Server) handleChangesPrefetch(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	s.prefetches.Add(1)
	p.PrefetchChanges(r.FormValue("base"), s.prefetches.Done)
	w.WriteHeader(http.StatusAccepted)
}

func (s *Server) handleBranches(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	httpx.WriteJSON(w, p.branches())
}

// handleRaw serves an image file as-is, for <img> tags in rendered Markdown.
func (s *Server) handleRaw(w http.ResponseWriter, r *http.Request) {
	if _, err := s.project(r); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	path, err := s.allowed(r.FormValue("path"))
	if err != nil {
		httpx.HTTPErr(w, http.StatusForbidden, err)
		return
	}
	ctype, ok := spacespkg.RawTypes[strings.ToLower(filepath.Ext(path))]
	if !ok {
		httpx.HTTPErr(w, http.StatusUnsupportedMediaType, errors.New("not an image"))
		return
	}
	f, err := os.Open(path)
	if err != nil {
		httpx.HTTPErr(w, http.StatusNotFound, err)
		return
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || fi.IsDir() || fi.Size() > maxRawSize {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("not a servable file"))
		return
	}
	// SVGs can carry scripts; sandbox them in case one is opened directly rather than via <img>. Added
	// to the frame-ancestors policy every answer carries, both apply.
	w.Header().Set("Content-Type", ctype)
	w.Header().Add("Content-Security-Policy", "sandbox")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeContent(w, r, "", fi.ModTime(), f)
}

// displayPath gives a project-relative path, or a GOROOT/module-cache relative one.
func (s *Server) displayPath(p *Project, path string) string {
	if rel, err := filepath.Rel(p.Cfg.Path, path); err == nil && !strings.HasPrefix(rel, "..") {
		return rel
	}
	if len(s.ReadRoots) > 0 && s.ReadRoots[0] != "" {
		if rel, err := filepath.Rel(filepath.Join(s.ReadRoots[0], "src"), path); err == nil && !strings.HasPrefix(rel, "..") {
			return "<GOROOT>/" + rel
		}
	}
	if len(s.ReadRoots) > 1 && s.ReadRoots[1] != "" {
		if rel, err := filepath.Rel(s.ReadRoots[1], path); err == nil && !strings.HasPrefix(rel, "..") {
			return "<GOMODCACHE>/" + rel
		}
	}
	return path
}

func GitBranch(dir string) string {
	for d := dir; ; d = filepath.Dir(d) {
		g := filepath.Join(d, ".git")
		fi, err := os.Stat(g)
		if err == nil {
			gitDir := g
			if !fi.IsDir() {
				data, err := os.ReadFile(g)
				if err != nil {
					return ""
				}
				gitDir = strings.TrimSpace(strings.TrimPrefix(string(data), "gitdir:"))
				if !filepath.IsAbs(gitDir) {
					gitDir = filepath.Join(d, gitDir)
				}
			}
			head, err := os.ReadFile(filepath.Join(gitDir, "HEAD"))
			if err != nil {
				return ""
			}
			h := strings.TrimSpace(string(head))
			if ref, ok := strings.CutPrefix(h, "ref: refs/heads/"); ok {
				return ref
			}
			if len(h) > 8 {
				return h[:8]
			}
			return h
		}
		if d == filepath.Dir(d) {
			return ""
		}
	}
}

// ---- gopls-backed endpoints ----

func (s *Server) handleSemantic(w http.ResponseWriter, r *http.Request) {
	if !isGoFile(r.FormValue("path")) {
		httpx.WriteJSON(w, map[string]any{})
		return
	}
	l, path, ok := s.lspFor(w, r)
	if !ok {
		return
	}
	ctx, cancel := reqCtx(r, 90*time.Second)
	defer cancel()
	var res struct {
		Data []int `json:"data"`
	}
	method, params, err := s.semanticRequest(r, path)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if err := l.Call(ctx, path, method, params, &res); err != nil {
		httpx.HTTPErr(w, http.StatusBadGateway, err)
		return
	}
	httpx.WriteJSON(w, map[string]any{"legend": l.Legend, "data": res.Data})
}

func (s *Server) handleHints(w http.ResponseWriter, r *http.Request) {
	if !isGoFile(r.FormValue("path")) {
		httpx.WriteJSON(w, []any{})
		return
	}
	l, path, ok := s.lspFor(w, r)
	if !ok {
		return
	}
	ctx, cancel := reqCtx(r, 90*time.Second)
	defer cancel()
	var raw []struct {
		Position     lsp.LSPPos      `json:"position"`
		Label        json.RawMessage `json:"label"`
		Kind         int             `json:"kind"`
		PaddingLeft  bool            `json:"paddingLeft"`
		PaddingRight bool            `json:"paddingRight"`
	}
	data, err := s.goplsText(r, path)
	if err != nil {
		httpx.HTTPErr(w, http.StatusNotFound, err)
		return
	}
	params := map[string]any{"textDocument": map[string]any{"uri": lsp.PathToURI(path)}, "range": map[string]any{"start": lsp.LSPPos{Line: 0, Character: 0}, "end": lsp.LSPPos{Line: strings.Count(string(data), "\n") + 1, Character: 0}}}
	if err := l.Call(ctx, path, "textDocument/inlayHint", params, &raw); err != nil {
		httpx.HTTPErr(w, http.StatusBadGateway, err)
		return
	}
	type hint struct {
		Line  int    `json:"line"`
		Char  int    `json:"char"`
		Label string `json:"label"`
	}
	res := []hint{}
	for _, h := range raw {
		var label string
		if json.Unmarshal(h.Label, &label) != nil {
			var parts []struct {
				Value string `json:"value"`
			}
			_ = json.Unmarshal(h.Label, &parts)
			for _, p := range parts {
				label += p.Value
			}
		}
		res = append(res, hint{h.Position.Line, h.Position.Character, strings.TrimSpace(label)})
	}
	httpx.WriteJSON(w, res)
}

type symbolOut struct {
	Name   string `json:"name"`
	Detail string `json:"detail"`
	Kind   int    `json:"kind"`
	Depth  int    `json:"depth"`
	Start  int    `json:"start"`
	End    int    `json:"end"`
	Line   int    `json:"line"`
	Char   int    `json:"char"`
}

type docSymbol struct {
	Name           string       `json:"name"`
	Detail         string       `json:"detail"`
	Kind           int          `json:"kind"`
	Range          lsp.LSPRange `json:"range"`
	SelectionRange lsp.LSPRange `json:"selectionRange"`
	Children       []docSymbol  `json:"children"`
}

func (s *Server) handleSymbols(w http.ResponseWriter, r *http.Request) {
	if !isGoFile(r.FormValue("path")) {
		httpx.WriteJSON(w, []any{})
		return
	}
	l, path, ok := s.lspFor(w, r)
	if !ok {
		return
	}
	ctx, cancel := reqCtx(r, 90*time.Second)
	defer cancel()
	var raw []docSymbol
	if err := l.Call(ctx, path, "textDocument/documentSymbol", map[string]any{"textDocument": map[string]any{"uri": lsp.PathToURI(path)}}, &raw); err != nil {
		httpx.HTTPErr(w, http.StatusBadGateway, err)
		return
	}
	res := []symbolOut{}
	var walk func(syms []docSymbol, depth int)
	walk = func(syms []docSymbol, depth int) {
		for _, d := range syms {
			res = append(res, symbolOut{d.Name, d.Detail, d.Kind, depth, d.Range.Start.Line, d.Range.End.Line, d.SelectionRange.Start.Line, d.SelectionRange.Start.Character})
			walk(d.Children, depth+1)
		}
	}
	walk(raw, 0)
	httpx.WriteJSON(w, res)
}

type locOut struct {
	Path    string `json:"path"`
	Rel     string `json:"rel"`
	Line    int    `json:"line"`
	Char    int    `json:"char"`
	EndChar int    `json:"endChar"`
	Text    string `json:"text,omitempty"`
}

type rawLocation struct {
	URI                  string        `json:"uri"`
	Range                *lsp.LSPRange `json:"range"`
	TargetURI            string        `json:"targetUri"`
	TargetSelectionRange *lsp.LSPRange `json:"targetSelectionRange"`
}

func (s *Server) parseLocations(p *Project, raw json.RawMessage) []locOut {
	var list []rawLocation
	if json.Unmarshal(raw, &list) != nil {
		var one rawLocation
		if json.Unmarshal(raw, &one) != nil {
			return nil
		}
		list = []rawLocation{one}
	}
	res := []locOut{}
	for _, l := range list {
		uri, rng := l.URI, l.Range
		if l.TargetURI != "" {
			uri, rng = l.TargetURI, l.TargetSelectionRange
		}
		if uri == "" || rng == nil {
			continue
		}
		path := lsp.URIToPath(uri)
		end := rng.End.Character
		if rng.End.Line != rng.Start.Line {
			end = rng.Start.Character
		}
		res = append(res, locOut{Path: path, Rel: s.displayPath(p, path), Line: rng.Start.Line, Char: rng.Start.Character, EndChar: end})
	}
	return res
}

func (s *Server) handleLocations(method string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, err := s.project(r)
		if err != nil {
			httpx.HTTPErr(w, http.StatusBadRequest, err)
			return
		}
		l, path, ok := s.lspFor(w, r)
		if !ok {
			return
		}
		_, line, char, err := posParams(r)
		if err != nil {
			httpx.HTTPErr(w, http.StatusBadRequest, err)
			return
		}
		ctx, cancel := reqCtx(r, 90*time.Second)
		defer cancel()
		var raw json.RawMessage
		if err := l.Call(ctx, path, method, textDocPos(path, line, char), &raw); err != nil {
			httpx.HTTPErr(w, http.StatusBadGateway, err)
			return
		}
		locs := s.parseLocations(p, raw)
		addLineText(locs)
		httpx.WriteJSON(w, locs)
	}
}

func (s *Server) handleReferences(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	l, path, ok := s.lspFor(w, r)
	if !ok {
		return
	}
	_, line, char, err := posParams(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := reqCtx(r, 3*time.Minute)
	defer cancel()
	params := textDocPos(path, line, char)
	params["context"] = map[string]any{"includeDeclaration": r.FormValue("decl") == "1"}
	var raw json.RawMessage
	if err := l.Call(ctx, path, "textDocument/references", params, &raw); err != nil {
		httpx.HTTPErr(w, http.StatusBadGateway, err)
		return
	}
	locs := s.parseLocations(p, raw)
	sort.Slice(locs, func(i, j int) bool {
		if locs[i].Path != locs[j].Path {
			return locs[i].Path < locs[j].Path
		}
		if locs[i].Line != locs[j].Line {
			return locs[i].Line < locs[j].Line
		}
		return locs[i].Char < locs[j].Char
	})
	addLineText(locs)
	httpx.WriteJSON(w, locs)
}

// addLineText fills in the source line of each location (for the usages pane).
func addLineText(locs []locOut) {
	cache := map[string][]string{}
	for i := range locs {
		lines, ok := cache[locs[i].Path]
		if !ok {
			data, err := os.ReadFile(locs[i].Path)
			if err == nil {
				lines = strings.Split(string(data), "\n")
			}
			cache[locs[i].Path] = lines
		}
		if locs[i].Line < len(lines) {
			t := strings.TrimRight(lines[locs[i].Line], "\r")
			if utf16Len(t) > 400 {
				t = string([]rune(t)[:400])
			}
			locs[i].Text = t
		}
	}
}

func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

func (s *Server) handleHover(w http.ResponseWriter, r *http.Request) {
	l, path, ok := s.lspFor(w, r)
	if !ok {
		return
	}
	_, line, char, err := posParams(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := reqCtx(r, 30*time.Second)
	defer cancel()
	var res struct {
		Contents json.RawMessage `json:"contents"`
	}
	if err := l.Call(ctx, path, "textDocument/hover", textDocPos(path, line, char), &res); err != nil {
		httpx.HTTPErr(w, http.StatusBadGateway, err)
		return
	}
	var mc struct {
		Value string `json:"value"`
	}
	_ = json.Unmarshal(res.Contents, &mc)
	httpx.WriteJSON(w, map[string]string{"markdown": mc.Value})
}

func (s *Server) handleWorkspaceSymbols(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	l, err := p.gopls()
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	ctx, cancel := reqCtx(r, 30*time.Second)
	defer cancel()
	var raw []struct {
		Name          string      `json:"name"`
		Kind          int         `json:"kind"`
		ContainerName string      `json:"containerName"`
		Location      rawLocation `json:"location"`
	}
	if err := l.Call(ctx, "", "workspace/symbol", map[string]any{"query": r.FormValue("q")}, &raw); err != nil {
		httpx.HTTPErr(w, http.StatusBadGateway, err)
		return
	}
	type symOut struct {
		Name      string `json:"name"`
		Kind      int    `json:"kind"`
		Container string `json:"container"`
		locOut
	}
	res := []symOut{}
	for _, sym := range raw {
		if sym.Location.Range == nil {
			continue
		}
		path := lsp.URIToPath(sym.Location.URI)
		res = append(res, symOut{sym.Name, sym.Kind, sym.ContainerName, locOut{Path: path, Rel: s.displayPath(p, path), Line: sym.Location.Range.Start.Line, Char: sym.Location.Range.Start.Character}})
		if len(res) >= 100 {
			break
		}
	}
	httpx.WriteJSON(w, res)
}

// ---- gopls lifecycle ----

// limitGopls stops the least recently used gopls instances beyond max_gopls.
func (s *Server) limitGopls(keep *Project) {
	s.Mu.Lock()
	var running []*Project
	for _, p := range s.Projects {
		if p != keep && p.goplsIfRunning() != nil {
			running = append(running, p)
		}
	}
	s.Mu.Unlock()
	sort.Slice(running, func(i, j int) bool { return running[i].goplsIfRunning().Idle() > running[j].goplsIfRunning().Idle() })
	for len(running) >= s.Cfg.EffectiveMaxGopls() {
		running[0].stopGopls()
		running = running[1:]
	}
}

func (s *Server) Reaper() {
	for range time.Tick(time.Minute) {
		s.Mu.Lock()
		var idle []*Project
		for _, p := range s.Projects {
			if l := p.goplsIfRunning(); l != nil && l.Idle() > goplsIdleLimit {
				idle = append(idle, p)
			}
		}
		s.Mu.Unlock()
		for _, p := range idle {
			p.stopGopls()
		}
	}
}

func (s *Server) handleHighlights(w http.ResponseWriter, r *http.Request) {
	if !isGoFile(r.FormValue("path")) {
		httpx.WriteJSON(w, []any{})
		return
	}
	l, path, ok := s.lspFor(w, r)
	if !ok {
		return
	}
	_, line, char, err := posParams(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := reqCtx(r, 15*time.Second)
	defer cancel()
	var raw []struct {
		Range lsp.LSPRange `json:"range"`
		Kind  int          `json:"kind"`
	}
	if err := l.Call(ctx, path, "textDocument/documentHighlight", textDocPos(path, line, char), &raw); err != nil {
		httpx.HTTPErr(w, http.StatusBadGateway, err)
		return
	}
	type hl struct {
		Line    int `json:"line"`
		Char    int `json:"char"`
		EndChar int `json:"endChar"`
		Kind    int `json:"kind"`
	}
	res := []hl{}
	for _, h := range raw {
		if h.Range.Start.Line == h.Range.End.Line {
			res = append(res, hl{h.Range.Start.Line, h.Range.Start.Character, h.Range.End.Character, h.Kind})
		}
	}
	httpx.WriteJSON(w, res)
}

// PrintedConfigJSON is -print-config's output: every setting of c as JSON, by key.
func PrintedConfigJSON(c *configpkg.Config) ([]byte, error) {
	s := &Server{Cfg: c, Projects: map[string]*Project{}}
	return json.MarshalIndent(s.PrintedConfig(), "", "  ")
}

func registerGitInfo(s *Server, mux *http.ServeMux) {
	mux.HandleFunc("GET /api/git/blame", s.handleBlame)
	mux.HandleFunc("POST /api/git/blame", s.handleBlame)
	mux.HandleFunc("GET /api/git/history", s.handleHistory)
	mux.HandleFunc("GET /api/git/remote", s.handleRemote)
}

func registerProfile(s *Server, mux *http.ServeMux) {
	mux.HandleFunc("GET /api/profile", func(w http.ResponseWriter, r *http.Request) { httpx.WriteJSON(w, s.Profile()) })
}

// stackInfoOf is what GET /api/projects says of the project at path: its group's, for a group's own
// folder; nil for any other project.
func stackInfoOf(spaces, path string) *StackInfo {
	if st, ok := ledger.StackOf(spaces, path); ok && st.Path == filepath.Clean(path) {
		return &StackInfo{Key: st.Key, Parent: st.Parent, Group: st.Group}
	}
	return nil
}

// Features are the features on for the server: each one's settings set, and the programs it runs
// found.
func (s *Server) Features() configpkg.ProfileFeatures {
	c := s.Cfg
	w, f := c.EffectiveJiraWorkflow(), c.EffectiveJiraFields()
	return configpkg.ProfileFeatures{
		Jira: w.Jira, GitHub: c.GithubOn(), TicketTool: c.EffectiveTicketCLI() != "", DevEnv: c.EffectiveDevEnv() != nil,
		JiraMerge: w.Jira && w.Merged != "", JiraReview: w.Jira && w.Review != "", StagedLane: w.Staged != "",
		JiraTeam: w.Jira && c.EffectiveJiraTeam() != "" && f.Team != "", EpicLink: w.Jira && f.EpicLink != "", JiraREST: c.EffectiveJiraREST() != nil,
		Clones: c.EffectiveClonesDir() != "", AutoWalkthrough: c.EffectiveAutoWalkthrough() && c.EffectiveTicketCLI() != "" && s.TerminalsAllowed() && c.Path != "",
		Slack: c.EffectiveSlack() != nil && c.GithubOn() && s.TerminalsAllowed(),
	}
}

// gitToolFileOf is toolFileOf for the git endpoints, which also need the repo holding the file. It
// writes the error answer and returns false when the request names no such file.
func (s *Server) gitToolFileOf(w http.ResponseWriter, r *http.Request) (gitToolFile, bool) {
	f, ok := s.toolFileOf(w, r)
	if !ok {
		return gitToolFile{}, false
	}
	repo, ok := innermostRepo(f.root, f.real)
	if !ok {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New(noRepoReason))
		return gitToolFile{}, false
	}
	return gitToolFile{toolFile: f, repo: repo, rel: relSlash(repo, f.real)}, true
}

// handleBlame is GET /api/git/blame?project&path&start&end (0-based, inclusive lines of the working
// file): who last changed each line, from git blame --porcelain -L. Lines that are not committed
// come back with an all-zero commit, and so does every line of a file git does not track yet. POST
// takes the editor's unsaved text as a text/plain body, blamed with --contents, so the lines are
// the ones the editor shows; its parameters stay in the URL.
func (s *Server) handleBlame(w http.ResponseWriter, r *http.Request) {
	var contents []byte
	posted := r.Method == http.MethodPost
	if posted {
		body, code, err := git.BlameBody(r, git.MaxFileSize)
		if err != nil {
			httpx.HTTPErr(w, code, err)
			return
		}
		contents = body
	}
	f, ok := s.gitToolFileOf(w, r)
	if !ok {
		return
	}
	a, b, err := git.GitLineRange(r.URL.Query())
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if !posted {
		if contents, err = git.ReadBlameFile(f.path); err != nil {
			httpx.HTTPErr(w, git.ReadFileStatus(err), err)
			return
		}
	}
	n := git.BlameLineCount(contents)
	if a >= n {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("line %d is past the end of the file (%d lines)", a+1, n))
		return
	}
	b = min(b, n-1)
	args := []string{"blame", "--porcelain", "-L", fmt.Sprintf("%d,%d", a+1, b+1)}
	var stdin io.Reader
	if posted {
		args, stdin = append(args, "--contents", "-"), bytes.NewReader(contents)
	}
	ctx, cancel := context.WithTimeout(r.Context(), git.GitToolTimeout)
	defer cancel()
	out, err := git.GitTool(ctx, f.repo, stdin, append(args, "--", f.rel)...)
	switch {
	case err != nil && git.UntrackedByHead(err):
		httpx.WriteJSON(w, git.UncommittedBlame(a, b, f.rel))
	case err != nil:
		httpx.HTTPErr(w, git.GitStatusCode(ctx, err), err)
	default:
		httpx.WriteJSON(w, git.ParseBlamePorcelain(string(out)))
	}
}

// handleDeleteTour removes an entry of the Walkthroughs list from every folder holding it.
func (s *Server) handleDeleteTour(w http.ResponseWriter, r *http.Request) {
	id := r.FormValue("id")
	if id == "" || strings.ContainsAny(id, `/\`) || strings.HasPrefix(id, ".") {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("bad id"))
		return
	}
	removed := false
	for _, dir := range tourpkg.TourDirs(s.Cfg) {
		removed = os.Remove(filepath.Join(dir, id+".json")) == nil || removed
	}
	if !removed {
		httpx.HTTPErr(w, http.StatusNotFound, fmt.Errorf("no walkthrough %s in the list", id))
		return
	}
	httpx.WriteJSON(w, map[string]bool{"ok": true})
}

// handleHistory is GET /api/git/history?project&path&start&end&limit: the commits that changed a
// range of the working file (0-based, inclusive lines), newest first, each with the range's diff
// in that commit, from git log -L (limit commits, 20 by default, at most 50). git log follows lines
// of HEAD's version, so when the working file differs from it the range is first mapped onto
// HEAD's lines through git diff; start and end in the answer are the lines of HEAD followed.
func (s *Server) handleHistory(w http.ResponseWriter, r *http.Request) {
	f, ok := s.gitToolFileOf(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	a, b, err := git.GitLineRange(q)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 || limit > git.HistoryMax {
		limit = git.HistoryDefault
	}
	ctx, cancel := context.WithTimeout(r.Context(), git.GitToolTimeout)
	defer cancel()
	res := git.HistoryResult{Commits: []git.LineLogEntry{}, Start: -1, End: -1}
	head, err := git.GitTool(ctx, f.repo, nil, "rev-parse", "--verify", "--quiet", "HEAD^{commit}")
	if err != nil { // no commit yet
		res.Uncommitted = true
		httpx.WriteJSON(w, res)
		return
	}
	commit := strings.TrimSpace(string(head))
	entry, err := TreeEntry(ctx, f.repo, commit, f.rel)
	if err != nil {
		httpx.HTTPErr(w, git.GitStatusCode(ctx, err), err)
		return
	}
	if entry.Kind != "blob" { // HEAD lacks the file
		res.Uncommitted = true
		httpx.WriteJSON(w, res)
		return
	}
	text, code, err := historyText(ctx, f, entry)
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	n := git.BlameLineCount(text)
	if a >= n {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("line %d is past the end of the file (%d lines)", a+1, n))
		return
	}
	b = min(b, n-1)
	ha, hb := a+1, b+1
	if f.Exists { // a deleted file's lines are HEAD's already
		index := git.CopyIndex(f.repo)
		defer index.Remove()
		diff, err := git.GitToolEnv(ctx, f.repo, index.Env, nil, "--literal-pathspecs", "diff", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", commit, "--", f.rel)
		if err != nil {
			httpx.HTTPErr(w, git.GitStatusCode(ctx, err), err)
			return
		}
		ha, hb = git.HeadRange(git.ParseHunkSpans(string(diff)), ha, hb)
	}
	if ha > hb {
		res.Uncommitted = true
		httpx.WriteJSON(w, res)
		return
	}
	res.Start, res.End, res.Mapped = ha-1, hb-1, ha != a+1 || hb != b+1
	out, cut, err := git.GitToolCapped(ctx, f.repo, git.MaxHistoryBytes, "log", "--no-color", "--no-ext-diff", "--no-textconv", "--no-show-signature",
		"-n", strconv.Itoa(limit+1), "--format=%x1e%H%x1f%an%x1f%ae%x1f%at%x1f%s", fmt.Sprintf("-L%d,%d:%s", ha, hb, f.rel), commit)
	if err != nil {
		httpx.HTTPErr(w, git.GitStatusCode(ctx, err), err)
		return
	}
	res.Commits = git.ParseLineLog(string(out))
	if cut && len(res.Commits) > 0 {
		res.Commits = res.Commits[:len(res.Commits)-1] // the last one may be cut short
	}
	res.Truncated = cut || len(res.Commits) > limit
	res.Commits = res.Commits[:min(len(res.Commits), limit)]
	httpx.WriteJSON(w, res)
}

// handleRemote is GET /api/git/remote?project&path: what a GitHub link to the file needs. blob points
// at HEAD's commit when a branch of the remote has it (the default branch included), else at the
// upstream branch, else at the remote's default branch; refKind says which, so the page can tell
// the user when the link may show other lines.
func (s *Server) handleRemote(w http.ResponseWriter, r *http.Request) {
	f, ok := s.gitToolFileOf(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), git.GitToolTimeout)
	defer cancel()
	httpx.WriteJSON(w, git.GitRemoteInfo(ctx, f.repo, f.rel))
}

func (s *Server) handleTours(w http.ResponseWriter, r *http.Request) {
	httpx.WriteJSON(w, tourpkg.ListTours(s.Cfg))
}

// PrintedConfig is every setting as -print-config prints it, by key, with the values derived from them;
// the password and the secret as "<set>".
func (s *Server) PrintedConfig() map[string]configpkg.ConfigEntry {
	c := s.Cfg
	w := c.EffectiveJiraWorkflow()
	effective := map[string]any{
		"password": configpkg.SecretShown(c.Password), "secret": configpkg.SecretShown(c.Secret), "max_gopls": c.EffectiveMaxGopls(), "tmux_socket": c.EffectiveTmuxSocket(),
		"ticket_cwd": c.EffectiveTicketCwd(), "spaces_dir": c.EffectiveSpacesDir(), "tickets_dir": c.EffectiveTicketsDir(), "claude_sessions_dir": c.EffectiveClaudeSessionsDir(),
		"claude_projects_dir": c.EffectiveClaudeProjectsDir(), "jira_todo_jql": c.EffectiveJiraTodoJQL(), "jira_team": c.EffectiveJiraTeam(), "twg_cli": c.EffectiveTwgCLI(),
		"docs_dir": c.EffectiveDocsDir(), "artifact_dirs": c.EffectiveArtifactDirs(), "ticket_cli": c.EffectiveTicketCLI(), "granular_repos": c.EffectiveGranularRepos(),
		"login_shell": c.EffectiveLoginShell(), "clones_dir": c.EffectiveClonesDir(), "ticket_reads": textx.OrEmpty(c.EffectiveTicketReads()), "space_docs_folder": c.EffectiveSpaceDocsFolder(),
		"space_local_files": textx.OrEmpty(c.EffectiveSpaceLocalFiles()), "brief_ref": cmp.Or(c.BriefRef, c.Defaults().BriefRef, "{brief}"), "texts": c.TextOverrides(),
		"operations": c.EffectiveOperations().Modes(), "dev_env": c.EffectiveDevEnv(), "jira_fields": c.EffectiveJiraFields(), "pr_announce": c.EffectivePRAnnounce(), "examples": c.EffectiveExamples(),
		"jira_workflow": configpkg.JiraWorkflowConfig{StartStatus: w.Start, ReopenStatuses: textx.OrEmpty(w.Reopen), Path: w.Path, ReviewStatus: w.Review, MergedStatus: w.Merged,
			PastMerged: w.Past, StagedStatus: w.Staged},
		"profile_dir": c.ProfileAt, "walkthrough_timeout": c.EffectiveWalkthroughTimeout().String(), "auto_walkthrough": c.EffectiveAutoWalkthrough(),
		"day_start": c.DayStartText(), "task_model": c.EffectiveTaskModel(), "jira_rest": c.EffectiveJiraREST(), "remote_control": c.EffectiveRemoteControl(),
		"agent_plugins": textx.OrEmpty(c.AgentPlugins), "claude_config_dir": c.EffectiveClaudeConfigDir(""), "slack": c.EffectiveSlack(),
		"checks": c.EffectiveChecks(), "check_parallel": c.EffectiveCheckParallel(), "check_timeout": c.EffectiveCheckTimeout().String(),
	}
	out := map[string]configpkg.ConfigEntry{}
	v := reflect.ValueOf(c).Elem()
	for i := range configpkg.ConfigType.NumField() {
		f := configpkg.ConfigType.Field(i)
		if !configpkg.IsSetting(f) {
			continue
		}
		key := configpkg.JSONName(f)
		value, ok := effective[key]
		if !ok {
			value = v.Field(i).Interface()
		}
		out[key] = configpkg.ConfigEntry{Value: value, Source: c.SettingSource(key)}
	}
	docs := c.ProfileDirs()
	for key, value := range map[string]any{"shell": c.ShellName(), "tool": c.ToolName(), "docs_name": docs.DocsName, "docs_label": docs.DocsLabel,
		"features": s.Features(), "lanes": s.Profile().Lanes, "stages": w.Stages()} {
		out[key] = configpkg.ConfigEntry{Value: value, Source: "derived"}
	}
	return out
}

// Profile is GET /api/profile's answer for the server.
func (s *Server) Profile() configpkg.ProfileAnswer {
	c := s.Cfg
	w := c.EffectiveJiraWorkflow()
	lanes := map[string]string{}
	for _, id := range []string{keys.StatusTodo, keys.StatusInReview, keys.StatusMerged, ledger.ColumnStaging} {
		if name := w.LaneName(id); name != "" {
			lanes[id] = name
		}
	}
	a := configpkg.ProfileAnswer{
		Features: s.Features(), Shell: c.ShellName(), Tool: c.ToolName(), Dirs: c.ProfileDirs(), SpaceDocsFolder: c.EffectiveSpaceDocsFolder(),
		Jira: configpkg.ProfileJira{StartStatus: w.Start, ReopenStatus: w.ReopenStatus(), ReviewStatus: w.Review, MergedStatus: w.Merged, StagedStatus: w.Staged,
			Path: textx.OrEmpty(w.Path), PastMerged: textx.OrEmpty(w.Past), TeamField: c.EffectiveJiraFields().Team},
		Lanes: lanes, Stages: w.Stages(), GranularRepos: c.EffectiveGranularRepos(), Operations: c.EffectiveOperations().Info(), Previews: c.Previews(),
		PRAnnounce: configpkg.PRAnnounceAnswer(c.EffectivePRAnnounce()), Texts: map[string]string{},
	}
	if e := c.EffectiveDevEnv(); e != nil {
		a.DevEnv = &configpkg.ProfileDevEnv{Name: e.Name, WaitCmd: e.WaitCmd, RejoinCmd: e.RejoinCmd, GrantIdleMinutes: int(LockGrantIdle / time.Minute),
			QueueGraceMinutes: int(ledger.LockQueueGrace / time.Minute)}
	}
	a.PRAnnounce.Order, a.PRAnnounce.Last = textx.OrEmpty(a.PRAnnounce.Order), textx.OrEmpty(a.PRAnnounce.Last)
	ex := c.EffectiveExamples()
	a.Examples = map[string]string{"issueKey": ex.IssueKey, "project": ex.Project()}
	for _, id := range configpkg.UITexts {
		a.Texts[id] = c.Text(id)
	}
	return a
}

// ProjectAt is the server's project at path, nil without one, and whether the user removed the
// discovered project there from the list.
func (s *Server) ProjectAt(path string) (p *Project, hidden bool) {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	for _, p := range s.Projects {
		if p.Cfg.Path == path {
			return p, false
		}
	}
	return nil, slices.Contains(s.Cfg.Hidden, path)
}

// SaveDayStart makes day_start value, one ParseDayStart takes, under s.mu, as the project routes
// change the config: the config file takes it first (WriteDayStart), and only then the config,
// so that no reader sees a value the file did not take. A server without a config file keeps it in
// memory.
func (s *Server) SaveDayStart(value string) error {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	if s.Cfg.Path != "" {
		if err := s.Cfg.WriteDayStart(value); err != nil {
			return err
		}
	}
	s.Cfg.SetDayStart(value)
	return nil
}

// TourProject finds the project by id, name or path, else by the absolute file paths.
func (s *Server) TourProject(t *tourpkg.Tour) *configpkg.ProjectConfig {
	if t.Project != "" {
		want := strings.TrimRight(fsx.ExpandHome(t.Project), "/")
		for _, p := range s.Projects {
			if p.Cfg.ID == want || p.Cfg.Name == want || p.Cfg.Path == want {
				return p.Cfg
			}
		}
		return nil
	}
	var best *configpkg.ProjectConfig
	for _, st := range t.Steps {
		if !filepath.IsAbs(st.File) {
			continue
		}
		for _, p := range s.Projects {
			if strings.HasPrefix(st.File, p.Cfg.Path+"/") && (best == nil || len(p.Cfg.Path) > len(best.Path)) {
				best = p.Cfg
			}
		}
	}
	return best
}

// StackInfo is what GET /api/projects says of a group's project: its ticket's key and space, and the
// group.
type StackInfo struct {
	Key    string `json:"key"`
	Parent string `json:"parent"`
	Group  string `json:"group"`
}

// LockGrantIdle is how long the ticket tool has an idle hand-over wait to be taken up, which a nudge
// says when the lock's own times cannot tell it.
const LockGrantIdle = 15 * time.Minute

// historyText is the text whose lines a history request names, to clamp them: the working file,
// or HEAD's version (entry) of a deleted one. It answers the status for an error.
func historyText(ctx context.Context, f gitToolFile, entry git.GitTreeEntry) ([]byte, int, error) {
	if f.Exists {
		text, err := git.ReadBlameFile(f.path)
		return text, git.ReadFileStatus(err), err
	}
	if entry.Size > git.MaxFileSize {
		return nil, http.StatusBadRequest, fmt.Errorf("%s is larger than %d bytes", f.rel, git.MaxFileSize)
	}
	text, err := git.GitTool(ctx, f.repo, nil, "cat-file", "blob", entry.ID)
	return text, git.GitStatusCode(ctx, err), err
}

// gitToolFile is a request's file and the repo holding it.
type gitToolFile struct {
	toolFile
	repo string // the repo's root directory, symlinks resolved
	rel  string // the file relative to it, with slashes, as git names it
}

// ReviewNotes is what the reviews of a server tell others and hear from them. ReviewsOf finds a
// server's; there are none where terminals are off, or on systems without them.
type ReviewNotes interface {
	Summary(workspace string) *board.ReviewSummary // nil without a review
	Edited(root, path string)                      // the reviewer saved path, a file of the project at root
}

var ReviewsOf = func(*Server) ReviewNotes { return nil }

func init() {
	RouteRegistrars = append(RouteRegistrars, registerGitInfo)
}

func init() { RouteRegistrars = append(RouteRegistrars, registerProfile) }
