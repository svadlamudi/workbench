//go:build darwin || linux

package review

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/terminal"
)

// Attachments are the images pasted or dropped into the workbench (web/attach.js): into a chat of the
// Agent tab or the walkthrough, which sends their paths with the question; into a terminal, which
// gets the path pasted; into a note or a dialog's field, which gets it as Markdown, ![image](<path>).
// They are kept in docs_dir, which the ticket sessions and the board's and the workspaces' agents read
// (agentDirs), as <docs_dir>/attachments/<YYYY-MM-DD>/<name>, name the first AttachHashLen hex digits
// of the image's sha256 and its type's extension: the same bytes are the same file. docs_dir may lie
// in a git checkout, so the folder keeps a .gitignore of its own (attachIgnore) that keeps the images
// out of git but for a git add -f; nothing deletes them. The images of a ticket's review, the
// annotated copies and the stills of its comments on QA captures (reviewmedia.go), are kept with its
// other docs instead while it has a space, in <space>/<docs folder>/attachments/<YYYY-MM-DD>/<name>
// (SpaceAttachmentsDir), which `ticket clean` removes with the space; a ticket without one keeps them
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
	attachMaxSize = 20 << 20 // of an image kept
	// attachIgnore is the attachments folder's .gitignore, which keeps everything in the folder out of
	// git, itself included.
	attachIgnore = "*\n"
)

var ()

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, RegisterAttachments)
}

// AttachmentsOn reports whether the server keeps attachments: where the agent and the terminals are,
// which the images go to, on a server with a config file, so that a bare server writes in no
// docs_dir.
func AttachmentsOn(s *serverpkg.Server) bool { return s.TerminalsAllowed() && s.Cfg.Path != "" }

func RegisterAttachments(s *serverpkg.Server, mux *http.ServeMux) {
	if !AttachmentsOn(s) {
		off := attachmentsOff(s)
		mux.HandleFunc("POST /api/attachments", func(w http.ResponseWriter, r *http.Request) { httpx.HTTPErr(w, http.StatusForbidden, off) })
		return
	}
	(&attachments{cfg: s.Cfg, now: time.Now}).register(mux)
}

func (at *attachments) register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/attachments", at.handle(at.handleUpload))
	mux.HandleFunc("GET "+spaces.AttachURLPrefix+"{day}/{name}", at.handle(at.handleGet))
	mux.HandleFunc("GET "+spaces.AttachURLPrefix+"{key}/{day}/{name}", at.handle(at.handleGetOfTicket))
}

// attachmentsOff says why a server keeps no attachments, as POST /api/attachments answers there,
// rather than leave the request to GET /'s 405.
func attachmentsOff(s *serverpkg.Server) error {
	if !s.TerminalsAllowed() {
		return errors.New("this server keeps no images: they need a loopback listen, or allow_remote_terminals")
	}
	return errors.New("this server keeps no images: they need a server started with a config file")
}

// attachments serves a server's attachments.
type attachments struct {
	cfg *configpkg.Config
	now func() time.Time
}

// handle refuses cross-origin requests itself too: another site's page must not keep files here.
func (at *attachments) handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := terminal.TermCrossOrigin.Check(r); err != nil {
			httpx.HTTPErr(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

// handleUpload keeps the image of the request's body, whatever type its Content-Type names, for the
// review of the ticket its key names, if any (keepAttachment).
func (at *attachments) handleUpload(w http.ResponseWriter, r *http.Request) {
	key := r.URL.Query().Get("key")
	if key != "" && !spaces.ArtifactKey(key) {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key))
		return
	}
	tooLarge := fmt.Errorf("an image may have at most %d MiB", attachMaxSize>>20)
	if r.ContentLength > attachMaxSize {
		httpx.HTTPErr(w, http.StatusRequestEntityTooLarge, tooLarge)
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, attachMaxSize))
	var overLimit *http.MaxBytesError
	switch {
	case errors.As(err, &overLimit):
		httpx.HTTPErr(w, http.StatusRequestEntityTooLarge, tooLarge)
		return
	case err != nil:
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("cannot read the image: %w", err))
		return
	case len(data) == 0:
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("the body must be the image's bytes"))
		return
	}
	a, err := keepAttachment(at.cfg, key, data, at.now())
	switch {
	case errors.Is(err, httpx.ErrAttachType):
		httpx.HTTPErr(w, http.StatusUnsupportedMediaType, err)
	case err != nil:
		httpx.HTTPErr(w, http.StatusInternalServerError, fmt.Errorf("cannot keep the image: %w", err))
	default:
		httpx.WriteJSON(w, a)
	}
}

// handleGet serves an image of docs_dir's attachments folder (serve).
func (at *attachments) handleGet(w http.ResponseWriter, r *http.Request) {
	at.serve(w, r, spaces.AttachmentsHome{Dir: spaces.AttachmentsDir(at.cfg)})
}

// handleGetOfTicket serves an image of the attachments folder of a ticket's space (serve); 404 for a
// key of no ticket, and for a ticket whose space keeps none (SpaceAttachmentsDir).
func (at *attachments) handleGetOfTicket(w http.ResponseWriter, r *http.Request) {
	key := r.PathValue("key")
	dir := spaces.SpaceAttachmentsDir(at.cfg, key)
	if dir == "" {
		httpx.HTTPErr(w, http.StatusNotFound, spaces.ErrNotKept)
		return
	}
	at.serve(w, r, spaces.AttachmentsHome{Dir: dir, Key: key})
}

// serve serves the image home keeps as the request's day and name, as the type of its name, never
// sniffed, sandboxed as /api/raw's images are, and lets the browser keep it; 404 for a day or a name
// the folder never keeps, and for a file not where its name says once symlinks are resolved.
func (at *attachments) serve(w http.ResponseWriter, r *http.Request, home spaces.AttachmentsHome) {
	path, _, err := home.File(r.PathValue("day"), r.PathValue("name"))
	if err != nil {
		httpx.HTTPErr(w, http.StatusNotFound, err)
		return
	}
	f, err := os.Open(path)
	if err != nil {
		httpx.HTTPErr(w, http.StatusNotFound, spaces.ErrNotKept)
		return
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		httpx.HTTPErr(w, http.StatusNotFound, spaces.ErrNotKept)
		return
	}
	h := w.Header()
	h.Set("Content-Type", spaces.RawTypes[filepath.Ext(path)])
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "private, max-age=31536000, immutable")
	h.Add("Content-Security-Policy", "sandbox")
	http.ServeContent(w, r, "", fi.ModTime(), f)
}

// keepAttachment keeps an image where the images of key's review go (attachmentsHomeOf), docs_dir's
// attachments folder for key "", in the folder of now's day, named by its sha256 and written through a
// temporary file; unless a day's folder holds those bytes already, whose file it answers. docs_dir's
// folder gets its .gitignore first (ignoreAttachments), and a space's docs folder is made as
// NewDocsDir makes it. The image's type is sniffed from its first bytes (ErrAttachType for one not
// kept), and docs_dir is made when the image goes there (MakeDocsDir).
func keepAttachment(cfg *configpkg.Config, key string, data []byte, now time.Time) (spaces.Attachment, error) {
	typ, ok := httpx.AttachSniff(data)
	if !ok {
		return spaces.Attachment{}, httpx.ErrAttachType
	}
	home := attachmentsHomeOf(cfg, key)
	if home.Key == "" {
		if _, err := spaces.MakeDocsDir(cfg); err != nil {
			return spaces.Attachment{}, err
		}
	} else if err := os.Mkdir(filepath.Dir(home.Dir), 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
		return spaces.Attachment{}, err
	}
	sum := sha256.Sum256(data)
	name := hex.EncodeToString(sum[:])[:httpx.AttachHashLen] + httpx.AttachTypes[typ]
	root, day := home.Dir, now.Format(time.DateOnly)
	kept, found := attachDayOf(root, name, int64(len(data)))
	if found {
		day = kept
	}
	if err := os.MkdirAll(filepath.Join(root, day), 0o700); err != nil {
		return spaces.Attachment{}, err
	}
	if home.Key == "" {
		if err := ignoreAttachments(root); err != nil {
			return spaces.Attachment{}, err
		}
	}
	if !found {
		if _, err := serverpkg.ReplaceFile(filepath.Join(root, day, name), data, 0o600, func() error { return nil }); err != nil {
			return spaces.Attachment{}, err
		}
	}
	a := spaces.Attachment{Path: filepath.Join(root, day, name), URL: home.URL(day, name), Name: name, Type: typ, Size: int64(len(data))}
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
	_, err := serverpkg.ReplaceFile(path, []byte(attachIgnore), 0o600, func() error { return nil })
	return err
}

// attachDayOf is the first day whose folder keeps name, a regular file of size bytes.
func attachDayOf(root, name string, size int64) (string, bool) {
	days, _ := os.ReadDir(root)
	for _, d := range days {
		if !d.IsDir() || !spaces.AttachDayRe.MatchString(d.Name()) {
			continue
		}
		if fi, err := os.Lstat(filepath.Join(root, d.Name(), name)); err == nil && fi.Mode().IsRegular() && fi.Size() == size {
			return d.Name(), true
		}
	}
	return "", false
}

// attachmentsHomeOf is where the images of key's review go: its space's attachments folder while it
// has one (SpaceAttachmentsDir), else, as for key "", docs_dir's.
func attachmentsHomeOf(cfg *configpkg.Config, key string) spaces.AttachmentsHome {
	if dir := spaces.SpaceAttachmentsDir(cfg, key); dir != "" {
		return spaces.AttachmentsHome{Dir: dir, Key: key}
	}
	return spaces.AttachmentsHome{Dir: spaces.AttachmentsDir(cfg)}
}
