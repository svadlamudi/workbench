//go:build darwin || linux

package review

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"image/png"
	"net/http"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// halvesJPEG is a w×h JPEG whose left half is red and right half blue, as stored.
func halvesJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(img, image.Rect(0, 0, w/2, h), image.NewUniform(color.RGBA{R: 255, G: 0, B: 0, A: 255}), image.Point{}, draw.Src)
	draw.Draw(img, image.Rect(w/2, 0, w, h), image.NewUniform(color.RGBA{R: 0, G: 0, B: 255, A: 255}), image.Point{}, draw.Src)
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// exifSegment is an APP1 segment whose EXIF's first IFD holds the Orientation tag o, in order's bytes,
// after a tag of another kind.
func exifSegment(o int, order binary.ByteOrder) []byte {
	tiff := []byte("II*\x00\x08\x00\x00\x00")
	if order == binary.BigEndian {
		tiff = []byte("MM\x00*\x00\x00\x00\x08")
	}
	entry := func(tag, typ uint16, value uint16) []byte {
		e := make([]byte, tiffEntryLen)
		order.PutUint16(e, tag)
		order.PutUint16(e[2:], typ)
		order.PutUint32(e[4:], 1)
		order.PutUint16(e[8:], value)
		return e
	}
	count := make([]byte, 2)
	order.PutUint16(count, 2)
	tiff = append(tiff, count...)
	tiff = append(tiff, entry(0x010f, 2, 0)...) // Make, of another type
	tiff = append(tiff, entry(exifOrientTag, exifShortType, uint16(o))...)
	tiff = append(tiff, 0, 0, 0, 0)
	data := append(append([]byte{}, exifHeader...), tiff...)
	seg := []byte{0xff, jpegMarkerAPP1, 0, 0}
	binary.BigEndian.PutUint16(seg[2:], uint16(2+len(data)))
	return append(seg, data...)
}

// withSegments is a JPEG with segments put in after its SOI marker.
func withSegments(jpg []byte, segments ...[]byte) []byte {
	out := append([]byte{}, jpg[:jpegSegmentStart]...)
	for _, s := range segments {
		out = append(out, s...)
	}
	return append(out, jpg[jpegSegmentStart:]...)
}

// A JPEG's orientation is its EXIF's Orientation tag, in either byte order and after other segments;
// a JPEG without one, a value out of range, a segment cut short or bytes of no JPEG are shown as stored.
func TestJPEGOrientation(t *testing.T) {
	jpg := halvesJPEG(t, 8, 4)
	jfif := []byte{0xff, 0xe0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0, 1, 1, 0, 0, 1, 0, 1, 0, 0}
	cut := exifSegment(6, binary.LittleEndian)
	for _, tc := range []struct {
		name string
		data []byte
		want int
	}{
		{"no EXIF", jpg, orientNormal},
		{"6, little-endian", withSegments(jpg, exifSegment(6, binary.LittleEndian)), 6},
		{"8, big-endian", withSegments(jpg, exifSegment(8, binary.BigEndian)), 8},
		{"after a JFIF segment", withSegments(jpg, jfif, exifSegment(3, binary.LittleEndian)), 3},
		{"9", withSegments(jpg, exifSegment(9, binary.LittleEndian)), orientNormal},
		{"a segment cut short", cut[:len(cut)-8], orientNormal},
		{"a PNG", testkit.TestImage(t, "png", 2, 2), orientNormal},
	} {
		if got := jpegOrientation(bytes.NewReader(tc.data)); got != tc.want {
			t.Errorf("%s: %d, want %d", tc.name, got, tc.want)
		}
	}
}

// Each orientation shows the pixel of the stored image EXIF names: mirrored, turned half round,
// transposed or turned a quarter, the last four swapping the width and the height.
func TestOriented(t *testing.T) {
	stored := image.NewRGBA(image.Rect(0, 0, 3, 2))
	for y := range 2 {
		for x := range 3 {
			stored.SetRGBA(x, y, color.RGBA{R: uint8(10 * x), G: uint8(10 * y), B: 0, A: 255})
		}
	}
	at := func(img *image.RGBA, x, y int) [2]uint8 { c := img.RGBAAt(x, y); return [2]uint8{c.R / 10, c.G / 10} }
	// the stored pixel each orientation shows at its top left, and its shown size
	for o, want := range map[int]struct {
		topLeft [2]uint8
		w, h    int
	}{1: {[2]uint8{0, 0}, 3, 2}, 2: {[2]uint8{2, 0}, 3, 2}, 3: {[2]uint8{2, 1}, 3, 2}, 4: {[2]uint8{0, 1}, 3, 2},
		5: {[2]uint8{0, 0}, 2, 3}, 6: {[2]uint8{0, 1}, 2, 3}, 7: {[2]uint8{2, 1}, 2, 3}, 8: {[2]uint8{2, 0}, 2, 3}} {
		img := oriented(stored, o)
		if img.Rect.Dx() != want.w || img.Rect.Dy() != want.h || at(img, 0, 0) != want.topLeft {
			t.Errorf("orientation %d: %v, its top left %v, want %d×%d with %v", o, img.Rect, at(img, 0, 0), want.w, want.h, want.topLeft)
		}
		for y := range want.h {
			for x := range want.w {
				sx, sy := storedAt(o, x, y, 3, 2)
				if at(img, x, y) != at(stored, sx, sy) {
					t.Errorf("orientation %d at %d,%d: %v, want the stored %d,%d", o, x, y, at(img, x, y), sx, sy)
				}
			}
		}
	}
}

// A JPEG whose EXIF turns it a quarter lists, thumbnails and takes comments as the browser shows it:
// the width and height swapped, the thumbnail turned, the spot measured and drawn on the image turned.
func TestOrientedJPEGCapture(t *testing.T) {
	e := newArtifactEnv(t)
	name := "proj-1024_after_phone.jpg"
	e.capture(e.captures, name, withSegments(halvesJPEG(t, 200, 100), exifSegment(6, binary.LittleEndian)), testkit.ArtifactsAt)
	if l := e.list("PROJ-1024"); len(l.Artifacts) != 1 || l.Artifacts[0].Width != 100 || l.Artifacts[0].Height != 200 || !l.Artifacts[0].Thumbs {
		t.Fatalf("the listing: %+v", l.Artifacts)
	}
	rec := e.get(fileURL("PROJ-1024", name, "thumb", "240"))
	if rec.Code != http.StatusOK {
		t.Fatalf("its thumbnail: %d %s", rec.Code, rec.Body)
	}
	thumb, err := jpeg.Decode(bytes.NewReader(rec.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	red, blue := color.RGBA{R: 255, G: 0, B: 0, A: 255}, color.RGBA{R: 0, G: 0, B: 255, A: 255}
	if b := thumb.Bounds(); b.Dx() != 100 || b.Dy() != 200 || !nearly(thumb.At(50, 40), red) || !nearly(thumb.At(50, 160), blue) {
		t.Errorf("the thumbnail, %v: %v at the top, %v at the bottom; want red over blue", b, thumb.At(50, 40), thumb.At(50, 160))
	}

	c, _, err := findArtifact(e.cfg, "PROJ-1024", name)
	if err != nil {
		t.Fatal(err)
	}
	defer c.f.Close()
	m := reviewMedia{Shape: shapeBox, X: 0.1, Y: 0.1, W: 0.3, H: 0.2}
	if err := m.measure(c); err != nil || m.Width != 100 || m.Height != 200 {
		t.Fatalf("measured %d×%d, %v; want 100×200", m.Width, m.Height, err)
	}
	rv := &Reviews{S: server.ServerWith(e.cfg), Now: func() time.Time { return testkit.ArtifactsAt }}
	a, _, err := rv.annotatedCopy(t.Context(), c, m)
	if err != nil {
		t.Fatal(err)
	}
	copied, err := png.Decode(bytes.NewReader([]byte(testkit.ReadText(t, a.Path))))
	if err != nil {
		t.Fatal(err)
	}
	// the box covers x 10 to 39, y 20 to 59 of the image turned, in its red top half
	if b := copied.Bounds(); b.Dx() != 100 || b.Dy() != 200 || !nearly(copied.At(25, 40), red) || !nearly(copied.At(8, 40), annotateRing) {
		t.Errorf("the annotated copy, %v: %v inside the box, %v on its ring", b, copied.At(25, 40), copied.At(8, 40))
	}
}
