package main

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
)

const (
	maxRawSize     = 32 << 20
	goplsIdleLimit = 45 * time.Minute
	cookieName     = "workbench"
	// legacyNameCookie is the session cookie's name before the rename to Workbench: auth still takes a
	// valid one and issues it again as cookieName, so that the rename sends nobody to the login page.
	legacyNameCookie = "codebrowse"
)

// loginFailDelay is how long a wrong password holds up the login attempts after it.
var loginFailDelay = time.Second

// changesIndexWait is how long GET /api/changes waits for its project's first index, which finds
// the repos the changes are in.
var changesIndexWait = 5 * time.Second

type server struct {
	cfg       *config
	mu        sync.Mutex
	projects  map[string]*project
	readRoots []string
	loginMu   sync.Mutex // a login attempt's turn
}

// monacoVendor is the URL prefix of the vendored Monaco build. Its version is in the path, so
// browsers may keep its files for good.
const monacoVendor = "/vendor/monaco-0.57.0/"

func (s *server) routes(mux *http.ServeMux, static http.Handler) {
	mux.Handle("GET /", static)
	mux.Handle("GET "+monacoVendor, cacheForever(static))
	mux.HandleFunc("POST /login", s.handleLogin)
	mux.HandleFunc("GET /api/session", s.handleSession)
	mux.HandleFunc("GET /api/projects", s.handleProjects)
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
	for _, reg := range routeRegistrars {
		reg(s, mux)
	}
	for _, start := range featureStarters {
		start(s)
	}
}

// ---- auth ----

func (s *server) sessionToken() string {
	m := hmac.New(sha256.New, []byte(s.cfg.Secret))
	m.Write([]byte("session:" + s.cfg.Password))
	return hex.EncodeToString(m.Sum(nil))
}

// signedIn reports whether the request carries the session cookie, under its name or its old one.
func (s *server) signedIn(r *http.Request) bool {
	return s.hasSessionCookie(r, cookieName) || s.hasSessionCookie(r, legacyNameCookie)
}

// hasSessionCookie reports whether the request's cookie of that name holds the session token.
func (s *server) hasSessionCookie(r *http.Request, name string) bool {
	c, err := r.Cookie(name)
	return err == nil && subtle.ConstantTimeCompare([]byte(c.Value), []byte(s.sessionToken())) == 1
}

func (s *server) auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/login" || r.URL.Path == "/login.html" || r.URL.Path == "/favicon.svg" || r.URL.Path == "/api/session" {
			next.ServeHTTP(w, r)
			return
		}
		switch {
		case s.hasSessionCookie(r, cookieName):
		case s.hasSessionCookie(r, legacyNameCookie):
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
func (s *server) setSessionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: s.sessionToken(), Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: 90 * 24 * 3600})
}

// handleLogin checks the password. Attempts take turns and a wrong one keeps the turn for
// loginFailDelay, so passwords are tried one per delay however many requests arrive at once. A right
// one is not delayed unless wrong ones are ahead of it.
func (s *server) handleLogin(w http.ResponseWriter, r *http.Request) {
	password := r.FormValue("password") // read before taking a turn, so a slow body cannot hold it
	s.loginMu.Lock()
	ok := subtle.ConstantTimeCompare([]byte(password), []byte(s.cfg.Password)) == 1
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
func (s *server) handleSession(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, map[string]bool{"signedIn": s.signedIn(r)})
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

func (s *server) project(r *http.Request) (*project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.projects[r.FormValue("project")]
	if p == nil {
		return nil, errors.New("unknown project")
	}
	p.startIndexing()
	return p, nil
}

// allowed resolves path and checks it lies inside a project, GOROOT or the module cache, or is a
// document of docs_dir or of a ticket space's docs folder (sharedDoc).
func (s *server) allowed(path string) (string, error) {
	if !filepath.IsAbs(path) {
		return "", errors.New("path must be absolute")
	}
	clean := filepath.Clean(path)
	real, err := filepath.EvalSymlinks(clean)
	if err != nil {
		return "", err
	}
	roots := append([]string{}, s.readRoots...)
	s.mu.Lock()
	for _, p := range s.projects {
		roots = append(roots, p.cfg.Path)
	}
	s.mu.Unlock()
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
// in the docs of a ticket's space (isSpaceDocs): a ticket's plan, hand-off, QA report, review feedback
// or brief, which every workspace opens and edits as one of its own files (the Plan tab's Open in
// editor). A file not there yet resolves through its folder.
func (s *server) sharedDoc(path string) bool {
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
	if docsDir, err := os.Stat(s.cfg.docsDir()); err == nil && os.SameFile(dir, docsDir) {
		return true
	}
	return isSpaceDocs(s.cfg, folder, dir)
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
	return map[string]any{"textDocument": map[string]any{"uri": pathToURI(path)}, "position": map[string]any{"line": line, "character": char}}
}

func isGoFile(path string) bool {
	return strings.HasSuffix(path, ".go")
}

// lspFor returns the project's gopls and the validated path, or writes an error. A request about an
// unsaved buffer names the client and its version (v); 409 means Workbench holds another version,
// and the client sends its buffer again before retrying (prepareDoc).
func (s *server) lspFor(w http.ResponseWriter, r *http.Request) (*lspClient, string, bool) {
	p, err := s.project(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return nil, "", false
	}
	path, err := s.allowed(r.FormValue("path"))
	if err != nil {
		httpErr(w, http.StatusForbidden, err)
		return nil, "", false
	}
	if !s.prepareDoc(w, r, p, path) {
		return nil, "", false
	}
	l, err := p.gopls()
	if err != nil {
		httpErr(w, http.StatusInternalServerError, err)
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
	*projectConfig
	State string     `json:"state"`
	Files int        `json:"files"`
	Stack *stackInfo `json:"stack,omitempty"`
}

func (s *server) handleProjects(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	res := []projectInfo{}
	spaces := s.cfg.spacesDir()
	for _, p := range s.projects {
		st, _, n := p.status()
		res = append(res, projectInfo{p.cfg, st, n, stackInfoOf(spaces, p.cfg.Path)})
	}
	sort.Slice(res, func(i, j int) bool { return strings.ToLower(res[i].Name) < strings.ToLower(res[j].Name) })
	writeJSON(w, res)
}

func (s *server) handleAddProject(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path string `json:"path"`
		Name string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	path := req.Path
	if strings.HasPrefix(path, "~/") {
		path = filepath.Join(os.Getenv("HOME"), path[2:])
	}
	path, err := filepath.Abs(path)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	if fi, err := os.Stat(path); err != nil || !fi.IsDir() {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("%s is not a directory", path))
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = filepath.Base(path)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cfg.Hidden = slices.DeleteFunc(s.cfg.Hidden, func(h string) bool { return h == path })
	for _, p := range s.projects {
		if p.cfg.Path == path {
			_ = s.cfg.save()
			writeJSON(w, p.cfg)
			return
		}
	}
	pc := &projectConfig{ID: s.uniqueID(name), Name: name, Path: path}
	s.cfg.Projects = append(s.cfg.Projects, pc)
	if err := s.cfg.save(); err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	s.projects[pc.ID] = newProject(pc, s)
	slog.Info("added project", "id", pc.ID, "path", path)
	writeJSON(w, pc)
}

func (s *server) handleRemoveProject(w http.ResponseWriter, r *http.Request) {
	id := r.FormValue("project")
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.projects[id]
	if p == nil {
		httpErr(w, http.StatusNotFound, errors.New("unknown project"))
		return
	}
	p.stop()
	delete(s.projects, id)
	if p.cfg.Auto {
		s.cfg.Hidden = append(s.cfg.Hidden, p.cfg.Path)
	}
	for i, pc := range s.cfg.Projects {
		if pc.ID == id {
			s.cfg.Projects = append(s.cfg.Projects[:i], s.cfg.Projects[i+1:]...)
			break
		}
	}
	if err := s.cfg.save(); err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *server) handleProjectSettings(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if v := r.FormValue("show_ignored"); v != "" {
		p.cfg.ShowIgnored = v == "1"
	}
	if p.cfg.Auto {
		// Persist the discovered project so its settings survive restarts.
		p.cfg.Auto = false
		s.cfg.Projects = append(s.cfg.Projects, p.cfg)
	}
	if err := s.cfg.save(); err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, p.cfg)
}

func (s *server) handleReindex(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	p.reindex()
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *server) handleComplete(w http.ResponseWriter, r *http.Request) {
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
	writeJSON(w, res)
}

func (s *server) handleStatus(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	st, ver, n := p.status()
	gs := "stopped"
	if l := p.goplsIfRunning(); l != nil {
		gs = l.status()
	}
	g := p.rootGit()
	writeJSON(w, map[string]any{"index": st, "version": ver, "files": n, "gopls": gs, "branch": g.Branch, "dirty": g.Dirty})
}

func (s *server) handleTree(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	dir := filepath.Clean(r.FormValue("dir"))
	if dir == "." || dir == "/" {
		dir = ""
	}
	if strings.HasPrefix(dir, "..") || filepath.IsAbs(dir) {
		httpErr(w, http.StatusBadRequest, errors.New("bad dir"))
		return
	}
	ents, _ := p.children(dir, p.cfg.ShowIgnored)
	if ents == nil {
		ents = []entry{}
	}
	writeJSON(w, ents)
}

func (s *server) handleFind(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	res := p.find(r.FormValue("q"), 80)
	if res == nil {
		res = []findResult{}
	}
	writeJSON(w, res)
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

func (s *server) handleFile(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	path, err := s.allowed(r.FormValue("path"))
	if err != nil {
		httpErr(w, http.StatusForbidden, err)
		return
	}
	fi, err := os.Stat(path)
	if err != nil {
		httpErr(w, http.StatusNotFound, err)
		return
	}
	// The stamp comes from the stat before the read: content newer than its stamp only costs the
	// client a needless reload, while the reverse would hide a change.
	resp := fileResp{Path: path, Size: fi.Size(), Mtime: fi.ModTime().UnixMilli(), Stamp: fileStamp(fi), Rel: s.displayPath(p, path), Branch: gitBranch(filepath.Dir(path))}
	if fi.IsDir() {
		httpErr(w, http.StatusBadRequest, errors.New("is a directory"))
		return
	}
	if fi.Size() > maxFileSize {
		resp.Binary = true
		resp.Content = fmt.Sprintf("File too large to display (%d bytes)", fi.Size())
		writeJSON(w, resp)
		return
	}
	data, err := os.ReadFile(path)
	if err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	if !utf8.Valid(data) || strings.ContainsRune(string(data[:min(len(data), 8000)]), 0) {
		resp.Binary = true
		resp.Content = fmt.Sprintf("Binary file (%d bytes)", fi.Size())
	} else {
		resp.Content = string(data)
		s.editMeta(p, path, data, &resp)
	}
	writeJSON(w, resp)
}

// handleChanges answers the project's changes. A request before the project's first index, which
// finds the repos, waits for it a little, as a search does; an answer made before it anyway says so.
func (s *server) handleChanges(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	waitFirstIndex(r.Context(), p, changesIndexWait)
	pc := p.changes(r.FormValue("base"))
	state, version, _ := p.status()
	pc.Indexing = version == 0 && !strings.HasPrefix(state, "error")
	writeJSON(w, pc)
}

func (s *server) handleBranches(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, p.branches())
}

// handleRaw serves an image file as-is, for <img> tags in rendered Markdown.
func (s *server) handleRaw(w http.ResponseWriter, r *http.Request) {
	if _, err := s.project(r); err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	path, err := s.allowed(r.FormValue("path"))
	if err != nil {
		httpErr(w, http.StatusForbidden, err)
		return
	}
	ctype, ok := rawTypes[strings.ToLower(filepath.Ext(path))]
	if !ok {
		httpErr(w, http.StatusUnsupportedMediaType, errors.New("not an image"))
		return
	}
	f, err := os.Open(path)
	if err != nil {
		httpErr(w, http.StatusNotFound, err)
		return
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || fi.IsDir() || fi.Size() > maxRawSize {
		httpErr(w, http.StatusBadRequest, errors.New("not a servable file"))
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
func (s *server) displayPath(p *project, path string) string {
	if rel, err := filepath.Rel(p.cfg.Path, path); err == nil && !strings.HasPrefix(rel, "..") {
		return rel
	}
	if len(s.readRoots) > 0 && s.readRoots[0] != "" {
		if rel, err := filepath.Rel(filepath.Join(s.readRoots[0], "src"), path); err == nil && !strings.HasPrefix(rel, "..") {
			return "<GOROOT>/" + rel
		}
	}
	if len(s.readRoots) > 1 && s.readRoots[1] != "" {
		if rel, err := filepath.Rel(s.readRoots[1], path); err == nil && !strings.HasPrefix(rel, "..") {
			return "<GOMODCACHE>/" + rel
		}
	}
	return path
}

func gitBranch(dir string) string {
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

func (s *server) handleSemantic(w http.ResponseWriter, r *http.Request) {
	if !isGoFile(r.FormValue("path")) {
		writeJSON(w, map[string]any{})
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
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	if err := l.call(ctx, path, method, params, &res); err != nil {
		httpErr(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, map[string]any{"legend": l.legend, "data": res.Data})
}

func (s *server) handleHints(w http.ResponseWriter, r *http.Request) {
	if !isGoFile(r.FormValue("path")) {
		writeJSON(w, []any{})
		return
	}
	l, path, ok := s.lspFor(w, r)
	if !ok {
		return
	}
	ctx, cancel := reqCtx(r, 90*time.Second)
	defer cancel()
	var raw []struct {
		Position     lspPos          `json:"position"`
		Label        json.RawMessage `json:"label"`
		Kind         int             `json:"kind"`
		PaddingLeft  bool            `json:"paddingLeft"`
		PaddingRight bool            `json:"paddingRight"`
	}
	data, err := s.goplsText(r, path)
	if err != nil {
		httpErr(w, http.StatusNotFound, err)
		return
	}
	params := map[string]any{"textDocument": map[string]any{"uri": pathToURI(path)}, "range": map[string]any{"start": lspPos{0, 0}, "end": lspPos{strings.Count(string(data), "\n") + 1, 0}}}
	if err := l.call(ctx, path, "textDocument/inlayHint", params, &raw); err != nil {
		httpErr(w, http.StatusBadGateway, err)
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
	writeJSON(w, res)
}

type lspPos struct {
	Line      int `json:"line"`
	Character int `json:"character"`
}

type lspRange struct {
	Start lspPos `json:"start"`
	End   lspPos `json:"end"`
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
	Name           string      `json:"name"`
	Detail         string      `json:"detail"`
	Kind           int         `json:"kind"`
	Range          lspRange    `json:"range"`
	SelectionRange lspRange    `json:"selectionRange"`
	Children       []docSymbol `json:"children"`
}

func (s *server) handleSymbols(w http.ResponseWriter, r *http.Request) {
	if !isGoFile(r.FormValue("path")) {
		writeJSON(w, []any{})
		return
	}
	l, path, ok := s.lspFor(w, r)
	if !ok {
		return
	}
	ctx, cancel := reqCtx(r, 90*time.Second)
	defer cancel()
	var raw []docSymbol
	if err := l.call(ctx, path, "textDocument/documentSymbol", map[string]any{"textDocument": map[string]any{"uri": pathToURI(path)}}, &raw); err != nil {
		httpErr(w, http.StatusBadGateway, err)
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
	writeJSON(w, res)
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
	URI                  string    `json:"uri"`
	Range                *lspRange `json:"range"`
	TargetURI            string    `json:"targetUri"`
	TargetSelectionRange *lspRange `json:"targetSelectionRange"`
}

func (s *server) parseLocations(p *project, raw json.RawMessage) []locOut {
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
		path := uriToPath(uri)
		end := rng.End.Character
		if rng.End.Line != rng.Start.Line {
			end = rng.Start.Character
		}
		res = append(res, locOut{Path: path, Rel: s.displayPath(p, path), Line: rng.Start.Line, Char: rng.Start.Character, EndChar: end})
	}
	return res
}

func (s *server) handleLocations(method string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, err := s.project(r)
		if err != nil {
			httpErr(w, http.StatusBadRequest, err)
			return
		}
		l, path, ok := s.lspFor(w, r)
		if !ok {
			return
		}
		_, line, char, err := posParams(r)
		if err != nil {
			httpErr(w, http.StatusBadRequest, err)
			return
		}
		ctx, cancel := reqCtx(r, 90*time.Second)
		defer cancel()
		var raw json.RawMessage
		if err := l.call(ctx, path, method, textDocPos(path, line, char), &raw); err != nil {
			httpErr(w, http.StatusBadGateway, err)
			return
		}
		locs := s.parseLocations(p, raw)
		addLineText(locs)
		writeJSON(w, locs)
	}
}

func (s *server) handleReferences(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	l, path, ok := s.lspFor(w, r)
	if !ok {
		return
	}
	_, line, char, err := posParams(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := reqCtx(r, 3*time.Minute)
	defer cancel()
	params := textDocPos(path, line, char)
	params["context"] = map[string]any{"includeDeclaration": r.FormValue("decl") == "1"}
	var raw json.RawMessage
	if err := l.call(ctx, path, "textDocument/references", params, &raw); err != nil {
		httpErr(w, http.StatusBadGateway, err)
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
	writeJSON(w, locs)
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

func (s *server) handleHover(w http.ResponseWriter, r *http.Request) {
	l, path, ok := s.lspFor(w, r)
	if !ok {
		return
	}
	_, line, char, err := posParams(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := reqCtx(r, 30*time.Second)
	defer cancel()
	var res struct {
		Contents json.RawMessage `json:"contents"`
	}
	if err := l.call(ctx, path, "textDocument/hover", textDocPos(path, line, char), &res); err != nil {
		httpErr(w, http.StatusBadGateway, err)
		return
	}
	var mc struct {
		Value string `json:"value"`
	}
	_ = json.Unmarshal(res.Contents, &mc)
	writeJSON(w, map[string]string{"markdown": mc.Value})
}

func (s *server) handleWorkspaceSymbols(w http.ResponseWriter, r *http.Request) {
	p, err := s.project(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	l, err := p.gopls()
	if err != nil {
		httpErr(w, http.StatusInternalServerError, err)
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
	if err := l.call(ctx, "", "workspace/symbol", map[string]any{"query": r.FormValue("q")}, &raw); err != nil {
		httpErr(w, http.StatusBadGateway, err)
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
		path := uriToPath(sym.Location.URI)
		res = append(res, symOut{sym.Name, sym.Kind, sym.ContainerName, locOut{Path: path, Rel: s.displayPath(p, path), Line: sym.Location.Range.Start.Line, Char: sym.Location.Range.Start.Character}})
		if len(res) >= 100 {
			break
		}
	}
	writeJSON(w, res)
}

// ---- gopls lifecycle ----

// limitGopls stops the least recently used gopls instances beyond max_gopls.
func (s *server) limitGopls(keep *project) {
	s.mu.Lock()
	var running []*project
	for _, p := range s.projects {
		if p != keep && p.goplsIfRunning() != nil {
			running = append(running, p)
		}
	}
	s.mu.Unlock()
	sort.Slice(running, func(i, j int) bool { return running[i].goplsIfRunning().idle() > running[j].goplsIfRunning().idle() })
	for len(running) >= s.cfg.maxGopls() {
		running[0].stopGopls()
		running = running[1:]
	}
}

func (s *server) reaper() {
	for range time.Tick(time.Minute) {
		s.mu.Lock()
		var idle []*project
		for _, p := range s.projects {
			if l := p.goplsIfRunning(); l != nil && l.idle() > goplsIdleLimit {
				idle = append(idle, p)
			}
		}
		s.mu.Unlock()
		for _, p := range idle {
			p.stopGopls()
		}
	}
}

func (s *server) handleHighlights(w http.ResponseWriter, r *http.Request) {
	if !isGoFile(r.FormValue("path")) {
		writeJSON(w, []any{})
		return
	}
	l, path, ok := s.lspFor(w, r)
	if !ok {
		return
	}
	_, line, char, err := posParams(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := reqCtx(r, 15*time.Second)
	defer cancel()
	var raw []struct {
		Range lspRange `json:"range"`
		Kind  int      `json:"kind"`
	}
	if err := l.call(ctx, path, "textDocument/documentHighlight", textDocPos(path, line, char), &raw); err != nil {
		httpErr(w, http.StatusBadGateway, err)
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
	writeJSON(w, res)
}

// printedConfigJSON is -print-config's output: every setting of c as JSON, by key.
func printedConfigJSON(c *config) ([]byte, error) {
	s := &server{cfg: c, projects: map[string]*project{}}
	return json.MarshalIndent(s.printedConfig(), "", "  ")
}

func registerGitInfo(s *server, mux *http.ServeMux) {
	mux.HandleFunc("GET /api/git/blame", s.handleBlame)
	mux.HandleFunc("POST /api/git/blame", s.handleBlame)
	mux.HandleFunc("GET /api/git/history", s.handleHistory)
	mux.HandleFunc("GET /api/git/remote", s.handleRemote)
}

func registerProfile(s *server, mux *http.ServeMux) {
	mux.HandleFunc("GET /api/profile", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.profile()) })
}

// stackInfoOf is what GET /api/projects says of the project at path: its group's, for a group's own
// folder; nil for any other project.
func stackInfoOf(spaces, path string) *stackInfo {
	if st, ok := stackOf(spaces, path); ok && st.Path == filepath.Clean(path) {
		return &stackInfo{Key: st.Key, Parent: st.Parent, Group: st.Group}
	}
	return nil
}

// features are the features on for the server: each one's settings set, and the programs it runs
// found.
func (s *server) features() profileFeatures {
	c := s.cfg
	w, f := c.jiraWorkflow(), c.jiraFields()
	return profileFeatures{
		Jira: w.jira, GitHub: c.githubOn(), TicketTool: c.ticketCLI() != "", DevEnv: c.devEnv() != nil,
		JiraMerge: w.jira && w.merged != "", JiraReview: w.jira && w.review != "", StagedLane: w.staged != "",
		JiraTeam: w.jira && c.jiraTeam() != "" && f.Team != "", EpicLink: w.jira && f.EpicLink != "", JiraREST: c.jiraREST() != nil,
		Clones: c.clonesDir() != "", AutoWalkthrough: c.autoWalkthrough() && c.ticketCLI() != "" && s.terminalsAllowed() && c.path != "",
		Slack: c.slack() != nil && c.githubOn() && s.terminalsAllowed(),
	}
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

// handleDeleteTour removes an entry of the Walkthroughs list from every folder holding it.
func (s *server) handleDeleteTour(w http.ResponseWriter, r *http.Request) {
	id := r.FormValue("id")
	if id == "" || strings.ContainsAny(id, `/\`) || strings.HasPrefix(id, ".") {
		httpErr(w, http.StatusBadRequest, errors.New("bad id"))
		return
	}
	removed := false
	for _, dir := range tourDirs(s.cfg) {
		removed = os.Remove(filepath.Join(dir, id+".json")) == nil || removed
	}
	if !removed {
		httpErr(w, http.StatusNotFound, fmt.Errorf("no walkthrough %s in the list", id))
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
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

func (s *server) handleTours(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, listTours(s.cfg))
}

// printedConfig is every setting as -print-config prints it, by key, with the values derived from them;
// the password and the secret as "<set>".
func (s *server) printedConfig() map[string]configEntry {
	c := s.cfg
	w := c.jiraWorkflow()
	effective := map[string]any{
		"password": secretShown(c.Password), "secret": secretShown(c.Secret), "max_gopls": c.maxGopls(), "tmux_socket": c.tmuxSocket(),
		"ticket_cwd": c.ticketCwd(), "spaces_dir": c.spacesDir(), "tickets_dir": c.ticketsDir(), "claude_sessions_dir": c.claudeSessionsDir(),
		"claude_projects_dir": c.claudeProjectsDir(), "jira_todo_jql": c.jiraTodoJQL(), "jira_team": c.jiraTeam(), "twg_cli": c.twgCLI(),
		"docs_dir": c.docsDir(), "artifact_dirs": c.artifactDirs(), "ticket_cli": c.ticketCLI(), "granular_repos": c.granularRepos(),
		"login_shell": c.loginShell(), "clones_dir": c.clonesDir(), "ticket_reads": orEmpty(c.ticketReads()), "space_docs_folder": c.spaceDocsFolder(),
		"space_local_files": orEmpty(c.spaceLocalFiles()), "brief_ref": cmp.Or(c.BriefRef, c.defaults().BriefRef, "{brief}"), "texts": c.textOverrides(),
		"operations": c.operations().modes(), "dev_env": c.devEnv(), "jira_fields": c.jiraFields(), "pr_announce": c.prAnnounce(), "examples": c.examples(),
		"jira_workflow": jiraWorkflowConfig{StartStatus: w.start, ReopenStatuses: orEmpty(w.reopen), Path: w.path, ReviewStatus: w.review, MergedStatus: w.merged,
			PastMerged: w.past, StagedStatus: w.staged},
		"profile_dir": c.profileAt, "walkthrough_timeout": c.walkthroughTimeout().String(), "auto_walkthrough": c.autoWalkthrough(),
		"day_start": c.dayStartText(), "task_model": c.taskModel(), "jira_rest": c.jiraREST(), "remote_control": c.remoteControl(),
		"agent_plugins": orEmpty(c.AgentPlugins), "claude_config_dir": c.claudeConfigDir(""), "slack": c.slack(),
	}
	out := map[string]configEntry{}
	v := reflect.ValueOf(c).Elem()
	for i := range configType.NumField() {
		f := configType.Field(i)
		if !f.IsExported() {
			continue
		}
		key := jsonName(f)
		value, ok := effective[key]
		if !ok {
			value = v.Field(i).Interface()
		}
		out[key] = configEntry{Value: value, Source: cmp.Or(c.sources[key], sourceDefault)}
	}
	docs := c.profileDirs()
	for key, value := range map[string]any{"shell": c.shellName(), "tool": c.toolName(), "docs_name": docs.DocsName, "docs_label": docs.DocsLabel,
		"features": s.features(), "lanes": s.profile().Lanes, "stages": w.stages()} {
		out[key] = configEntry{Value: value, Source: "derived"}
	}
	return out
}

// profile is GET /api/profile's answer for the server.
func (s *server) profile() profileAnswer {
	c := s.cfg
	w := c.jiraWorkflow()
	lanes := map[string]string{}
	for _, id := range []string{statusTodo, statusInReview, statusMerged, columnStaging} {
		if name := w.laneName(id); name != "" {
			lanes[id] = name
		}
	}
	a := profileAnswer{
		Features: s.features(), Shell: c.shellName(), Tool: c.toolName(), Dirs: c.profileDirs(), SpaceDocsFolder: c.spaceDocsFolder(),
		Jira: profileJira{StartStatus: w.start, ReopenStatus: w.reopenStatus(), ReviewStatus: w.review, MergedStatus: w.merged, StagedStatus: w.staged,
			Path: orEmpty(w.path), PastMerged: orEmpty(w.past), TeamField: c.jiraFields().Team},
		Lanes: lanes, Stages: w.stages(), GranularRepos: c.granularRepos(), Operations: c.operations().info(), Previews: c.previews(),
		PRAnnounce: prAnnounceAnswer(c.prAnnounce()), Texts: map[string]string{},
	}
	if e := c.devEnv(); e != nil {
		a.DevEnv = &profileDevEnv{Name: e.Name, WaitCmd: e.WaitCmd, RejoinCmd: e.RejoinCmd, GrantIdleMinutes: int(lockGrantIdle / time.Minute),
			QueueGraceMinutes: int(lockQueueGrace / time.Minute)}
	}
	a.PRAnnounce.Order, a.PRAnnounce.Last = orEmpty(a.PRAnnounce.Order), orEmpty(a.PRAnnounce.Last)
	ex := c.examples()
	a.Examples = map[string]string{"issueKey": ex.IssueKey, "project": ex.project()}
	for _, id := range uiTexts {
		a.Texts[id] = c.text(id)
	}
	return a
}

// projectAt is the server's project at path, nil without one, and whether the user removed the
// discovered project there from the list.
func (s *server) projectAt(path string) (p *project, hidden bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, p := range s.projects {
		if p.cfg.Path == path {
			return p, false
		}
	}
	return nil, slices.Contains(s.cfg.Hidden, path)
}

// saveDayStart makes day_start value, one parseDayStart takes, under s.mu, as the project routes
// change the config: the config file takes it first (writeDayStart), and only then the config,
// so that no reader sees a value the file did not take. A server without a config file keeps it in
// memory.
func (s *server) saveDayStart(value string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cfg.path != "" {
		if err := s.cfg.writeDayStart(value); err != nil {
			return err
		}
	}
	s.cfg.setDayStart(value)
	return nil
}

// tourProject finds the project by id, name or path, else by the absolute file paths.
func (s *server) tourProject(t *tour) *projectConfig {
	if t.Project != "" {
		want := strings.TrimRight(expandHome(t.Project), "/")
		for _, p := range s.projects {
			if p.cfg.ID == want || p.cfg.Name == want || p.cfg.Path == want {
				return p.cfg
			}
		}
		return nil
	}
	var best *projectConfig
	for _, st := range t.Steps {
		if !filepath.IsAbs(st.File) {
			continue
		}
		for _, p := range s.projects {
			if strings.HasPrefix(st.File, p.cfg.Path+"/") && (best == nil || len(p.cfg.Path) > len(best.Path)) {
				best = p.cfg
			}
		}
	}
	return best
}

// stackInfo is what GET /api/projects says of a group's project: its ticket's key and space, and the
// group.
type stackInfo struct {
	Key    string `json:"key"`
	Parent string `json:"parent"`
	Group  string `json:"group"`
}

// lockGrantIdle is how long the ticket tool has an idle hand-over wait to be taken up, which a nudge
// says when the lock's own times cannot tell it.
const lockGrantIdle = 15 * time.Minute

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

// gitToolFile is a request's file and the repo holding it.
type gitToolFile struct {
	toolFile
	repo string // the repo's root directory, symlinks resolved
	rel  string // the file relative to it, with slashes, as git names it
}

// reviewNotes is what the reviews of a server tell others and hear from them. reviewsOf finds a
// server's; there are none where terminals are off, or on systems without them.
type reviewNotes interface {
	summary(workspace string) *reviewSummary // nil without a review
	edited(root, path string)                // the reviewer saved path, a file of the project at root
}

var reviewsOf = func(*server) reviewNotes { return nil }

func init() {
	routeRegistrars = append(routeRegistrars, registerGitInfo)
}

func init() { routeRegistrars = append(routeRegistrars, registerProfile) }
