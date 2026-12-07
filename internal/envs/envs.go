// Package envs keeps the environments a workspace's work runs on, as the skills and tools working in
// it set them with `workbench env`: an ephemeral sandbox, a shared dev env, a local stack. The Env
// tab of the right panel shows them, beside what the ticket tool's ledger says of the ticket's own
// sandbox and of the dev env's lock (web/envutil.js).
package envs

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/textx"
)

// The bounds of what a workspace keeps.
const (
	MaxEnvs     = 16      // in a workspace
	maxItems    = 24      // links, fields, commands or deploys of one env
	maxShort    = 120     // a title, status, label, field value, app, commit or ref
	maxNote     = 4 << 10 // an env's note
	maxCommand  = 1 << 10 // a command
	maxURL      = 2 << 10 // a link
	maxFileSize = 1 << 20 // a workspace's file
	maxPath     = 4 << 10 // a workspace's path
	envsFolder  = "env"   // the folder of a ticket space's docs folder its envs are kept in
	envsFile    = "envs.json"
	configDirOf = "envs" // the folder of the config dir the envs of other workspaces are kept in
)

var (
	// NameRe is an env's name, which identifies it in its workspace, and its kind's.
	NameRe = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)
	// tones are the tones a status may take, as the page colors its chips.
	tones = []string{"ok", "info", "warn", "bad", "dim"}
	// secretRe is a label that names a secret, which an env never holds: its tool keeps it, and a
	// command of the env's prints it.
	secretRe = regexp.MustCompile(`(?i)(^|[^a-z])(pass(word|wd|phrase)?|secret|token|api[ _-]?key|private[ _-]?key|credential)s?($|[^a-z])`)
)

// Env is an environment a workspace's work runs on.
type Env struct {
	Name     string    `json:"name"`               // NameRe: unique in its workspace
	Kind     string    `json:"kind,omitempty"`     // NameRe: sandbox, dev-env, local, staging, …
	Title    string    `json:"title,omitempty"`    // what the card heads with, the name when empty
	Status   string    `json:"status,omitempty"`   // a few words: creating, ready, failed, …
	Tone     string    `json:"tone,omitempty"`     // one of tones; the page guesses one from the status when empty
	URL      string    `json:"url,omitempty"`      // its main page, http or https
	Expires  string    `json:"expires,omitempty"`  // when it goes, RFC 3339
	Note     string    `json:"note,omitempty"`     // Markdown
	Links    []Link    `json:"links,omitempty"`    // more pages
	Fields   []Field   `json:"fields,omitempty"`   // facts: hosts, ids, regions; never a secret
	Commands []Command `json:"commands,omitempty"` // what to run against it, copied or typed into a terminal
	Deployed []Deploy  `json:"deployed,omitempty"` // the builds on it, by app
	// CredsFile is the file its tool keeps its logins in, which Workbench reads only as the page asks
	// (GET /api/envs/creds), never into the env's own file: an absolute path (creds.go).
	CredsFile string    `json:"credsFile,omitempty"`
	Author    string    `json:"author,omitempty"` // the skill or tool that set it last
	Created   time.Time `json:"created"`
	Updated   time.Time `json:"updated"`
}

type Link struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

type Field struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

type Command struct {
	Label string `json:"label"`
	Cmd   string `json:"cmd"`
}

type Deploy struct {
	App    string `json:"app"`
	Commit string `json:"commit,omitempty"`
	Ref    string `json:"ref,omitempty"` // the branch or tag it was built from
	At     string `json:"at,omitempty"`  // RFC 3339
}

// envsFileData is what a workspace's file holds.
type envsFileData struct {
	Workspace string `json:"workspace"`
	Envs      []Env  `json:"envs"`
}

// View is a workspace's envs, as GET /api/envs answers: where they are kept, and the ticket key of
// the workspace when it is a ticket's space.
type View struct {
	Workspace string `json:"workspace"`
	Key       string `json:"key,omitempty"`
	File      string `json:"file,omitempty"`
	Envs      []Env  `json:"envs"`
}

// Patch is a change to one env, as POST /api/envs/set takes it: the fields given replace the env's,
// each item of a list replacing the env's item of its label (a deploy, of its app), an item with an
// empty value or command removing it; Clear empties the fields it names first; Replace starts the env
// afresh, keeping only when it was created.
type Patch struct {
	Name      string    `json:"name"`
	Kind      *string   `json:"kind,omitempty"`
	Title     *string   `json:"title,omitempty"`
	Status    *string   `json:"status,omitempty"`
	Tone      *string   `json:"tone,omitempty"`
	URL       *string   `json:"url,omitempty"`
	Expires   *string   `json:"expires,omitempty"`
	Note      *string   `json:"note,omitempty"`
	Links     []Link    `json:"links,omitempty"`
	Fields    []Field   `json:"fields,omitempty"`
	Commands  []Command `json:"commands,omitempty"`
	Deployed  []Deploy  `json:"deployed,omitempty"`
	CredsFile *string   `json:"credsFile,omitempty"`
	Author    string    `json:"author,omitempty"`
	Clear     []string  `json:"clear,omitempty"`
	Replace   bool      `json:"replace,omitempty"`
}

// clearable are the fields Patch.Clear may name.
var clearable = []string{"kind", "title", "status", "tone", "url", "expires", "note", "links", "fields", "commands", "deployed", "creds"}

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, register)
}

// Store keeps a server's envs: a ticket space's in <space>/<docs folder>/env/envs.json, so that
// `<tool> clean` removes them with the space, another workspace's in <config dir>/envs/.
type Store struct {
	S   *serverpkg.Server
	Now func() time.Time
	mu  sync.Mutex
}

func register(s *serverpkg.Server, mux *http.ServeMux) {
	st := &Store{S: s, Now: time.Now}
	mux.HandleFunc("GET /api/envs", st.handleGet)
	mux.HandleFunc("POST /api/envs/set", st.handleSet)
	mux.HandleFunc("POST /api/envs/remove", st.handleRemove)
	mux.HandleFunc("GET /api/envs/creds", st.handleCreds)
}

func (st *Store) handleGet(w http.ResponseWriter, r *http.Request) {
	ws, err := st.workspace(r.URL.Query().Get("workspace"))
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	v, err := st.read(ws)
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	httpx.WriteJSON(w, v)
}

func (st *Store) handleSet(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Workspace string `json:"workspace"`
		Env       Patch  `json:"env"`
	}
	if err := decode(r, &req); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	ws, err := st.workspace(req.Workspace)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	v, env, code, err := st.set(ws, req.Env)
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	httpx.WriteJSON(w, map[string]any{"ok": true, "workspace": v.Workspace, "key": v.Key, "file": v.File, "env": env, "envs": v.Envs})
}

func (st *Store) handleRemove(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Workspace string `json:"workspace"`
		Name      string `json:"name"`
		All       bool   `json:"all"`
	}
	if err := decode(r, &req); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	ws, err := st.workspace(req.Workspace)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if !req.All && !NameRe.MatchString(req.Name) {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad name %q: give an env's name, or all", req.Name))
		return
	}
	v, removed, code, err := st.remove(ws, req.Name, req.All)
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	httpx.WriteJSON(w, map[string]any{"ok": true, "workspace": v.Workspace, "key": v.Key, "file": v.File, "removed": removed, "envs": v.Envs})
}

func decode(r *http.Request, v any) error {
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, maxFileSize))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return fmt.Errorf("bad request: %w", err)
	}
	return nil
}

// workspace checks a workspace a request names: one of the server's projects, or a ticket's space
// that is there.
func (st *Store) workspace(dir string) (string, error) {
	if !filepath.IsAbs(dir) || len(dir) > maxPath || textx.HasControlChar(dir) {
		return "", errors.New("workspace must be an absolute path")
	}
	ws := filepath.Clean(dir)
	if p, _ := st.S.ProjectAt(ws); p == nil && st.keyOf(ws) == "" {
		return "", fmt.Errorf("%s is neither a project nor a ticket workspace", ws)
	}
	return ws, nil
}

// keyOf is the ticket key of ws when it is a ticket's space, <spaces_dir>/<KEY>, that is there.
func (st *Store) keyOf(ws string) string {
	key := filepath.Base(ws)
	if filepath.Dir(ws) != filepath.Clean(st.S.Cfg.EffectiveSpacesDir()) || spaces.TicketSpace(st.S.Cfg, key) == "" {
		return ""
	}
	return key
}

// place is the file ws's envs are kept in, and the folder below which its folders are made one at a
// time (the ticket's space, never made again once gone), "" for the config dir's, made whole.
func (st *Store) place(ws string) (file, base string) {
	if key := st.keyOf(ws); key != "" {
		space := spaces.TicketSpace(st.S.Cfg, key)
		return filepath.Join(space, st.S.Cfg.EffectiveSpaceDocsFolder(), envsFolder, envsFile), space
	}
	return filepath.Join(configDir(st.S.Cfg), configDirOf, textx.Slugify(filepath.Base(ws))+"-"+pathHash(ws)+".json"), ""
}

func configDir(cfg *configpkg.Config) string { return filepath.Dir(cfg.Path) }

// pathHash tells apart the files of workspaces of the same name.
func pathHash(path string) string {
	h := uint32(2166136261)
	for i := 0; i < len(path); i++ {
		h = (h ^ uint32(path[i])) * 16777619
	}
	return fmt.Sprintf("%08x", h)
}

// read is ws's envs; a file missing holds none, and one another workspace wrote (two paths of one
// hash) is taken as none.
func (st *Store) read(ws string) (View, error) {
	file, _ := st.place(ws)
	v := View{Workspace: ws, Key: st.keyOf(ws), File: file, Envs: []Env{}}
	data, err := os.ReadFile(file)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return v, nil
	case err != nil:
		return v, fmt.Errorf("cannot read %s: %w", file, err)
	case len(data) > maxFileSize:
		return v, fmt.Errorf("%s is more than %d bytes", file, maxFileSize)
	}
	var f envsFileData
	if err := json.Unmarshal(data, &f); err != nil {
		return v, fmt.Errorf("cannot read %s: %w", file, err)
	}
	if f.Workspace != "" && f.Workspace != ws && v.Key == "" {
		return v, nil
	}
	for _, e := range f.Envs {
		if NameRe.MatchString(e.Name) {
			v.Envs = append(v.Envs, e)
		}
	}
	return v, nil
}

// write keeps envs as ws's, removing the file once it holds none.
func (st *Store) write(ws string, envs []Env) error {
	file, base := st.place(ws)
	if len(envs) == 0 {
		if err := os.Remove(file); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	if base != "" {
		if err := mkdirIn(base, filepath.Dir(file)); err != nil {
			return err
		}
	} else if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(envsFileData{Workspace: ws, Envs: envs}, "", "  ")
	if err != nil {
		return err
	}
	return fsx.WriteFileAtomic(file, append(data, '\n'))
}

// mkdirIn makes dir, a folder below base, and those between them, each by os.Mkdir, so that base
// itself, a ticket's space that `<tool> clean` removed meanwhile, is never made again.
func mkdirIn(base, dir string) error {
	rel, err := filepath.Rel(base, dir)
	if err != nil || rel == "." || !filepath.IsLocal(rel) {
		return fmt.Errorf("%s is not below %s", dir, base)
	}
	at := base
	for part := range strings.SplitSeq(rel, string(filepath.Separator)) {
		at = filepath.Join(at, part)
		if err := os.Mkdir(at, 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
			return err
		}
	}
	return nil
}

// set applies p to ws's env of its name, making it when it is new.
func (st *Store) set(ws string, p Patch) (View, Env, int, error) {
	if !NameRe.MatchString(p.Name) {
		return View{}, Env{}, http.StatusBadRequest, fmt.Errorf("bad name %q: lower-case letters, digits and dashes, starting with a letter, at most 32", p.Name)
	}
	if p.Author != "" && !NameRe.MatchString(p.Author) {
		return View{}, Env{}, http.StatusBadRequest, fmt.Errorf("bad author %q: lower-case letters, digits and dashes, starting with a letter, at most 32", p.Author)
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	v, err := st.read(ws)
	if err != nil {
		return View{}, Env{}, http.StatusInternalServerError, err
	}
	now := st.Now().UTC().Truncate(time.Second)
	i := slices.IndexFunc(v.Envs, func(e Env) bool { return e.Name == p.Name })
	cur := Env{Name: p.Name, Created: now}
	if i >= 0 {
		cur = v.Envs[i]
	} else if len(v.Envs) >= MaxEnvs {
		return View{}, Env{}, http.StatusConflict, fmt.Errorf("the workspace has %d envs already, the most it keeps: remove one first", MaxEnvs)
	}
	next, err := Apply(cur, p)
	if err != nil {
		return View{}, Env{}, http.StatusBadRequest, err
	}
	next.Updated = now
	if i >= 0 {
		v.Envs[i] = next
	} else {
		v.Envs = append(v.Envs, next)
	}
	if err := st.write(ws, v.Envs); err != nil {
		return View{}, Env{}, http.StatusInternalServerError, fmt.Errorf("cannot keep the env: %w", err)
	}
	return v, next, 0, nil
}

// remove removes ws's env named name, or every env with all; removed are the names it removed.
func (st *Store) remove(ws, name string, all bool) (View, []string, int, error) {
	st.mu.Lock()
	defer st.mu.Unlock()
	v, err := st.read(ws)
	if err != nil {
		return View{}, nil, http.StatusInternalServerError, err
	}
	removed := []string{}
	v.Envs = slices.DeleteFunc(v.Envs, func(e Env) bool {
		if all || e.Name == name {
			removed = append(removed, e.Name)
			return true
		}
		return false
	})
	if len(removed) == 0 && !all {
		return View{}, nil, http.StatusNotFound, fmt.Errorf("the workspace has no env %q", name)
	}
	if err := st.write(ws, v.Envs); err != nil {
		return View{}, nil, http.StatusInternalServerError, fmt.Errorf("cannot remove the env: %w", err)
	}
	return v, removed, 0, nil
}

// Apply is cur changed by p, checked whole.
func Apply(cur Env, p Patch) (Env, error) {
	for _, c := range p.Clear {
		if !slices.Contains(clearable, c) {
			return cur, fmt.Errorf("cannot clear %q: give one of %s", c, strings.Join(clearable, ", "))
		}
	}
	next := cur
	if p.Replace {
		next = Env{Name: cur.Name, Created: cur.Created}
	}
	for _, c := range p.Clear {
		clearField(&next, c)
	}
	set := func(dst *string, v *string) {
		if v != nil {
			*dst = strings.TrimSpace(*v)
		}
	}
	set(&next.Kind, p.Kind)
	set(&next.Title, p.Title)
	set(&next.Status, p.Status)
	set(&next.Tone, p.Tone)
	set(&next.URL, p.URL)
	set(&next.Expires, p.Expires)
	set(&next.Note, p.Note)
	set(&next.CredsFile, p.CredsFile)
	next.Links = upsert(next.Links, p.Links, func(l Link) string { return l.Label }, func(l Link) bool { return l.URL == "" })
	next.Fields = upsert(next.Fields, p.Fields, func(f Field) string { return f.Label }, func(f Field) bool { return f.Value == "" })
	next.Commands = upsert(next.Commands, p.Commands, func(c Command) string { return c.Label }, func(c Command) bool { return c.Cmd == "" })
	next.Deployed = upsert(next.Deployed, p.Deployed, func(d Deploy) string { return d.App }, func(d Deploy) bool { return d.Commit == "" && d.Ref == "" && d.At == "" })
	if p.Author != "" {
		next.Author = p.Author
	}
	return next, Check(next)
}

func clearField(e *Env, field string) {
	switch field {
	case "kind":
		e.Kind = ""
	case "title":
		e.Title = ""
	case "status":
		e.Status = ""
	case "tone":
		e.Tone = ""
	case "url":
		e.URL = ""
	case "expires":
		e.Expires = ""
	case "note":
		e.Note = ""
	case "links":
		e.Links = nil
	case "fields":
		e.Fields = nil
	case "commands":
		e.Commands = nil
	case "deployed":
		e.Deployed = nil
	case "creds":
		e.CredsFile = ""
	}
}

// upsert is cur with each item of add in place of cur's item of its key, at the end when cur has
// none; an item gone (its value empty) removes cur's.
func upsert[T any](cur, add []T, key func(T) string, gone func(T) bool) []T {
	out := slices.Clone(cur)
	for _, a := range add {
		k := strings.TrimSpace(key(a))
		i := slices.IndexFunc(out, func(c T) bool { return strings.TrimSpace(key(c)) == k })
		switch {
		case gone(a) && i >= 0:
			out = slices.Delete(out, i, i+1)
		case gone(a):
		case i >= 0:
			out[i] = a
		default:
			out = append(out, a)
		}
	}
	return out
}

// Check says what is wrong with e, nil when nothing is.
func Check(e Env) error {
	var errs []error
	bad := func(format string, a ...any) { errs = append(errs, fmt.Errorf(format, a...)) }
	text := func(what, v string, max int) {
		switch {
		case !utf8.ValidString(v):
			bad("%s is not UTF-8", what)
		case len(v) > max:
			bad("%s is %d bytes, more than %d", what, len(v), max)
		case strings.ContainsRune(v, 0):
			bad("%s holds a NUL", what)
		}
	}
	line := func(what, v string, max int) {
		text(what, v, max)
		if strings.ContainsAny(v, "\r\n") || textx.HasControlChar(v) {
			bad("%s is not one line", what)
		}
	}
	link := func(what, v string) {
		line(what, v, maxURL)
		if u, err := url.Parse(v); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			bad("%s %q is not an http or https URL", what, v)
		}
	}
	label := func(what, v string) {
		line(what, v, maxShort)
		if strings.TrimSpace(v) == "" {
			bad("%s is empty", what)
		}
	}
	when := func(what, v string) {
		if _, err := time.Parse(time.RFC3339, v); err != nil {
			bad("%s %q is not an RFC 3339 time, such as 2026-12-04T15:00:00Z", what, v)
		}
	}
	if e.Kind != "" && !NameRe.MatchString(e.Kind) {
		bad("bad kind %q: lower-case letters, digits and dashes, starting with a letter, at most 32", e.Kind)
	}
	line("title", e.Title, maxShort)
	line("status", e.Status, maxShort)
	if e.Tone != "" && !slices.Contains(tones, e.Tone) {
		bad("bad tone %q: give one of %s", e.Tone, strings.Join(tones, ", "))
	}
	if e.URL != "" {
		link("url", e.URL)
	}
	if e.Expires != "" {
		when("expires", e.Expires)
	}
	text("note", e.Note, maxNote)
	if e.CredsFile != "" {
		line("credsFile", e.CredsFile, maxPath)
		if !filepath.IsAbs(e.CredsFile) || filepath.Clean(e.CredsFile) != e.CredsFile {
			bad("credsFile %q is not a clean absolute path", e.CredsFile)
		}
	}
	for what, n := range map[string]int{"links": len(e.Links), "fields": len(e.Fields), "commands": len(e.Commands), "deploys": len(e.Deployed)} {
		if n > maxItems {
			bad("%d %s, more than %d", n, what, maxItems)
		}
	}
	for _, l := range e.Links {
		label("a link's label", l.Label)
		link("link "+l.Label, l.URL)
	}
	for _, f := range e.Fields {
		label("a field's label", f.Label)
		line("field "+f.Label, f.Value, maxShort)
		if secretRe.MatchString(f.Label) {
			bad("field %q names a secret: an env keeps none; add a command that prints it instead", f.Label)
		}
	}
	for _, c := range e.Commands {
		label("a command's label", c.Label)
		line("command "+c.Label, c.Cmd, maxCommand)
	}
	for _, d := range e.Deployed {
		if !NameRe.MatchString(d.App) {
			bad("bad app %q: lower-case letters, digits and dashes, starting with a letter, at most 32", d.App)
		}
		line("deploy "+d.App+"'s commit", d.Commit, maxShort)
		line("deploy "+d.App+"'s ref", d.Ref, maxShort)
		if d.At != "" {
			when("deploy "+d.App+"'s time", d.At)
		}
	}
	return errors.Join(errs...)
}
