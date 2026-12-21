//go:build darwin || linux

package review

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"io/fs"
	"log/slog"
	"maps"
	"math"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/keys"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/terminal"
)

// The artifact routes show a ticket's QA captures for the Artifacts tab: the screenshots and
// recordings a ticket's session saves as <key-lowercase>_<phase>_<state>.<ext> in its space's
// <space>/<docs folder>/qa (ticketdocs.go), or, for a ticket without a space or captured before they
// moved there, in the folders of artifact_dirs (the temp directory, /tmp, unless set), beside its QA
// reports, <KEY>-qa-<N>.md in its space's docs folder or in docs_dir.
//   - GET /api/artifacts?key=KEY lists them: {key, folders, spaceFolder, unreadable, artifacts, more,
//     skipped, reports, feedback, handoff}, folders the folders read, in order: the space's captures
//     folder (spaceFolder, "" for a ticket without a space), then artifact_dirs. A capture is a
//     regular file of the folders named for the key (ArtifactName: its key in lower case and _, or for
//     a Jira key of a project of letters only the proj123_ of older tickets too) of one of the types
//     of artifactTypes, within its cap, its first bytes of its type, and in a folder anyone may write
//     in, as /tmp, Workbench's user's (othersFile); the first folder holding a name hides the later
//     ones'. The newest maxArtifacts are listed, each {name, path, url, thumbs, type, kind, size,
//     modified, width?, height?}, and skipped says why a name of the key's that looks like media is
//     left out. reports are the ticket's QA reports, the latest run first, feedback its review
//     feedback files without their Markdown, the latest round first, and handoff its hand-off, read as
//     GET /api/tickets/docs reads them. The answer's ETag is its body's: a poll of a listing unchanged
//     gets a 304.
//   - GET /api/artifacts/file?key=KEY&name=NAME[&v=V][&thumb=240|480|960] serves one: from the first
//     folder whose entries hold that very name, opened without following a symlink or waiting on a
//     FIFO, a regular file within its type's cap, none of another user's in a folder anyone may write
//     in, whose first bytes are of its type (415 otherwise), as its type, sandboxed and for this
//     origin alone. A browser keeps it for good when v is the file's version, <mtime ns>-<size>, as
//     the listing's url names it. thumb is a JPEG over white whose longest edge is at most that, of a
//     PNG, a JPEG or a GIF's first frame, kept in <cache>/workbench/thumbs.
//
// The routes exist where the attachments are kept (AttachmentsOn), which the comments on captures
// keep their annotated copies with (reviewmedia.go); elsewhere GET /api/artifacts answers 403 saying
// why (artifactsOff). Nothing in the folders is ever written, moved or deleted, and a space's docs
// folder or qa that is a link is not read (unreadable says so); `workbench captures`, which the
// user runs, moves captures into the spaces (capturescmd.go).

const (
	maxArtifacts        = 1000               // captures a listing names, the newest
	maxArtifactsSkipped = 50                 // names a listing says it leaves out
	maxArtifactReports  = jira.MaxTicketDocs // QA reports a listing reads, the latest runs
	maxArtifactFeedback = 50                 // feedback files a listing names
	maxArtifactEntries  = 20000              // entries of a folder looked at
	maxArtifactName     = 200                // bytes of a capture's name
	maxImageCapture     = 64 << 20           // the largest image shown, a GIF among them
	maxVideoCapture     = 2 << 30            // the largest video
	maxSummedCapture    = 64 << 20           // the largest capture whose bytes a comment's sum hashes
	artifactSniffLen    = 64                 // the first bytes a capture's type is told by
	artifactFolderTTL   = 2 * time.Second    // how long the file route goes by a folder's entries as read
	artifactMemoSize    = 5000               // sniffs, and sums, kept
	maxDecodes          = 2                  // images decoded at once
	artifactFileRoute   = "/api/artifacts/file"
	thumbQuality        = 82
	thumbHashLen        = 32 // hex digits of the sha256 naming a thumbnail
	maxThumbFiles       = 4000
	maxThumbBytes       = 256 << 20
	thumbsKept          = 3000      // thumbnails a pruning keeps, the newest,
	thumbsKeptBytes     = 192 << 20 // and the bytes they may hold
	thumbPruneEvery     = time.Minute
)

// What Workbench decodes of an image, for a thumbnail or an annotated copy (drawable).
const (
	maxArtifactPixels = 100_000_000           // its pixels,
	maxArtifactSide   = 32768                 // its pixels on a side,
	maxDecodedBytes   = 4 * maxArtifactPixels // and the bytes it takes decoded: those of the largest image of 8-bit RGBA
)

// A capture's kind.
const (
	kindImage     = "image"
	kindAnimation = "animation"
	kindVideo     = "video"
)

// Why a listing leaves out a name of the key's that looks like media (artifactSkipped.Why).
const (
	skipType     = "type"     // an image or video type the routes do not show (otherMediaTypes)
	skipContent  = "content"  // bytes not of its extension's type
	skipLink     = "link"     // a symbolic link
	skipNotFile  = "not-file" // a directory, FIFO, socket or device
	skipLarge    = "large"    // over its type's cap
	skipName     = "name"     // characters no capture's name holds, or too many bytes
	skipShadowed = "shadowed" // an earlier folder holds that name
	skipOwner    = "owner"    // another user's file, in a folder anyone may write in (othersFile)
)

// artifactType is a type of capture the routes show, by the extension its name ends in.
type artifactType struct {
	mime   string // its Content-Type
	kind   string
	label  string                                // as a feedback file names it
	what   string                                // as an error names it
	max    int64                                 // the largest file of it shown
	starts func(head []byte) bool                // whether a file's first bytes are of it
	config func(io.Reader) (image.Config, error) // an image's width and height; nil where the stdlib reads none
	decode func(io.Reader) (image.Image, error)  // the image, a GIF's first frame; likewise
	orient func(io.ReaderAt) int                 // how its EXIF says to turn it to show it (orient.go); nil for a type shown as stored
}

// needsStill reports whether a comment's spot on a capture of the type lies on a still the page draws
// of the frame it shows, as the stdlib decodes no such frame: a GIF's, a video's, a WebP image's.
func (t artifactType) needsStill() bool { return t.kind != kindImage || t.decode == nil }

var (
	jpegCapture = artifactType{mime: "image/jpeg", kind: kindImage, label: "JPEG", what: "a JPEG image", max: maxImageCapture,
		starts: startsWith("\xff\xd8\xff"), config: jpeg.DecodeConfig, decode: jpeg.Decode, orient: jpegOrientation}
	// artifactTypes are the types of the captures shown, by their extension in lower case.
	artifactTypes = map[string]artifactType{
		".png": {mime: "image/png", kind: kindImage, label: "PNG", what: "a PNG image", max: maxImageCapture,
			starts: startsWith("\x89PNG\r\n\x1a\n"), config: png.DecodeConfig, decode: png.Decode},
		".jpg":  jpegCapture,
		".jpeg": jpegCapture,
		".gif": {mime: "image/gif", kind: kindAnimation, label: "GIF", what: "a GIF image", max: maxImageCapture,
			starts: startsWith("GIF87a", "GIF89a"), config: gif.DecodeConfig, decode: gif.Decode},
		".webp": {mime: "image/webp", kind: kindImage, label: "WebP", what: "a WebP image", max: maxImageCapture, starts: isWebP},
		".mp4":  {mime: "video/mp4", kind: kindVideo, label: "MP4", what: "an MP4 video", max: maxVideoCapture, starts: isMP4},
		".webm": {mime: "video/webm", kind: kindVideo, label: "WebM", what: "a WebM video", max: maxVideoCapture, starts: isWebM},
	}
	// otherMediaTypes are the extensions of the images and videos the routes do not show, whose names
	// a listing says it leaves out: SVG, which runs script, never shows.
	otherMediaTypes = map[string]bool{".svg": true, ".svgz": true, ".heic": true, ".heif": true, ".avif": true, ".bmp": true, ".tif": true,
		".tiff": true, ".mov": true, ".m4v": true, ".avi": true, ".mkv": true}
	// artifactNameRe is a capture's name: a directory entry's own, which holds no separator.
	artifactNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)
	// lettersKeyRe is a Jira key of a project of letters only, whose older captures dropped its hyphen.
	lettersKeyRe = regexp.MustCompile(`^[A-Z]+-[0-9]+$`)
	// thumbEdges are the longest edges a thumbnail is made at, by the thumb a request names; 0, for
	// none, serves the capture itself.
	thumbEdges  = map[string]int{"": 0, "240": 240, "480": 480, "960": 960}
	thumbNameRe = regexp.MustCompile(fmt.Sprintf(`^[0-9a-f]{%d}\.jpg$`, thumbHashLen))

	errNotRegular = errors.New("not a regular file within its type's cap")
	errOthersFile = errors.New("another user's file, in a folder anyone may write in")

	// serverUID is the user Workbench runs as, whose files alone are captures in a folder anyone may
	// write in: a variable, so that tests take their own files for another user's.
	serverUID = os.Geteuid
)

// startsWith tells a type's first bytes by the magic numbers that start them.
func startsWith(magics ...string) func([]byte) bool {
	return func(head []byte) bool {
		return slices.ContainsFunc(magics, func(m string) bool { return bytes.HasPrefix(head, []byte(m)) })
	}
}

func isWebP(head []byte) bool {
	return len(head) >= 12 && string(head[:4]) == "RIFF" && string(head[8:12]) == "WEBP"
}

func isMP4(head []byte) bool { return len(head) >= 8 && string(head[4:8]) == "ftyp" }

// isWebM tells a WebM video from the other Matroska files by the doc type its EBML header names.
func isWebM(head []byte) bool {
	return bytes.HasPrefix(head, []byte("\x1a\x45\xdf\xa3")) && bytes.Contains(head, []byte("webm"))
}

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerArtifacts)
}

// registerArtifacts adds the artifact routes where the attachments are kept; elsewhere GET
// /api/artifacts says why there are none, rather than leave the request to GET /.
func registerArtifacts(s *serverpkg.Server, mux *http.ServeMux) {
	if !AttachmentsOn(s) {
		off := artifactsOff(s)
		mux.HandleFunc("GET /api/artifacts", func(w http.ResponseWriter, r *http.Request) { httpx.HTTPErr(w, http.StatusForbidden, off) })
		return
	}
	ar := &artifacts{cfg: s.Cfg, thumbs: thumbsDir(os.Getenv)}
	mux.HandleFunc("GET /api/artifacts", ar.handle(ar.handleList))
	mux.HandleFunc("GET "+artifactFileRoute, ar.handle(ar.handleFile))
}

// artifactsOff says why a server shows no QA captures, as attachmentsOff says why it keeps no images.
func artifactsOff(s *serverpkg.Server) error {
	if !s.TerminalsAllowed() {
		return errors.New("this server shows no QA captures: they need a loopback listen, or allow_remote_terminals")
	}
	return errors.New("this server shows no QA captures: they need a server started with a config file")
}

// artifacts serves a server's artifact routes.
type artifacts struct {
	cfg    *configpkg.Config
	thumbs string // where the thumbnails are kept (thumbsDir)
}

// handle refuses cross-origin requests itself too, as the attachment routes do.
func (ar *artifacts) handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := terminal.TermCrossOrigin.Check(r); err != nil {
			httpx.HTTPErr(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

// ---- names

// artifactPrefixes start the names of key's captures, in lower case: its key and _, and for a Jira key
// of a project of letters only, its key without the hyphen and _, as older tickets named them
// (proj123_). AB1-2's would be ab12_, which is AB-12's.
func artifactPrefixes(key string) []string {
	prefixes := []string{strings.ToLower(key) + "_"}
	if lettersKeyRe.MatchString(key) {
		prefixes = append(prefixes, strings.ToLower(strings.ReplaceAll(key, "-", ""))+"_")
	}
	return prefixes
}

// namedFor reports whether a name starts as one of prefixes, in any case.
func namedFor(name string, prefixes []string) bool {
	lower := strings.ToLower(name)
	return slices.ContainsFunc(prefixes, func(p string) bool { return strings.HasPrefix(lower, p) })
}

// ArtifactName is the type of a capture of key named name, ok false for a name no capture of key has:
// at most maxArtifactName bytes of artifactNameRe, named for the key, ending in an extension of
// artifactTypes.
func ArtifactName(key, name string) (t artifactType, ok bool) {
	if len(name) > maxArtifactName || !artifactNameRe.MatchString(name) || !namedFor(name, artifactPrefixes(key)) {
		return artifactType{}, false
	}
	t, ok = artifactTypes[strings.ToLower(filepath.Ext(name))]
	return t, ok
}

// captureVersion is a version of a capture, as a listing's url names it and the file route's ETag
// says it: <mtime ns>-<size>.
func captureVersion(size int64, mod time.Time) string {
	return strconv.FormatInt(mod.UnixNano(), 10) + "-" + strconv.FormatInt(size, 10)
}

// ---- what is kept of the folders

// artifactMemo keeps what the artifact routes and the reviews read of the captures, for every server
// of the process: each folder's entries, which the file route goes by for artifactFolderTTL, and each
// version of a capture's sniff and sum, by its path, size and mtime, so that a poll reads no file that
// did not change.
type artifactMemo struct {
	mu      sync.Mutex
	folders map[string]folderRead
	probes  map[captureStamp]captureProbe
	sums    map[captureStamp]string
	pruned  time.Time // when the thumbnails were pruned last
}

// folderRead is the names a read of a folder found, and when; never changed once made.
type folderRead struct {
	at    time.Time
	names map[string]bool
}

// captureStamp tells a version of a capture apart: its path, size and mtime.
type captureStamp struct {
	path  string
	size  int64
	mtime int64
}

// captureProbe is what a listing reads of a capture's bytes: whether its first ones are of its type,
// an image's width and height as it shows (turned as a JPEG's EXIF says) where the stdlib reads them,
// and whether it gets thumbnails, an image Workbench decodes (drawable).
type captureProbe struct {
	ok            bool
	width, height int
	thumbs        bool
}

var (
	captureMemo = &artifactMemo{folders: map[string]folderRead{}, probes: map[captureStamp]captureProbe{}, sums: map[captureStamp]string{}}
	// decodeTurns lets maxDecodes images be decoded at once, for the thumbnails and the annotated copies.
	decodeTurns = make(chan struct{}, maxDecodes)
)

// readFolder reads a folder's entries, the first maxArtifactEntries, sorted by name, and keeps their
// names for the file route. A folder missing has none.
func (m *artifactMemo) readFolder(dir string) ([]fs.DirEntry, map[string]bool, error) {
	ents, err := readEntries(dir, maxArtifactEntries)
	names := make(map[string]bool, len(ents))
	for _, e := range ents {
		names[e.Name()] = true
	}
	now := time.Now()
	m.mu.Lock()
	defer m.mu.Unlock()
	maps.DeleteFunc(m.folders, func(_ string, f folderRead) bool { return now.Sub(f.at) >= artifactFolderTTL })
	m.folders[dir] = folderRead{at: now, names: names}
	return ents, names, err
}

// names are a folder's entries' names: as read within artifactFolderTTL unless fresh, else read now.
func (m *artifactMemo) names(dir string, fresh bool) map[string]bool {
	m.mu.Lock()
	f, ok := m.folders[dir]
	m.mu.Unlock()
	if ok && !fresh && time.Since(f.at) < artifactFolderTTL {
		return f.names
	}
	_, names, _ := m.readFolder(dir)
	return names
}

// readEntries reads a folder's first n entries, sorted by name; a folder missing has none.
func readEntries(dir string, n int) ([]fs.DirEntry, error) {
	f, err := os.Open(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	ents, err := f.ReadDir(n)
	if errors.Is(err, io.EOF) {
		err = nil
	}
	slices.SortFunc(ents, func(a, b fs.DirEntry) int { return strings.Compare(a.Name(), b.Name()) })
	return ents, err
}

// probe reads a capture's first bytes and, for an image the stdlib reads, its width and height as it
// shows and whether it is one Workbench decodes, unless that version of it was read before.
func (m *artifactMemo) probe(path string, fi fs.FileInfo, t artifactType) captureProbe {
	stamp := captureStamp{path, fi.Size(), fi.ModTime().UnixNano()}
	m.mu.Lock()
	p, ok := m.probes[stamp]
	m.mu.Unlock()
	if ok {
		return p
	}
	f, _, err := openCapture(path, t)
	if err != nil {
		return captureProbe{}
	}
	defer f.Close()
	if p.ok = sniffs(f, t); p.ok {
		if c, err := imageConfig(f, t); err == nil {
			p.width, p.height = shownSize(c.Width, c.Height, orientationOf(f, t))
			p.thumbs = drawable(c) == nil
		}
	}
	m.mu.Lock()
	keepBounded(m.probes, stamp, p)
	m.mu.Unlock()
	return p
}

// keepBounded sets m[k] to v, deleting other entries first until m holds fewer than artifactMemoSize.
func keepBounded[K comparable, V any](m map[K]V, k K, v V) {
	for old := range m {
		if len(m) < artifactMemoSize {
			break
		}
		delete(m, old)
	}
	m[k] = v
}

// pruneDue reports whether the thumbnails are due a pruning, thumbPruneEvery after the last.
func (m *artifactMemo) pruneDue() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if now := time.Now(); now.Sub(m.pruned) >= thumbPruneEvery {
		m.pruned = now
		return true
	}
	return false
}

// ---- a capture

// capture is a capture found for a request, open as the file route serves it.
type capture struct {
	f    *os.File
	name string
	path string // its folder as captureDirs names it, then its name
	typ  artifactType
	size int64
	mod  time.Time
}

func (c *capture) version() string { return captureVersion(c.size, c.mod) }

// openCapture opens a capture as the file route serves one: never through a symlink, nor waiting on a
// FIFO, a regular file within its type's cap, and none of another user's in a folder anyone may write
// in (othersFile).
func openCapture(path string, t artifactType) (*os.File, fs.FileInfo, error) {
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, nil, err
	}
	fi, err := f.Stat()
	if err == nil && (!fi.Mode().IsRegular() || fi.Size() > t.max) {
		err = errNotRegular
	}
	if err == nil && othersFile(fi) && openFolder(filepath.Dir(path)) {
		err = errOthersFile
	}
	if err != nil {
		f.Close()
		return nil, nil, err
	}
	return f, fi, nil
}

// openFolder reports whether anyone may make files in the folder dir, as in /tmp, where a file named for
// a ticket may be another user's, put there to pass for its capture.
func openFolder(dir string) bool {
	fi, err := os.Stat(dir)
	return err == nil && fi.Mode().Perm()&0o002 != 0
}

// othersFile reports whether a user other than Workbench's (serverUID) owns the file fi.
func othersFile(fi fs.FileInfo) bool {
	st, ok := fi.Sys().(*syscall.Stat_t)
	return !ok || int(st.Uid) != serverUID()
}

// capturePath is where key's capture named name is: in the first of its folders (captureDirs: its
// space's, then artifact_dirs) whose entries hold that very name, as read within artifactFolderTTL or,
// when none holds it so, read now (byte equality, so no case folding or normalising of the file
// system widens a match); "" when none holds it.
func capturePath(cfg *configpkg.Config, key, name string) string {
	dirs, _, _ := spaces.CaptureDirs(cfg, key)
	for _, fresh := range []bool{false, true} {
		if at := slices.IndexFunc(dirs, func(dir string) bool { return captureMemo.names(dir, fresh)[name] }); at >= 0 {
			return filepath.Join(dirs[at], name)
		}
	}
	return ""
}

// findArtifact finds key's capture named name, as the file route serves it and a comment is left on
// it: where capturePath finds it, opened by openCapture, its first bytes of its type. The caller
// closes its file. It answers the status code of its error: 404 for no capture, 415 for bytes of
// another type.
func findArtifact(cfg *configpkg.Config, key, name string) (*capture, int, error) {
	notOne := fmt.Errorf("not a capture of %s", key)
	t, ok := ArtifactName(key, name)
	if !ok {
		return nil, http.StatusNotFound, notOne
	}
	path := capturePath(cfg, key, name)
	if path == "" {
		return nil, http.StatusNotFound, notOne
	}
	f, fi, err := openCapture(path, t)
	if err != nil {
		return nil, http.StatusNotFound, notOne
	}
	if !sniffs(f, t) {
		f.Close()
		return nil, http.StatusUnsupportedMediaType, fmt.Errorf("its bytes are not %s", t.what)
	}
	return &capture{f: f, name: name, path: path, typ: t, size: fi.Size(), mod: fi.ModTime()}, 0, nil
}

// sniffs reports whether an open capture's first bytes are of its type.
func sniffs(f *os.File, t artifactType) bool {
	head := make([]byte, artifactSniffLen)
	n, err := f.ReadAt(head, 0)
	return (err == nil || errors.Is(err, io.EOF)) && t.starts(head[:n])
}

// imageConfig reads an open image's width and height; an error for a type the stdlib does not read.
func imageConfig(f *os.File, t artifactType) (image.Config, error) {
	if t.config == nil {
		return image.Config{}, errors.ErrUnsupported
	}
	return t.config(bufio.NewReader(io.NewSectionReader(f, 0, math.MaxInt64)))
}

// decodeImage decodes an open image, a GIF's first frame; an error for a type the stdlib does not
// decode.
func decodeImage(f *os.File, t artifactType) (image.Image, error) {
	if t.decode == nil {
		return nil, errors.ErrUnsupported
	}
	return t.decode(bufio.NewReader(io.NewSectionReader(f, 0, math.MaxInt64)))
}

// orientationOf is how an open image's EXIF says to turn it to show it: orientNormal but for a JPEG
// that says otherwise.
func orientationOf(f *os.File, t artifactType) int {
	if t.orient == nil {
		return orientNormal
	}
	return t.orient(f)
}

// drawable checks that an image whose header is c is one Workbench decodes, for a thumbnail or an
// annotated copy: maxArtifactSide pixels on a side, maxArtifactPixels and maxDecodedBytes decoded at
// most, an image of 16-bit colour taking twice the bytes of one of 8-bit. Its error says which it is
// past.
func drawable(c image.Config) error {
	w, h := c.Width, c.Height
	pixels := int64(w) * int64(h)
	switch {
	case w <= 0 || h <= 0:
		return errors.New("it has no pixels")
	case max(w, h) > maxArtifactSide:
		return fmt.Errorf("it is %d×%d, more than %d pixels on a side", w, h, maxArtifactSide)
	case pixels > maxArtifactPixels:
		return fmt.Errorf("it is %d×%d, more than %d megapixels", w, h, maxArtifactPixels/1_000_000)
	case pixels*pixelBytes(c.ColorModel) > maxDecodedBytes:
		return fmt.Errorf("it is %d×%d at %d bytes a pixel, more than %d MB decoded", w, h, pixelBytes(c.ColorModel), maxDecodedBytes/1_000_000)
	}
	return nil
}

// pixelBytes is how many bytes the stdlib's decoders keep a pixel of a colour model in: a paletted or
// gray image's 1, a YCbCr JPEG's 3 at most, RGBA's 4, and 16-bit colour's 8, as any other model is
// counted.
func pixelBytes(m color.Model) int64 {
	if _, paletted := m.(color.Palette); paletted {
		return 1
	}
	switch m {
	case color.GrayModel, color.AlphaModel:
		return 1
	case color.Gray16Model, color.Alpha16Model:
		return 2
	case color.YCbCrModel:
		return 3
	case color.RGBAModel, color.NRGBAModel, color.CMYKModel:
		return 4
	}
	return 8
}

// decodeTurn waits for a turn to decode an image, while ctx lasts; release gives it back.
func decodeTurn(ctx context.Context) (release func(), err error) {
	select {
	case decodeTurns <- struct{}{}:
		return func() { <-decodeTurns }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// sum is the capture's sum, which tells whether its bytes changed: "sha256:<hex>" of them, or, for one
// over maxSummedCapture, "stat:<size>:<mtime ns>"; kept by its version, so that no poll hashes a
// version twice.
func (c *capture) sum() (string, error) {
	if c.size > maxSummedCapture {
		return fmt.Sprintf("stat:%d:%d", c.size, c.mod.UnixNano()), nil
	}
	stamp := captureStamp{c.path, c.size, c.mod.UnixNano()}
	captureMemo.mu.Lock()
	sum, ok := captureMemo.sums[stamp]
	captureMemo.mu.Unlock()
	if ok {
		return sum, nil
	}
	h := sha256.New()
	if _, err := io.Copy(h, io.NewSectionReader(c.f, 0, c.size)); err != nil {
		return "", err
	}
	sum = "sha256:" + hex.EncodeToString(h.Sum(nil))
	captureMemo.mu.Lock()
	keepBounded(captureMemo.sums, stamp, sum)
	captureMemo.mu.Unlock()
	return sum, nil
}

// ---- the listing

// artifactList is GET /api/artifacts' answer.
type artifactList struct {
	Key         string             `json:"key"`
	Folders     []string           `json:"folders"`     // the folders read, in order (captureDirs)
	SpaceFolder string             `json:"spaceFolder"` // the first of them, the space's <space>/<docs folder>/qa; "" for a ticket without a space, or one refused (unreadable)
	Unreadable  []string           `json:"unreadable"`  // "<folder>: <error>" for a folder there but not read
	Artifacts   []artifactEntry    `json:"artifacts"`   // newest first, then by name
	More        bool               `json:"more"`        // more than maxArtifacts were found, the oldest left out
	Skipped     []artifactSkipped  `json:"skipped"`     // by folder, then by name
	Reports     []spaces.TicketDoc `json:"reports"`     // the QA reports, the latest run first
	Feedback    []feedbackFile     `json:"feedback"`    // the review feedback files, the latest round first
	Handoff     *spaces.TicketDoc  `json:"handoff"`
	Runs        []qaRun            `json:"runs"` // a QA run per report, as Reports orders them (qaRunOf)
}

// artifactEntry is a capture as a listing names it.
type artifactEntry struct {
	Name     string `json:"name"`
	Path     string `json:"path"` // its folder as the listing's folders name it, then its name: the file the agent opens
	URL      string `json:"url"`  // the file route's, naming its version
	Thumbs   bool   `json:"thumbs"`
	Type     string `json:"type"`
	Kind     string `json:"kind"`
	Size     int64  `json:"size"`
	Modified string `json:"modified"`
	Width    int    `json:"width,omitempty"` // where the stdlib reads them: neither a WebP image's nor a video's
	Height   int    `json:"height,omitempty"`

	mtime time.Time
}

// artifactSkipped is a name of the key's that looks like media and is not listed, and why.
type artifactSkipped struct {
	Name   string `json:"name"`
	Folder string `json:"folder"`
	Why    string `json:"why"`
}

// feedbackFile is a review feedback file as a listing names it: its time tells the review rounds of a
// ticket without QA reports apart.
type feedbackFile struct {
	Name     string `json:"name"`
	Round    int    `json:"round"`
	Modified string `json:"modified"`
}

// handleList is GET /api/artifacts?key=KEY. It writes its JSON itself, WriteJSON's no-store leaving
// the browser nothing to revalidate: its ETag is the first 16 hex digits of the body's sha256, and a
// request naming it in If-None-Match gets a 304.
func (ar *artifacts) handleList(w http.ResponseWriter, r *http.Request) {
	key := r.FormValue("key")
	if !spaces.ArtifactKey(key) {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key))
		return
	}
	body, err := json.Marshal(ar.list(key))
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	body = append(body, '\n')
	sum := sha256.Sum256(body)
	etag := `W/"` + hex.EncodeToString(sum[:8]) + `"`
	h := w.Header()
	h.Set("Cache-Control", "private, no-cache")
	h.Set("ETag", etag)
	if etagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	h.Set("Content-Type", "application/json")
	_, _ = w.Write(body)
}

// etagMatches reports whether an If-None-Match header names etag, compared weakly.
func etagMatches(header, etag string) bool {
	for tag := range strings.SplitSeq(header, ",") {
		if tag = strings.TrimSpace(tag); tag == "*" || strings.TrimPrefix(tag, "W/") == strings.TrimPrefix(etag, "W/") {
			return true
		}
	}
	return false
}

// list lists key's captures in its folders (captureDirs), and its QA reports, feedback files and
// hand-off.
func (ar *artifacts) list(key string) artifactList {
	out := artifactList{Key: key, Unreadable: []string{}, Artifacts: []artifactEntry{}, Skipped: []artifactSkipped{}}
	var refused string
	if out.Folders, out.SpaceFolder, refused = spaces.CaptureDirs(ar.cfg, key); refused != "" {
		out.Unreadable = append(out.Unreadable, refused+": "+spaces.ErrNotOwnFolder.Error())
	}
	prefixes, seen := artifactPrefixes(key), map[string]bool{}
	for _, dir := range out.Folders {
		ents, _, err := captureMemo.readFolder(dir)
		if err != nil {
			out.Unreadable = append(out.Unreadable, dir+": "+pathErrText(err))
		}
		open := openFolder(dir)
		for _, e := range ents {
			name := e.Name()
			ext := strings.ToLower(filepath.Ext(name))
			t, shown := artifactTypes[ext]
			if !namedFor(name, prefixes) || !shown && !otherMediaTypes[ext] {
				continue
			}
			var why string
			switch {
			case !shown:
				why = skipType
			case len(name) > maxArtifactName || !artifactNameRe.MatchString(name):
				why = skipName
			case seen[name]:
				why = skipShadowed
			default:
				seen[name] = true
				fi, err := e.Info()
				if err != nil {
					continue // gone since the folder was read
				}
				var a artifactEntry
				if a, why = captureEntry(key, dir, fi, t, open); why == "" {
					out.Artifacts = append(out.Artifacts, a)
					continue
				}
			}
			out.Skipped = append(out.Skipped, artifactSkipped{Name: name, Folder: dir, Why: why})
		}
	}
	slices.SortFunc(out.Artifacts, func(a, b artifactEntry) int { return cmp.Or(b.mtime.Compare(a.mtime), strings.Compare(a.Name, b.Name)) })
	if len(out.Artifacts) > maxArtifacts {
		out.Artifacts, out.More = out.Artifacts[:maxArtifacts], true
	}
	out.Skipped = out.Skipped[:min(len(out.Skipped), maxArtifactsSkipped)]
	out.Reports, out.Feedback, out.Handoff = artifactDocs(ar.cfg, key)
	out.Runs = make([]qaRun, 0, len(out.Reports))
	for _, r := range out.Reports {
		out.Runs = append(out.Runs, qaRunOf(r))
	}
	return out
}

// captureEntry is the listing's entry of a capture of key in dir, a folder anyone may write in when
// open (openFolder), as its lstat, fi, finds it, or why it is left out (see artifactList).
func captureEntry(key, dir string, fi fs.FileInfo, t artifactType, open bool) (artifactEntry, string) {
	switch {
	case fi.Mode()&fs.ModeSymlink != 0:
		return artifactEntry{}, skipLink
	case !fi.Mode().IsRegular():
		return artifactEntry{}, skipNotFile
	case open && othersFile(fi):
		return artifactEntry{}, skipOwner
	case fi.Size() > t.max:
		return artifactEntry{}, skipLarge
	}
	path := filepath.Join(dir, fi.Name())
	p := captureMemo.probe(path, fi, t)
	if !p.ok {
		return artifactEntry{}, skipContent
	}
	return artifactEntry{Name: fi.Name(), Path: path,
		URL:    artifactFileRoute + "?" + url.Values{"key": {key}, "name": {fi.Name()}, "v": {captureVersion(fi.Size(), fi.ModTime())}}.Encode(),
		Thumbs: p.thumbs, Type: t.mime, Kind: t.kind, Size: fi.Size(),
		Modified: fi.ModTime().UTC().Format(time.RFC3339Nano), Width: p.width, Height: p.height, mtime: fi.ModTime()}, ""
}

// pathErrText is why a path could not be read, without the path, which the caller names.
func pathErrText(err error) string {
	var pe *fs.PathError
	if errors.As(err, &pe) {
		return pe.Err.Error()
	}
	return err.Error()
}

// artifactDocs reads key's QA reports, the latest maxArtifactReports runs, and its hand-off from its
// docs folders (TicketDocDirs: its space's docs folder, then docs_dir, a name of both as the space has
// it), and names its review feedback files, the latest maxArtifactFeedback rounds, each classified as
// GET /api/tickets/docs classifies it (DocRole).
func artifactDocs(cfg *configpkg.Config, key string) (reports []spaces.TicketDoc, feedback []feedbackFile, handoff *spaces.TicketDoc) {
	longer := keys.LongerKeys(key, cfg.EffectiveDocsDir(), cfg.EffectiveTicketsDir(), cfg.EffectiveSpacesDir())
	type run struct {
		path string
		n    int
	}
	var runs []run
	reports, feedback = []spaces.TicketDoc{}, []feedbackFile{}
	for _, e := range spaces.DocEntries(spaces.TicketDocDirs(cfg, key)) {
		switch role, round := jira.DocRole(e.Name(), key, longer); role {
		case jira.DocQA:
			runs = append(runs, run{e.Path(), round})
		case jira.DocFeedback:
			if fi, err := e.Info(); err == nil {
				feedback = append(feedback, feedbackFile{Name: e.Name(), Round: round, Modified: fi.ModTime().UTC().Format(time.RFC3339Nano)})
			}
		case jira.DocHandoff:
			if doc, err := spaces.ReadTicketDoc(e.Path()); err == nil {
				handoff = &doc
			}
		}
	}
	slices.SortFunc(runs, func(a, b run) int { return cmp.Compare(b.n, a.n) })
	for _, r := range runs[:min(len(runs), maxArtifactReports)] {
		if doc, err := spaces.ReadTicketDoc(r.path); err == nil {
			doc.Round = r.n
			reports = append(reports, doc)
		}
	}
	slices.SortFunc(feedback, func(a, b feedbackFile) int { return cmp.Compare(b.Round, a.Round) })
	return reports, feedback[:min(len(feedback), maxArtifactFeedback)], handoff
}

// ---- the file route

// handleFile is GET /api/artifacts/file?key=KEY&name=NAME[&v=V][&thumb=SIZE]: the capture, or its
// thumbnail.
func (ar *artifacts) handleFile(w http.ResponseWriter, r *http.Request) {
	key := r.FormValue("key")
	if !spaces.ArtifactKey(key) {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key))
		return
	}
	c, code, err := findArtifact(ar.cfg, key, r.FormValue("name"))
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	defer c.f.Close()
	switch edge, ok := thumbEdges[r.FormValue("thumb")]; {
	case !ok:
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad thumb %q: 240, 480 or 960", r.FormValue("thumb")))
	case edge == 0:
		serveCapture(w, r, c, c.f, c.typ.mime, c.name, `"`+c.version()+`"`)
	default:
		ar.serveThumb(w, r, c, edge)
	}
}

// serveCapture serves content, a capture or its thumbnail, as ctype and named filename: sandboxed,
// never sniffed, for this origin alone, as http.ServeContent serves a file (ranges, HEAD and
// revalidation by etag); kept for good by a browser that asked for the version it has.
func serveCapture(w http.ResponseWriter, r *http.Request, c *capture, content io.ReadSeeker, ctype, filename, etag string) {
	h := w.Header()
	h.Set("Content-Type", ctype)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Add("Content-Security-Policy", "sandbox")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("Content-Disposition", mime.FormatMediaType("inline", map[string]string{"filename": filename}))
	h.Set("ETag", etag)
	if r.FormValue("v") == c.version() {
		h.Set("Cache-Control", "private, max-age=31536000, immutable")
	} else {
		h.Set("Cache-Control", "private, no-cache")
	}
	http.ServeContent(w, r, "", c.mod, content)
}

// serveThumb serves a capture's thumbnail at edge, from the cache folder, else made now: for a PNG, a
// JPEG or a GIF Workbench decodes (drawable), which its header says before anything is decoded.
func (ar *artifacts) serveThumb(w http.ResponseWriter, r *http.Request, c *capture, edge int) {
	if c.typ.config == nil {
		httpx.HTTPErr(w, http.StatusUnsupportedMediaType, errors.New("no thumbnail for this type"))
		return
	}
	cfg, err := imageConfig(c.f, c.typ)
	if err == nil {
		err = drawable(cfg)
	}
	if err != nil {
		httpx.HTTPErr(w, http.StatusUnsupportedMediaType, fmt.Errorf("no thumbnail of this capture: %w", err))
		return
	}
	path := filepath.Join(ar.thumbs, thumbName(c.path, c.size, c.mod, edge))
	data, err := os.ReadFile(path)
	if err != nil {
		var code int
		if data, code, err = ar.makeThumb(r.Context(), c, edge, path); err != nil {
			httpx.HTTPErr(w, code, err)
			return
		}
	}
	serveCapture(w, r, c, bytes.NewReader(data), "image/jpeg", c.name+".jpg", `"`+c.version()+"-t"+strconv.Itoa(edge)+`"`)
}

// makeThumb makes a capture's thumbnail at edge, a turn of decodeTurns taken while ctx lasts, and
// keeps it at path, through a temporary file; the cache folder is pruned after, once a minute at most.
// It answers the status code of its error.
func (ar *artifacts) makeThumb(ctx context.Context, c *capture, edge int, path string) ([]byte, int, error) {
	release, err := decodeTurn(ctx)
	if err != nil {
		return nil, http.StatusServiceUnavailable, err
	}
	defer release()
	if data, err := os.ReadFile(path); err == nil {
		return data, 0, nil // made while this one waited for its turn
	}
	img, err := decodeImage(c.f, c.typ)
	if err != nil {
		return nil, http.StatusUnsupportedMediaType, fmt.Errorf("cannot read the capture: %w", err)
	}
	data, err := thumbnail(img, edge, orientationOf(c.f, c.typ))
	if err != nil {
		return nil, http.StatusInternalServerError, err
	}
	if err := fsx.WriteFileAtomic(path, data); err != nil {
		slog.Warn("cannot keep a thumbnail", "path", path, "error", err)
	} else if captureMemo.pruneDue() {
		pruneThumbs(ar.thumbs, thumbsKept, thumbsKeptBytes, maxThumbFiles, maxThumbBytes)
	}
	return data, 0, nil
}

// thumbsDir is where the thumbnails are kept: thumbs beside the to-do lane's cache, under
// $XDG_CACHE_HOME or ~/.cache.
func thumbsDir(getenv func(string) string) string {
	return filepath.Join(filepath.Dir(configpkg.TodoCachePath(getenv)), "thumbs")
}

// thumbName names a version of a capture's thumbnail at edge in the cache folder: the first
// thumbHashLen hex digits of the sha256 of its path, size, mtime and edge.
func thumbName(path string, size int64, mod time.Time, edge int) string {
	sum := sha256.Sum256([]byte(strings.Join([]string{path, strconv.FormatInt(size, 10), strconv.FormatInt(mod.UnixNano(), 10), strconv.Itoa(edge)}, "\x00")))
	return hex.EncodeToString(sum[:])[:thumbHashLen] + ".jpg"
}

// pruneThumbs deletes the thumbnails of dir beyond its newest keep, and beyond keepBytes of them, once
// it holds more than maxFiles or maxBytes of them; its other files stay.
func pruneThumbs(dir string, keep int, keepBytes int64, maxFiles int, maxBytes int64) {
	type kept struct {
		path  string
		size  int64
		mtime time.Time
	}
	var files []kept
	var total int64
	ents, _ := os.ReadDir(dir)
	for _, e := range ents {
		if fi, err := e.Info(); err == nil && fi.Mode().IsRegular() && thumbNameRe.MatchString(e.Name()) {
			files = append(files, kept{filepath.Join(dir, e.Name()), fi.Size(), fi.ModTime()})
			total += fi.Size()
		}
	}
	if len(files) <= maxFiles && total <= maxBytes {
		return
	}
	slices.SortFunc(files, func(a, b kept) int { return cmp.Or(b.mtime.Compare(a.mtime), strings.Compare(a.path, b.path)) })
	var held int64
	for i, f := range files {
		if held += f.size; i >= keep || held > keepBytes {
			_ = os.Remove(f.path)
		}
	}
}

// ---- thumbnails

// thumbnail is img scaled down to fit edge pixels on its longest side, never enlarged, over white,
// turned as orientation o says to show it, as a JPEG: each pixel the average of the area of img it
// covers (boxScale).
func thumbnail(img image.Image, edge, o int) ([]byte, error) {
	b := img.Bounds()
	small := boxScale(img, fitWithin(b.Dx(), b.Dy(), edge))
	overWhite(small)
	var out bytes.Buffer
	err := jpeg.Encode(&out, oriented(small, o), &jpeg.Options{Quality: thumbQuality})
	return out.Bytes(), err
}

// fitWithin is a w×h image's size scaled down to fit edge on its longest side, a pixel each way at
// least; its own when it fits.
func fitWithin(w, h, edge int) image.Point {
	switch {
	case max(w, h) <= edge:
		return image.Pt(w, h)
	case w >= h:
		return image.Pt(edge, max(1, int(math.Round(float64(h)*float64(edge)/float64(w)))))
	}
	return image.Pt(max(1, int(math.Round(float64(w)*float64(edge)/float64(h)))), edge)
}

// boxSpan is the run of source pixels, first to last, that a pixel scaled down covers: the first and
// the last each its share of it, firstShare and lastShare, and each between them inner, 1/scale. The
// shares add up to 1.
type boxSpan struct {
	first, last                  int
	firstShare, lastShare, inner float64
}

// share is source pixel j's share of the pixel its span scales down to.
func (s boxSpan) share(j int) float64 {
	switch j {
	case s.first:
		return s.firstShare
	case s.last:
		return s.lastShare
	}
	return s.inner
}

// boxSpans are the spans of the m pixels n source pixels scale down to, n ≥ m: as many as there are
// pixels scaled down, whatever n is.
func boxSpans(n, m int) []boxSpan {
	spans := make([]boxSpan, m)
	scale := float64(n) / float64(m)
	for i := range spans {
		lo, hi := float64(i)*scale, float64(i+1)*scale
		first := int(lo)
		last := max(first, min(n-1, int(math.Ceil(hi))-1))
		spans[i] = boxSpan{first: first, last: last, inner: 1 / scale,
			firstShare: (math.Min(float64(first+1), hi) - lo) / scale, lastShare: (hi - math.Max(float64(last), lo)) / scale}
	}
	return spans
}

// boxScale scales src down to size, each pixel the average of the area of src it covers, its colour
// premultiplied as RGBA keeps it: an area-average box filter. It reads src a row at a time, drawn into
// RGBA, and so holds no copy of src but that row.
func boxScale(src image.Image, size image.Point) *image.RGBA {
	b := src.Bounds()
	dst := image.NewRGBA(image.Rectangle{Max: size})
	cols, rows := boxSpans(b.Dx(), size.X), boxSpans(b.Dy(), size.Y)
	row := image.NewRGBA(image.Rect(0, 0, b.Dx(), 1))
	acc, line := make([]float64, 4*size.X), make([]float64, 4*size.X)
	drawn := -1 // the row of src in row, which the next pixel scaled down may share
	for y, ys := range rows {
		clear(acc)
		for sy := ys.first; sy <= ys.last; sy++ {
			if sy != drawn {
				draw.Draw(row, row.Rect, src, image.Pt(b.Min.X, b.Min.Y+sy), draw.Src)
				drawn = sy
			}
			clear(line)
			for x, xs := range cols {
				for sx := xs.first; sx <= xs.last; sx++ {
					share := xs.share(sx)
					for i, v := range row.Pix[4*sx : 4*sx+4] {
						line[4*x+i] += float64(v) * share
					}
				}
			}
			share := ys.share(sy)
			for i, v := range line {
				acc[i] += v * share
			}
		}
		out := dst.Pix[y*dst.Stride:]
		for i, v := range acc {
			out[i] = uint8(min(255, math.Round(v)))
		}
	}
	return dst
}

// overWhite lays a premultiplied RGBA image over white, opaque.
func overWhite(img *image.RGBA) {
	for i := 0; i+3 < len(img.Pix); i += 4 {
		gap := 255 - img.Pix[i+3]
		img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = img.Pix[i]+gap, img.Pix[i+1]+gap, img.Pix[i+2]+gap, 255
	}
}

// ---- the QA runs

// qaRun is what a QA run's report tells of the run beyond its text: the env it ran on (its
// `Environment:` line), and while its criteria are not all checked yet, live: how far it is.
type qaRun struct {
	Run  int     `json:"run"`
	Name string  `json:"name"`
	Env  string  `json:"env"`
	Live *qaLive `json:"live,omitempty"`
}

// qaLive is a run whose report is partial: checked of total criteria have a verdict.
type qaLive struct {
	Run     int `json:"run"`
	Checked int `json:"checked"`
	Total   int `json:"total"`
}

var (
	qaEnvLine    = regexp.MustCompile(`(?im)^\s*(?:[-*]\s+)?\**(?:environment|qa env|env)\**\s*:\s*\**(.+?)\**\s*$`)
	qaVerdict    = regexp.MustCompile(`(?i)^\**(pass|fail|partial|unverified)\b`)
	qaDelimRow   = regexp.MustCompile(`^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$`)
	qaCriterion  = regexp.MustCompile(`^\**[A-Za-z][A-Za-z0-9]*-\d+`)
	verdictNames = []string{"verdict", "result", "status"}
)

// qaRunOf reads a QA report's run, env and, while it is partial, how many criteria it checked.
func qaRunOf(doc spaces.TicketDoc) qaRun {
	out := qaRun{Run: doc.Round, Name: doc.Name}
	if m := qaEnvLine.FindStringSubmatch(doc.Markdown); m != nil {
		out.Env = strings.Trim(strings.TrimSpace(m[1]), "`")
	}
	checked, total := criteriaChecked(doc.Markdown)
	if total > 0 && checked < total {
		out.Live = &qaLive{Run: doc.Round, Checked: checked, Total: total}
	}
	return out
}

func cellsOf(line string) []string {
	s := strings.TrimSpace(line)
	s = strings.TrimSuffix(strings.TrimPrefix(s, "|"), "|")
	cells := strings.Split(s, "|")
	for i := range cells {
		cells[i] = strings.TrimSpace(cells[i])
	}
	return cells
}

// criteriaChecked counts the rows of a report's criteria tables (an ID column and a verdict column)
// and those with a verdict.
func criteriaChecked(markdown string) (checked, total int) {
	lines := strings.Split(markdown, "\n")
	for i := 0; i+1 < len(lines); i++ {
		if !strings.Contains(lines[i], "|") || !qaDelimRow.MatchString(lines[i+1]) || !strings.Contains(lines[i+1], "-") {
			continue
		}
		head, id, verdict := cellsOf(lines[i]), -1, -1
		for k, h := range head {
			h = strings.ToLower(strings.Trim(h, "*_` "))
			if h == "id" {
				id = k
			}
			for _, v := range verdictNames {
				if h == v && verdict < 0 {
					verdict = k
				}
			}
		}
		j := i + 2
		for ; j < len(lines) && strings.Contains(lines[j], "|") && strings.TrimSpace(lines[j]) != ""; j++ {
			cells := cellsOf(lines[j])
			if id < 0 || verdict < 0 || id >= len(cells) || !qaCriterion.MatchString(cells[id]) {
				continue
			}
			total++
			if verdict < len(cells) && qaVerdict.MatchString(cells[verdict]) {
				checked++
			}
		}
		i = j - 1
	}
	return checked, total
}
