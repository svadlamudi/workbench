//go:build darwin || linux

package review

import (
	"bufio"
	"cmp"
	"context"
	"errors"
	"fmt"
	"image"
	"image/png"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/writes"
)

// Comments on QA captures (artifacts.go) are kept in a ticket workspace's review beside its comments
// on lines, as kind commentMedia: a spot, a box or a point, on a screenshot, or on the still of the
// frame of a GIF or a video, or of a WebP image, which the page draws and keeps through POST
// /api/attachments, as the stdlib decodes none of those. Each keeps where its capture was found, the
// sum of its bytes, and an annotated copy of the image its spot is on, the spot drawn (annotate.go),
// which the feedback file names for the agent to open. The copies and the stills are kept with the
// ticket's other docs, in its space's docs folder while it has a space, so that `ticket clean`
// removes them with the captures, else in docs_dir's attachments (attachments.go). A comment whose
// capture's bytes change, or which is gone, is outdated until they are back, its capture being the
// one its name finds now (captureNow): a capture moved to its space's captures, or taken again there,
// is it from then on. Rounds send them as they send comments on lines: a round of everything with
// those, a round of the screenshots and videos (scope media) alone or with the other kinds a round can
// mix (the code, the plan, the QA reports and the hand-off: reviewdocs.go), a round of repos or files
// never; an approval of everything resolves them.

// commentMedia is the kind of a comment on a QA capture (reviewMedia): a spot on a screenshot, or on
// a frame of a GIF or a video, rather than on lines of a file.
const commentMedia = "media"

// A spot's shape.
const (
	shapeBox   = "box"
	shapePoint = "point"
)

// Why a comment on a capture is outdated (reviewMedia.Gone).
const (
	captureChanged = "changed"
	captureMissing = "missing"
)

const (
	spotDigits    = 5      // decimals a spot's shares keep
	timeDigits    = 3      // decimals a time keeps
	spotSlack     = 1e-6   // how far past the image's edge a box may reach, as the page's sums round
	minBoxPixels  = 2      // a box's least width and height in the pixels of the image it is on
	maxMediaTime  = 86400  // seconds into a GIF or a video
	maxMediaFrame = 100000 // a GIF's frame, from 0
)

// The feedback file's words for comments on captures.
const (
	mediaCoverage = "the screenshots and videos" // what a round with scope media covers
	mediaOnlyLine = "The reviewer is still reviewing the code: change what these comments need, and say in the hand-off which files you changed."
	mediaIntro    = "These comments are on QA captures, not on lines of code. Each names the capture, the spot the reviewer marked in pixels from " +
		"its top left, and an annotated copy, the whole capture with that spot drawn in pink: open the annotated copy with Read. Change the code " +
		"each comment needs, capture that state's after evidence again under the same name on the redeployed build, and answer each comment " +
		"by capture name in the hand-off's Review round section."
	mediaOutdatedIntro = "The captures these comments were left on were taken again since, or are gone: each annotated copy shows what the " +
		"reviewer saw. Check whether each comment still applies."
)

var errCaptureChanged = errors.New("the capture changed since this comment: comment on it anew")

// reviewMedia is the capture a comment is on, the spot it marks, and the copy drawn of it. It is a
// value, which review.clone copies with the comment: Time and Frame are pointers only to tell 0 from
// none, set as the comment is made and never written through.
type reviewMedia struct {
	Key          string    `json:"key"`
	Name         string    `json:"name"`
	Path         string    `json:"path"` // where the capture was found, as the listing names it
	Type         string    `json:"type"`
	Size         int64     `json:"size"`
	Modified     time.Time `json:"modified"`
	Sum          string    `json:"sum"`   // "sha256:<hex>" of its bytes, or "stat:<size>:<mtime ns>" above maxSummedCapture
	Width        int       `json:"width"` // of the image the spot is on: the capture, or its still
	Height       int       `json:"height"`
	Shape        string    `json:"shape"` // shapeBox or shapePoint
	X            float64   `json:"x"`     // from the left, a share of Width
	Y            float64   `json:"y"`     // from the top, a share of Height
	W            float64   `json:"w,omitempty"`
	H            float64   `json:"h,omitempty"`
	Time         *float64  `json:"time,omitempty"`  // seconds into a GIF or a video
	Frame        *int      `json:"frame,omitempty"` // a GIF's frame, from 0
	Still        string    `json:"still,omitempty"` // the frame, or the WebP image, as the page drew it: an attachment
	Annotated    string    `json:"annotated"`       // the attachment with the spot drawn
	AnnotatedURL string    `json:"annotatedUrl"`
	Gone         string    `json:"gone,omitempty"` // why it is outdated: captureChanged or captureMissing
}

// mediaRequest is the media of a request making a comment on a capture, or moving its spot.
type mediaRequest struct {
	Key   string   `json:"key"`
	Name  string   `json:"name"`
	Shape string   `json:"shape"`
	X     float64  `json:"x"`
	Y     float64  `json:"y"`
	W     float64  `json:"w"`
	H     float64  `json:"h"`
	Time  *float64 `json:"time"`
	Frame *int     `json:"frame"`
	Still string   `json:"still"`
}

// IsMedia reports whether a comment is on a capture rather than on lines of a file.
func (c ReviewComment) IsMedia() bool { return c.Kind == commentMedia }

// ---- making and moving

// createMedia adds a draft comment on a capture, checked in the order reviews.go's routes give, its
// capture's sum taken and its annotated copy kept before rv.mu is.
func (rv *Reviews) createMedia(w http.ResponseWriter, r *http.Request, req ReviewRequest, ws string) {
	m, c, code, err := rv.mediaOf(ws, req.Media)
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	defer c.f.Close()
	body, err := commentBody(deref(req.Body))
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if m.Sum, err = c.sum(); err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, fmt.Errorf("cannot read the capture: %w", err))
		return
	}
	a, code, err := rv.annotatedCopy(r.Context(), c, m)
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	m.Annotated, m.AnnotatedURL = a.Path, a.URL
	now := rv.stamp()
	rv.add(w, ws, req.draftFields.newDraft(ReviewComment{Kind: commentMedia, Media: m, Body: body, Author: req.Author, Status: ReviewDraft, Created: now, Updated: now}))
}

// mediaOf checks a request's comment on a capture of ws's ticket: the ticket's capture found, and
// open, the spot placed and its frame, the still taken, the image the spot is on measured. It answers
// the status code of its error.
func (rv *Reviews) mediaOf(ws string, in *mediaRequest) (reviewMedia, *capture, int, error) {
	t, ticket, code, err := rv.TicketOf(ws)
	switch {
	case err != nil:
		return reviewMedia{}, nil, code, err
	case !ticket:
		return reviewMedia{}, nil, http.StatusBadRequest, fmt.Errorf("comments on captures go in a ticket's workspace: %s is none", ws)
	case in == nil:
		return reviewMedia{}, nil, http.StatusBadRequest, errors.New("a comment on a capture names it and its spot: media {key, name, shape, x, y, w, h}")
	case !spaces.ArtifactKey(in.Key):
		return reviewMedia{}, nil, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", in.Key)
	case in.Key != t.Key:
		return reviewMedia{}, nil, http.StatusBadRequest, fmt.Errorf("%s's captures cannot be commented on in %s's review", in.Key, t.Key)
	}
	c, code, err := findArtifact(rv.S.Cfg, in.Key, in.Name)
	if err != nil {
		return reviewMedia{}, nil, code, err
	}
	m := reviewMedia{Key: in.Key, Name: in.Name, Path: c.path, Type: c.typ.mime, Size: c.size, Modified: c.mod.UTC()}
	err = m.place(*in)
	if err == nil {
		err = m.frameOf(*in, c.typ)
	}
	if err == nil {
		err = m.takeStill(rv.S.Cfg, in.Still, c.typ)
	}
	if err == nil {
		err = m.measure(c)
	}
	if err != nil {
		c.f.Close()
		return reviewMedia{}, nil, http.StatusBadRequest, err
	}
	return m, c, 0, nil
}

// spot is a box or a point on an image, in shares of its width and height from its top left.
type spot struct {
	shape      string
	x, y, w, h float64
}

// spotOf checks the spot a request marks: a box, x, y, w and h finite, 0 ≤ x < 1, 0 ≤ y < 1, w and h
// above 0, reaching spotSlack past the image's edge at most, where it is cut; or a point, 0 ≤ x ≤ 1
// and 0 ≤ y ≤ 1, with no w or h. Accepted, it is rounded to spotDigits.
func spotOf(in mediaRequest) (spot, error) {
	finite := !slices.ContainsFunc([]float64{in.X, in.Y, in.W, in.H}, func(v float64) bool { return math.IsNaN(v) || math.IsInf(v, 0) })
	at := fmt.Sprintf("x %v, y %v, w %v, h %v", in.X, in.Y, in.W, in.H)
	switch in.Shape {
	case shapeBox:
		if !finite || in.X < 0 || in.X >= 1 || in.Y < 0 || in.Y >= 1 || in.W <= 0 || in.H <= 0 || in.X+in.W > 1+spotSlack || in.Y+in.H > 1+spotSlack {
			return spot{}, fmt.Errorf("bad box %s: x and y from 0 to under 1, w and h above 0, and x + w and y + h at most 1", at)
		}
		x, y := roundTo(in.X, spotDigits), roundTo(in.Y, spotDigits)
		return spot{shapeBox, x, y, min(roundTo(in.W, spotDigits), roundTo(1-x, spotDigits)), min(roundTo(in.H, spotDigits), roundTo(1-y, spotDigits))}, nil
	case shapePoint:
		if !finite || in.X < 0 || in.X > 1 || in.Y < 0 || in.Y > 1 || in.W != 0 || in.H != 0 {
			return spot{}, fmt.Errorf("bad point %s: x and y from 0 to 1, and no w or h", at)
		}
		return spot{shape: shapePoint, x: roundTo(in.X, spotDigits), y: roundTo(in.Y, spotDigits)}, nil
	}
	return spot{}, fmt.Errorf("bad shape %q: %s or %s", in.Shape, shapeBox, shapePoint)
}

// place puts a comment on the spot a request marks (spotOf).
func (m *reviewMedia) place(in mediaRequest) error {
	s, err := spotOf(in)
	if err == nil {
		m.Shape, m.X, m.Y, m.W, m.H = s.shape, s.x, s.y, s.w, s.h
	}
	return err
}

// frameOf takes the frame a request marks on a capture of type t: a time, seconds into a GIF or a
// video, finite and maxMediaTime at most, rounded to timeDigits; a frame of a GIF, maxMediaFrame at
// most.
func (m *reviewMedia) frameOf(in mediaRequest, t artifactType) error {
	switch {
	case in.Time != nil && t.kind == kindImage:
		return errors.New("a time goes with a GIF or a video")
	case in.Frame != nil && t.kind != kindAnimation:
		return errors.New("a frame goes with a GIF")
	case in.Time != nil && (math.IsNaN(*in.Time) || *in.Time < 0 || *in.Time > maxMediaTime):
		return fmt.Errorf("bad time %v: seconds from 0 to %d", *in.Time, maxMediaTime)
	case in.Frame != nil && (*in.Frame < 0 || *in.Frame > maxMediaFrame):
		return fmt.Errorf("bad frame %d: from 0 to %d", *in.Frame, maxMediaFrame)
	}
	if in.Time != nil {
		at := roundTo(*in.Time, timeDigits)
		m.Time = &at
	}
	if in.Frame != nil {
		frame := *in.Frame
		m.Frame = &frame
	}
	return nil
}

// takeStill takes the still a request names: one the capture of type t needs (needsStill), and no
// other's, a PNG image kept in docs_dir's attachments folder or in that of the ticket's space, where
// the page uploads it (AttachmentOf); never a path of the client's own, nor another ticket's.
func (m *reviewMedia) takeStill(cfg *configpkg.Config, still string, t artifactType) error {
	switch {
	case t.needsStill() && still == "":
		return errors.New("this capture needs the still of the frame you commented on")
	case !t.needsStill() && still != "":
		return errors.New("a still goes with a GIF, a video or a WebP image")
	case still == "":
		return nil
	}
	a, err := spaces.AttachmentOf(cfg, m.Key, still)
	if err != nil || a.Type != "image/png" {
		return errors.New("the still must be a PNG image kept in the attachments folder, as POST /api/attachments keeps one")
	}
	m.Still = a.Path
	return nil
}

// measure reads the width and height of the image the spot is on, the capture open in c or its
// still, from its header, as it shows (a JPEG turned as its EXIF says, as the page shows it): one
// Workbench decodes (drawable), a box covering minBoxPixels of its pixels each way at least.
func (m *reviewMedia) measure(c *capture) error {
	cfg, what, err := m.spotImageConfig(c)
	if err != nil {
		return fmt.Errorf("cannot read the %s: %w", what, err)
	}
	if err := drawable(cfg); err != nil {
		return fmt.Errorf("cannot draw on the %s: %w", what, err)
	}
	m.Width, m.Height = shownSize(cfg.Width, cfg.Height, m.orientation(c))
	return m.coversPixels()
}

// orientation is how the image a comment's spot is on turns to show: its capture's EXIF's, a still
// being shown as stored.
func (m reviewMedia) orientation(c *capture) int {
	if m.Still != "" {
		return orientNormal
	}
	return orientationOf(c.f, c.typ)
}

// coversPixels checks that a box covers minBoxPixels of its image's pixels each way.
func (m reviewMedia) coversPixels() error {
	if x0, y0, x1, y1 := m.pixelBox(m.Width, m.Height); m.Shape == shapeBox && (x1-x0+1 < minBoxPixels || y1-y0+1 < minBoxPixels) {
		return errors.New("draw a bigger box, or drop a point")
	}
	return nil
}

// spotImageConfig reads the header of the image a comment's spot is on: its still, else the capture
// open in c. what names it for an error.
func (m reviewMedia) spotImageConfig(c *capture) (cfg image.Config, what string, err error) {
	if m.Still == "" {
		cfg, err = imageConfig(c.f, c.typ)
		return cfg, "capture", err
	}
	f, err := os.Open(m.Still)
	if err != nil {
		return image.Config{}, "still", err
	}
	defer f.Close()
	cfg, err = png.DecodeConfig(bufio.NewReader(f))
	return cfg, "still", err
}

// spotImage decodes the image a comment's spot is on: its still, else the capture open in c.
func (m reviewMedia) spotImage(c *capture) (img image.Image, what string, err error) {
	if m.Still == "" {
		img, err = decodeImage(c.f, c.typ)
		return img, "capture", err
	}
	f, err := os.Open(m.Still)
	if err != nil {
		return nil, "still", err
	}
	defer f.Close()
	img, err = png.Decode(bufio.NewReader(f))
	return img, "still", err
}

// annotatedCopy draws a comment's spot on the image it is on, the capture open in c or its still, and
// keeps the copy as an attachment of the ticket's review, in its space while it has one
// (keepAttachment), a turn of decodeTurns taken while ctx lasts. It answers the status code of its
// error: 400 for an image that does not decode, 500 for a copy not kept.
func (rv *Reviews) annotatedCopy(ctx context.Context, c *capture, m reviewMedia) (spaces.Attachment, int, error) {
	release, err := decodeTurn(ctx)
	if err != nil {
		return spaces.Attachment{}, http.StatusServiceUnavailable, err
	}
	defer release()
	img, what, err := m.spotImage(c)
	if err != nil {
		return spaces.Attachment{}, http.StatusBadRequest, fmt.Errorf("cannot read the %s: %w", what, err)
	}
	if o := m.orientation(c); o != orientNormal {
		img = oriented(rgbaOf(img), o)
	}
	data, err := annotatedPNG(annotate(img, m))
	var a spaces.Attachment
	if err == nil {
		a, err = keepAttachment(rv.S.Cfg, m.Key, data, rv.Now())
	}
	if err != nil {
		return spaces.Attachment{}, http.StatusInternalServerError, fmt.Errorf("cannot keep the annotated copy: %w", err)
	}
	return a, 0, nil
}

// moveSpot checks a request moving the spot of was, a comment on a capture, and draws the copy of
// the spot moved, before rv.mu is taken: only a draft open on its capture moves, its capture, frame
// and still staying, and its capture's bytes must be those it was left on. It answers the media moved,
// and the status code of its error.
func (rv *Reviews) moveSpot(ctx context.Context, was ReviewComment, in mediaRequest) (reviewMedia, int, error) {
	m := was.Media
	switch {
	case was.Round > 0:
		return m, http.StatusBadRequest, errors.New("a comment sent to the agent keeps its spot")
	case was.Status == ReviewOutdated:
		return m, http.StatusBadRequest, errCaptureChanged
	case was.Status == ReviewResolved:
		return m, http.StatusBadRequest, errors.New("reopen the comment to move it")
	case in.Key != "" && in.Key != m.Key || in.Name != "" && in.Name != m.Name:
		return m, http.StatusBadRequest, errors.New("a comment keeps its capture: comment on another capture anew")
	case in.Time != nil && !samePtr(in.Time, m.Time) || in.Frame != nil && !samePtr(in.Frame, m.Frame) || in.Still != "" && in.Still != m.Still:
		return m, http.StatusBadRequest, errors.New("a comment keeps its frame: comment on another frame anew")
	}
	in.Shape = cmp.Or(in.Shape, m.Shape)
	err := m.place(in)
	if err == nil {
		err = m.coversPixels()
	}
	if err != nil {
		return m, http.StatusBadRequest, err
	}
	var c *capture
	if m.Still == "" {
		if c, _, err = findArtifact(rv.S.Cfg, m.Key, m.Name); err != nil {
			return m, http.StatusConflict, errCaptureChanged
		}
		defer c.f.Close()
		if sum, err := c.sum(); err != nil || sum != m.Sum {
			return m, http.StatusConflict, errCaptureChanged
		}
	}
	a, code, err := rv.annotatedCopy(ctx, c, m)
	if err != nil {
		return m, code, err
	}
	m.Annotated, m.AnnotatedURL = a.Path, a.URL
	return m, 0, nil
}

// ---- outdated

// captureNow is a comment on a capture as its capture stands now, read outside rv.mu: the capture its
// ticket's folders hold under its name, as the file route finds it (capturePath), which is another
// file than the one it was left on once the capture moved to its space's captures, or was taken again
// there. It is outdated once the capture is gone, no regular file or another user's in a folder anyone
// may write in (missing), or its bytes are others (changed), and open again once they are back. Bytes
// unchanged under another path, size or mtime have those recorded, so that the next poll hashes
// nothing. The comment's sum stays that of what it was left on.
func captureNow(cfg *configpkg.Config, c ReviewComment) ReviewComment {
	n := c
	path := capturePath(cfg, c.Media.Key, c.Media.Name)
	fi, err := os.Lstat(path)
	switch {
	case path == "" || err != nil || !fi.Mode().IsRegular() || othersFile(fi) && openFolder(filepath.Dir(path)):
		n.Media.Gone = captureMissing
	case path == c.Media.Path && fi.Size() == c.Media.Size && fi.ModTime().Equal(c.Media.Modified):
		n.Media.Gone = ""
	default:
		found := c.Media
		found.Path = path
		if now, err := found.reopen(); err != nil || now.sum != c.Media.Sum {
			n.Media.Gone = captureChanged
		} else {
			n.Media.Gone, n.Media.Path, n.Media.Size, n.Media.Modified = "", path, now.size, now.mod.UTC()
		}
	}
	switch {
	case n.Media.Gone != "":
		n.Status = ReviewOutdated
	case c.Status == ReviewOutdated:
		n.Status = c.reopened()
	}
	return n
}

// captureFound is a capture's sum as its path holds it now, and the size and mtime of what it read.
type captureFound struct {
	sum  string
	size int64
	mod  time.Time
}

// reopen reads the capture a comment was left on again, at its path, as openCapture opens one.
func (m reviewMedia) reopen() (captureFound, error) {
	t, ok := artifactTypes[strings.ToLower(filepath.Ext(m.Name))]
	if !ok {
		return captureFound{}, fmt.Errorf("%s is no capture", m.Name)
	}
	f, fi, err := openCapture(m.Path, t)
	if err != nil {
		return captureFound{}, err
	}
	defer f.Close()
	c := &capture{f: f, name: m.Name, path: m.Path, typ: t, size: fi.Size(), mod: fi.ModTime()}
	sum, err := c.sum()
	return captureFound{sum, c.size, c.mod}, err
}

// sameSpot reports whether two versions of a comment's media mark the same spot of the same frame on
// a capture found the same: its path, size and mtime, and why it is outdated.
func (m reviewMedia) sameSpot(o reviewMedia) bool {
	return m.Shape == o.Shape && m.X == o.X && m.Y == o.Y && m.W == o.W && m.H == o.H && samePtr(m.Time, o.Time) && samePtr(m.Frame, o.Frame) &&
		m.Path == o.Path && m.Size == o.Size && m.Modified.Equal(o.Modified) && m.Gone == o.Gone
}

// ---- the feedback file

// feedbackMediaComment is a comment on a capture as a feedback file lists it: its capture's name and
// spot, the size and type of the image it is on, since when it is open and why it is outdated when
// either needs saying, the paths the agent opens, and the comment.
func feedbackMediaComment(c ReviewComment, round int) []string {
	m := c.Media
	note := strings.Join(append(authorNote(c), fmt.Sprintf("%d×%d %s.", m.Width, m.Height, artifactTypes[strings.ToLower(filepath.Ext(m.Name))].label)), " ")
	if c.Round > 0 && c.Round < round {
		note += fmt.Sprintf(" Still open from round %d.", c.Round)
	}
	switch m.Gone {
	case captureChanged:
		note += " The capture changed after this comment."
	case captureMissing:
		note += " The capture is gone."
	}
	head := []string{"### " + m.Name + ": " + m.spotWords(), "_" + note + "_", "- Capture: " + codeSpan(m.Path)}
	if m.Still != "" {
		head = append(head, "- Frame still: "+codeSpan(m.Still))
	}
	head = append(head, "- Annotated copy: "+codeSpan(m.Annotated))
	return []string{strings.Join(head, "\n"), textx.DemoteHeadings(c.Body)}
}

// spotWords names a comment's spot in the pixels of the image it is on, then its frame: "box 18,839
// to 643,908", "point at 640,402, frame 37, at 0:04.2".
func (m reviewMedia) spotWords() string {
	var words string
	if m.Shape == shapePoint {
		x, y := m.pixelPoint(m.Width, m.Height)
		words = fmt.Sprintf("point at %d,%d", x, y)
	} else {
		x0, y0, x1, y1 := m.pixelBox(m.Width, m.Height)
		words = fmt.Sprintf("box %d,%d to %d,%d", x0, y0, x1, y1)
	}
	if m.Frame != nil {
		words += fmt.Sprintf(", frame %d", *m.Frame)
	}
	if m.Time != nil {
		words += ", at " + clockTenths(*m.Time)
	}
	return words
}

// pixelBox is a box's inclusive pixels on a w×h image: from the pixel its top left corner rounds to
// the last one it covers, within the image.
func (m reviewMedia) pixelBox(w, h int) (x0, y0, x1, y1 int) {
	return scaled(m.X, w), scaled(m.Y, h), min(w, scaled(m.X+m.W, w)) - 1, min(h, scaled(m.Y+m.H, h)) - 1
}

// pixelPoint is a point's pixel on a w×h image.
func (m reviewMedia) pixelPoint(w, h int) (x, y int) {
	return min(w-1, scaled(m.X, w)), min(h-1, scaled(m.Y, h))
}

// scaled is a share of n pixels, rounded.
func scaled(share float64, n int) int { return int(math.Round(share * float64(n))) }

// clockTenths is a time into a video as m:ss.s.
func clockTenths(seconds float64) string {
	tenths := int(math.Round(seconds * 10))
	return fmt.Sprintf("%d:%02d.%d", tenths/600, tenths%600/10, tenths%10)
}

// codeSpan is text as a code span: in a backtick each side, or, for text holding backticks, in more
// of them than it holds in a row, a space inside each.
func codeSpan(text string) string {
	run := writes.LongestRun(text, '`')
	if run == 0 {
		return "`" + text + "`"
	}
	fence := strings.Repeat("`", run+1)
	return fence + " " + text + " " + fence
}

// roundTo rounds v to digits decimals.
func roundTo(v float64, digits int) float64 {
	p := math.Pow10(digits)
	return math.Round(v*p) / p
}

// samePtr reports whether two optional values are both absent, or equal.
func samePtr[T comparable](a, b *T) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}
