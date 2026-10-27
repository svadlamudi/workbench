//go:build darwin || linux

package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	_ "image/gif" // image.DecodeConfig reads the width and height of the types registered: not WebP's
	_ "image/jpeg"
	_ "image/png"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// Attachments are the images pasted or dropped into the workbench (web/attach.js): into a chat of the
// Agent tab or the walkthrough, which sends their paths with the question; into a terminal, which
// gets the path pasted; into a note or a dialog's field, which gets it as Markdown, ![image](<path>).
// They are kept in docs_dir, which the ticket sessions and the board's and the workspaces' agents read
// (agentDirs), as <docs_dir>/attachments/<YYYY-MM-DD>/<name>, name the first attachHashLen hex digits
// of the image's sha256 and its type's extension: the same bytes are the same file. docs_dir may lie
// in a git checkout, so the folder keeps a .gitignore of its own (attachIgnore) that keeps the images
// out of git but for a git add -f; nothing deletes them. The images of a ticket's review, the
// annotated copies and the stills of its comments on QA captures (reviewmedia.go), are kept with its
// other docs instead while it has a space, in <space>/<docs folder>/attachments/<YYYY-MM-DD>/<name>
// (spaceAttachmentsDir), which `ticket clean` removes with the space; a ticket without one keeps them
// in docs_dir's.
//   - POST /api/attachments[?key=KEY]: the image as the body, at most attachMaxSize bytes (413
//     beyond), its type sniffed from its first bytes, PNG, JPEG, GIF or WebP (415 for anything else,
//     SVG and HEIC among them), kept for the review of ticket KEY when one is named (400 for a key of
//     no ticket): {path, url, name, type, size, width?, height?}, path absolute, for agents and
//     terminals, url showing it.
//   - GET /api/attachments/<day>/<name> serves an image of docs_dir's, and GET
//     /api/attachments/<KEY>/<day>/<name> one of ticket KEY's space, which the browser may keep for
//     good: its name is its content's.
//
// The routes exist where the agent and the terminals do, on a server with a config file; elsewhere
// POST /api/attachments answers 403 saying why (attachmentsOff).

const (
	attachMaxSize   = 20 << 20 // of an image kept
	attachHashLen   = 32       // hex digits of the sha256 naming a kept image
	attachSniffLen  = 512      // the first bytes http.DetectContentType reads
	attachURLPrefix = "/api/attachments/"
	// attachmentsFolder holds the images kept, in docs_dir and in a ticket space's docs folder.
	attachmentsFolder = "attachments"
	// attachIgnore is the attachments folder's .gitignore, which keeps everything in the folder out of
	// git, itself included.
	attachIgnore = "*\n"
)

var (
	// attachTypes are the types of the images kept, as http.DetectContentType sniffs them, with the
	// extension each is kept with.
	attachTypes = map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}
	// attachDayRe is a day's folder, and attachNameRe a kept image's name, as the routes take them.
	attachDayRe  = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	attachNameRe = regexp.MustCompile(fmt.Sprintf(`^[0-9a-f]{%d}\.(png|jpe?g|gif|webp)$`, attachHashLen))

	errAttachType = errors.New("only PNG, JPEG, GIF and WebP images can be attached; SVG, HEIC and other types cannot")
	errNotKept    = errors.New("not an image kept in the attachments folder")
)

// attachment is a kept image as POST /api/attachments answers it: its absolute path, for agents and
// terminals; the URL showing it; its name, type and size; and its width and height in pixels where
// the stdlib reads them (not WebP's).
type attachment struct {
	Path   string `json:"path"`
	URL    string `json:"url"`
	Name   string `json:"name"`
	Type   string `json:"type"`
	Size   int64  `json:"size"`
	Width  int    `json:"width,omitempty"`
	Height int    `json:"height,omitempty"`
}

func init() {
	routeRegistrars = append(routeRegistrars, registerAttachments)
}

// attachmentsOn reports whether the server keeps attachments: where the agent and the terminals are,
// which the images go to, on a server with a config file, so that a bare server writes in no
// docs_dir.
func attachmentsOn(s *server) bool { return s.terminalsAllowed() && s.cfg.path != "" }

func registerAttachments(s *server, mux *http.ServeMux) {
	if !attachmentsOn(s) {
		off := attachmentsOff(s)
		mux.HandleFunc("POST /api/attachments", func(w http.ResponseWriter, r *http.Request) { httpErr(w, http.StatusForbidden, off) })
		return
	}
	(&attachments{cfg: s.cfg, now: time.Now}).register(mux)
}

func (at *attachments) register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/attachments", at.handle(at.handleUpload))
	mux.HandleFunc("GET "+attachURLPrefix+"{day}/{name}", at.handle(at.handleGet))
	mux.HandleFunc("GET "+attachURLPrefix+"{key}/{day}/{name}", at.handle(at.handleGetOfTicket))
}

// attachmentsOff says why a server keeps no attachments, as POST /api/attachments answers there,
// rather than leave the request to GET /'s 405.
func attachmentsOff(s *server) error {
	if !s.terminalsAllowed() {
		return errors.New("this server keeps no images: they need a loopback listen, or allow_remote_terminals")
	}
	return errors.New("this server keeps no images: they need a server started with a config file")
}

// attachments serves a server's attachments.
type attachments struct {
	cfg *config
	now func() time.Time
}

// handle refuses cross-origin requests itself too: another site's page must not keep files here.
func (at *attachments) handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := termCrossOrigin.Check(r); err != nil {
			httpErr(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

// handleUpload keeps the image of the request's body, whatever type its Content-Type names, for the
// review of the ticket its key names, if any (keepAttachment).
func (at *attachments) handleUpload(w http.ResponseWriter, r *http.Request) {
	key := r.URL.Query().Get("key")
	if key != "" && !artifactKey(key) {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key))
		return
	}
	tooLarge := fmt.Errorf("an image may have at most %d MiB", attachMaxSize>>20)
	if r.ContentLength > attachMaxSize {
		httpErr(w, http.StatusRequestEntityTooLarge, tooLarge)
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, attachMaxSize))
	var overLimit *http.MaxBytesError
	switch {
	case errors.As(err, &overLimit):
		httpErr(w, http.StatusRequestEntityTooLarge, tooLarge)
		return
	case err != nil:
		httpErr(w, http.StatusBadRequest, fmt.Errorf("cannot read the image: %w", err))
		return
	case len(data) == 0:
		httpErr(w, http.StatusBadRequest, errors.New("the body must be the image's bytes"))
		return
	}
	a, err := keepAttachment(at.cfg, key, data, at.now())
	switch {
	case errors.Is(err, errAttachType):
		httpErr(w, http.StatusUnsupportedMediaType, err)
	case err != nil:
		httpErr(w, http.StatusInternalServerError, fmt.Errorf("cannot keep the image: %w", err))
	default:
		writeJSON(w, a)
	}
}

// handleGet serves an image of docs_dir's attachments folder (serve).
func (at *attachments) handleGet(w http.ResponseWriter, r *http.Request) {
	at.serve(w, r, attachmentsHome{dir: attachmentsDir(at.cfg)})
}

// handleGetOfTicket serves an image of the attachments folder of a ticket's space (serve); 404 for a
// key of no ticket, and for a ticket whose space keeps none (spaceAttachmentsDir).
func (at *attachments) handleGetOfTicket(w http.ResponseWriter, r *http.Request) {
	key := r.PathValue("key")
	dir := spaceAttachmentsDir(at.cfg, key)
	if dir == "" {
		httpErr(w, http.StatusNotFound, errNotKept)
		return
	}
	at.serve(w, r, attachmentsHome{dir: dir, key: key})
}

// serve serves the image home keeps as the request's day and name, as the type of its name, never
// sniffed, sandboxed as /api/raw's images are, and lets the browser keep it; 404 for a day or a name
// the folder never keeps, and for a file not where its name says once symlinks are resolved.
func (at *attachments) serve(w http.ResponseWriter, r *http.Request, home attachmentsHome) {
	path, _, err := home.file(r.PathValue("day"), r.PathValue("name"))
	if err != nil {
		httpErr(w, http.StatusNotFound, err)
		return
	}
	f, err := os.Open(path)
	if err != nil {
		httpErr(w, http.StatusNotFound, errNotKept)
		return
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		httpErr(w, http.StatusNotFound, errNotKept)
		return
	}
	h := w.Header()
	h.Set("Content-Type", rawTypes[filepath.Ext(path)])
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "private, max-age=31536000, immutable")
	h.Add("Content-Security-Policy", "sandbox")
	http.ServeContent(w, r, "", fi.ModTime(), f)
}

// keepAttachment keeps an image where the images of key's review go (attachmentsHomeOf), docs_dir's
// attachments folder for key "", in the folder of now's day, named by its sha256 and written through a
// temporary file; unless a day's folder holds those bytes already, whose file it answers. docs_dir's
// folder gets its .gitignore first (ignoreAttachments), and a space's docs folder is made as
// newDocsDir makes it. The image's type is sniffed from its first bytes (errAttachType for one not
// kept), and docs_dir is made when the image goes there (makeDocsDir).
func keepAttachment(cfg *config, key string, data []byte, now time.Time) (attachment, error) {
	typ, ok := attachSniff(data)
	if !ok {
		return attachment{}, errAttachType
	}
	home := attachmentsHomeOf(cfg, key)
	if home.key == "" {
		if _, err := makeDocsDir(cfg); err != nil {
			return attachment{}, err
		}
	} else if err := os.Mkdir(filepath.Dir(home.dir), 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
		return attachment{}, err
	}
	sum := sha256.Sum256(data)
	name := hex.EncodeToString(sum[:])[:attachHashLen] + attachTypes[typ]
	root, day := home.dir, now.Format(time.DateOnly)
	kept, found := attachDayOf(root, name, int64(len(data)))
	if found {
		day = kept
	}
	if err := os.MkdirAll(filepath.Join(root, day), 0o700); err != nil {
		return attachment{}, err
	}
	if home.key == "" {
		if err := ignoreAttachments(root); err != nil {
			return attachment{}, err
		}
	}
	if !found {
		if _, err := replaceFile(filepath.Join(root, day, name), data, 0o600, func() error { return nil }); err != nil {
			return attachment{}, err
		}
	}
	a := attachment{Path: filepath.Join(root, day, name), URL: home.url(day, name), Name: name, Type: typ, Size: int64(len(data))}
	if c, _, err := image.DecodeConfig(bytes.NewReader(data)); err == nil {
		a.Width, a.Height = c.Width, c.Height
	}
	return a, nil
}

// ignoreAttachments gives the attachments folder its .gitignore, attachIgnore, unless it has one: the
// folder may lie in a git checkout, where a git add -A or a git add of docs_dir would take every image
// pasted otherwise, screenshots of whatever was on the screen. A .gitignore there already is left
// as it is. A space's folder needs none: the space is no git checkout (ticketSpace).
func ignoreAttachments(root string) error {
	path := filepath.Join(root, ".gitignore")
	if _, err := os.Lstat(path); !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	_, err := replaceFile(path, []byte(attachIgnore), 0o600, func() error { return nil })
	return err
}

// attachSniff is the type of an image kept, sniffed from its first bytes as browsers sniff them:
// one of attachTypes, else ok is false.
func attachSniff(data []byte) (string, bool) {
	typ := http.DetectContentType(data)
	_, ok := attachTypes[typ]
	return typ, ok
}

// attachDayOf is the first day whose folder keeps name, a regular file of size bytes.
func attachDayOf(root, name string, size int64) (string, bool) {
	days, _ := os.ReadDir(root)
	for _, d := range days {
		if !d.IsDir() || !attachDayRe.MatchString(d.Name()) {
			continue
		}
		if fi, err := os.Lstat(filepath.Join(root, d.Name(), name)); err == nil && fi.Mode().IsRegular() && fi.Size() == size {
			return d.Name(), true
		}
	}
	return "", false
}

// attachmentsDir is docs_dir's folder the images are kept in.
func attachmentsDir(cfg *config) string { return filepath.Join(cfg.docsDir(), attachmentsFolder) }

// attachmentsHome is a folder images are kept in: docs_dir's, key "", or that of ticket key's space.
type attachmentsHome struct {
	dir string
	key string
}

// attachmentsHomeOf is where the images of key's review go: its space's attachments folder while it
// has one (spaceAttachmentsDir), else, as for key "", docs_dir's.
func attachmentsHomeOf(cfg *config, key string) attachmentsHome {
	if dir := spaceAttachmentsDir(cfg, key); dir != "" {
		return attachmentsHome{dir: dir, key: key}
	}
	return attachmentsHome{dir: attachmentsDir(cfg)}
}

// url is where the routes serve the image the home's day folder keeps as name: GET
// /api/attachments/<day>/<name> for docs_dir's, GET /api/attachments/<KEY>/<day>/<name> for a space's.
func (h attachmentsHome) url(day, name string) string {
	if h.key == "" {
		return attachURLPrefix + day + "/" + name
	}
	return attachURLPrefix + h.key + "/" + day + "/" + name
}

// file finds the image the home's day folder keeps as name: a regular file in the home once symlinks
// are resolved, there as day/name too. It returns the resolved path; an error says why there is none.
func (h attachmentsHome) file(day, name string) (string, fs.FileInfo, error) {
	if !attachDayRe.MatchString(day) || !attachNameRe.MatchString(name) {
		return "", nil, errNotKept
	}
	root, err := filepath.EvalSymlinks(h.dir)
	if err != nil {
		return "", nil, errNotKept
	}
	want := filepath.Join(root, day, name)
	if path, err := filepath.EvalSymlinks(want); err != nil || path != want {
		return "", nil, errNotKept
	}
	fi, err := os.Stat(want)
	if err != nil || !fi.Mode().IsRegular() {
		return "", nil, errNotKept
	}
	return want, fi, nil
}

// of checks that path, absolute and clean, is an image the home keeps: the home's folder (as it is
// named, or with its symlinks resolved) then a day's folder and a name as the routes take them, a
// regular file there once symlinks are resolved. It answers the image with its path as the home names
// it, its URL, the type of its name and its size.
func (h attachmentsHome) of(path string) (attachment, error) {
	rel, ok := strings.CutPrefix(path, h.dir+string(filepath.Separator))
	if !ok {
		if real, err := filepath.EvalSymlinks(h.dir); err == nil {
			rel, ok = strings.CutPrefix(path, real+string(filepath.Separator))
		}
	}
	day, name, two := strings.Cut(rel, string(filepath.Separator))
	if !ok || !two {
		return attachment{}, errNotKept
	}
	_, fi, err := h.file(day, name)
	if err != nil {
		return attachment{}, err
	}
	return attachment{Path: filepath.Join(h.dir, day, name), URL: h.url(day, name), Name: name, Type: rawTypes[filepath.Ext(name)], Size: fi.Size()}, nil
}

// attachmentOf checks that path, which a client names, is an image kept in docs_dir's attachments
// folder, or in that of ticket key's space (attachmentsHome.of), never another ticket's.
func attachmentOf(cfg *config, key, path string) (attachment, error) {
	if !filepath.IsAbs(path) {
		return attachment{}, errNotKept
	}
	path = filepath.Clean(path)
	homes := []attachmentsHome{{dir: attachmentsDir(cfg)}}
	if dir := spaceAttachmentsDir(cfg, key); dir != "" {
		homes = append(homes, attachmentsHome{dir: dir, key: key})
	}
	for _, h := range homes {
		if a, err := h.of(path); err == nil {
			return a, nil
		}
	}
	return attachment{}, errNotKept
}
