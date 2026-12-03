//go:build darwin || linux

package review

import (
	"bytes"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// over is c drawn over a pixel of AnnotateGrey, as annotate draws its bands.
func over(c color.RGBA) color.RGBA {
	px := testkit.AnnotateBase(1, 1)
	draw.Draw(px, px.Bounds(), image.NewUniform(c), image.Point{}, draw.Over)
	return px.RGBAAt(0, 0)
}

// checkPixels checks that img holds, at each point, the colour named.
func checkPixels(t *testing.T, img *image.RGBA, want map[image.Point]color.RGBA) {
	t.Helper()
	names := map[color.RGBA]string{testkit.AnnotateGrey: "grey", over(annotateHairline): "hairline", annotateRing: "ring", over(annotateHalo): "halo"}
	for p, c := range want {
		if got := img.RGBAAt(p.X, p.Y); got != c {
			t.Errorf("at %v: %v (%s), want %s", p, got, names[got], names[c])
		}
	}
}

// The stroke grows with the image, from 3 to 12 pixels.
func TestAnnotateStroke(t *testing.T) {
	for _, tc := range []struct{ w, h, s int }{{664, 1504, 3}, {1440, 900, 5}, {2880, 1800, 9}, {200, 100, 3}, {10000, 9000, 12}} {
		if got := annotateStroke(tc.w, tc.h); got != tc.s {
			t.Errorf("%d×%d: %d, want %d", tc.w, tc.h, got, tc.s)
		}
	}
}

// A box's bands lie outside it, from the inside out: the hairline at distance 1, the ring from 2 to
// s+1 and the halo at s+2; what it marks stays as it was.
func TestAnnotateBox(t *testing.T) {
	img := annotate(testkit.AnnotateBase(200, 100), reviewMedia{Shape: shapeBox, X: 0.25, Y: 0.25, W: 0.5, H: 0.5})
	hair, ring, halo, grey := over(annotateHairline), annotateRing, over(annotateHalo), testkit.AnnotateGrey
	checkPixels(t, img, map[image.Point]color.RGBA{
		{X: 50, Y: 25}: grey, {X: 149, Y: 74}: grey, {X: 100, Y: 50}: grey, {X: 50, Y: 74}: grey,
		{X: 49, Y: 50}: hair, {X: 150, Y: 50}: hair, {X: 100, Y: 24}: hair, {X: 100, Y: 75}: hair, {X: 49, Y: 24}: hair, {X: 150, Y: 75}: hair,
		{X: 48, Y: 50}: ring, {X: 46, Y: 50}: ring, {X: 151, Y: 50}: ring, {X: 153, Y: 50}: ring, {X: 100, Y: 23}: ring, {X: 100, Y: 21}: ring, {X: 100, Y: 78}: ring, {X: 46, Y: 21}: ring,
		{X: 45, Y: 50}: halo, {X: 154, Y: 50}: halo, {X: 100, Y: 20}: halo, {X: 100, Y: 79}: halo, {X: 45, Y: 20}: halo, {X: 154, Y: 79}: halo,
		{X: 44, Y: 50}: grey, {X: 155, Y: 50}: grey, {X: 100, Y: 19}: grey, {X: 100, Y: 80}: grey,
	})
}

// A side with less room than its bands to the image's edge draws them inside the box, from that edge
// inward: the halo, the ring, the hairline. The other sides stay outside, the bands joining.
func TestAnnotateBoxAtEdge(t *testing.T) {
	img := annotate(testkit.AnnotateBase(200, 100), reviewMedia{Shape: shapeBox, X: 0, Y: 0.25, W: 0.5, H: 0.5})
	hair, ring, halo, grey := over(annotateHairline), annotateRing, over(annotateHalo), testkit.AnnotateGrey
	checkPixels(t, img, map[image.Point]color.RGBA{
		{X: 0, Y: 50}: halo, {X: 1, Y: 50}: ring, {X: 3, Y: 50}: ring, {X: 4, Y: 50}: hair, {X: 5, Y: 50}: grey, {X: 99, Y: 50}: grey,
		{X: 100, Y: 50}: hair, {X: 101, Y: 50}: ring, {X: 104, Y: 50}: halo,
		{X: 4, Y: 24}: hair, {X: 50, Y: 24}: hair, {X: 3, Y: 24}: ring, {X: 3, Y: 23}: ring, {X: 50, Y: 21}: ring, {X: 0, Y: 20}: halo, {X: 50, Y: 20}: halo, {X: 0, Y: 19}: grey,
		{X: 4, Y: 75}: hair, {X: 0, Y: 79}: halo,
	})

	// A box over the whole image draws every band inside it.
	whole := annotate(testkit.AnnotateBase(200, 100), reviewMedia{Shape: shapeBox, X: 0, Y: 0, W: 1, H: 1})
	checkPixels(t, whole, map[image.Point]color.RGBA{{X: 0, Y: 50}: halo, {X: 199, Y: 50}: halo, {X: 100, Y: 0}: halo, {X: 100, Y: 99}: halo, {X: 2, Y: 50}: ring,
		{X: 4, Y: 50}: hair, {X: 195, Y: 50}: hair, {X: 100, Y: 50}: grey})
}

// A point is a ring around it with a hairline inside and a halo outside, a dot at its centre and four
// ticks along the axes, each with a halo; near a corner they are clipped.
func TestAnnotatePoint(t *testing.T) {
	// 400×300: s 3, r 12, the dot 2; the ticks from 17 to 23 pixels out, 3 thick.
	img := annotate(testkit.AnnotateBase(400, 300), reviewMedia{Shape: shapePoint, X: 0.5, Y: 0.5})
	hair, ring, halo, grey := over(annotateHairline), annotateRing, over(annotateHalo), testkit.AnnotateGrey
	checkPixels(t, img, map[image.Point]color.RGBA{
		{X: 200, Y: 150}: ring, {X: 201, Y: 150}: ring, {X: 201, Y: 151}: ring, {X: 202, Y: 150}: halo, {X: 203, Y: 150}: grey,
		{X: 210, Y: 150}: grey, {X: 211, Y: 150}: hair, {X: 208, Y: 158}: hair, {X: 212, Y: 150}: ring, {X: 214, Y: 150}: ring, {X: 200, Y: 136}: ring, {X: 215, Y: 150}: halo,
		{X: 216, Y: 150}: halo, {X: 217, Y: 150}: ring, {X: 222, Y: 150}: ring, {X: 222, Y: 151}: ring, {X: 223, Y: 150}: halo, {X: 224, Y: 150}: grey,
		{X: 217, Y: 152}: halo, {X: 217, Y: 153}: grey, {X: 183, Y: 150}: ring, {X: 178, Y: 150}: ring, {X: 177, Y: 150}: halo, {X: 175, Y: 150}: grey,
		{X: 200, Y: 167}: ring, {X: 200, Y: 172}: ring, {X: 201, Y: 172}: ring, {X: 200, Y: 173}: halo, {X: 200, Y: 128}: ring, {X: 200, Y: 127}: halo,
	})
	for _, spot := range []reviewMedia{{Shape: shapePoint, X: 0, Y: 0}, {Shape: shapePoint, X: 1, Y: 1}, {Shape: shapeBox, X: 0.99, Y: 0.99, W: 0.01, H: 0.01}} {
		corner := annotate(testkit.AnnotateBase(30, 20), spot)
		if corner.Bounds() != image.Rect(0, 0, 30, 20) {
			t.Errorf("%+v: bounds %v", spot, corner.Bounds())
		}
	}
	if c := annotate(testkit.AnnotateBase(30, 20), reviewMedia{Shape: shapePoint, X: 0, Y: 0}); c.RGBAAt(0, 0) != ring {
		t.Errorf("a point at the corner: %v", c.RGBAAt(0, 0))
	}
}

// The copy keeps the base's bounds and pixels elsewhere, whatever its type, and the same spot on the
// same image gives the same bytes, which keepAttachment keeps once.
func TestAnnotateDeterministic(t *testing.T) {
	cfg := &configpkg.Config{DocsDir: t.TempDir()}
	spot := reviewMedia{Shape: shapeBox, X: 0.1, Y: 0.2, W: 0.3, H: 0.4}
	paletted := image.NewPaletted(image.Rect(0, 0, 120, 80), color.Palette{testkit.AnnotateGrey})
	var kept []spaces.Attachment
	for range 2 {
		data, err := annotatedPNG(annotate(paletted, spot))
		if err != nil {
			t.Fatal(err)
		}
		img, err := png.Decode(bytes.NewReader(data))
		if err != nil || img.Bounds() != paletted.Bounds() {
			t.Fatalf("the copy: %v, %v", img.Bounds(), err)
		}
		kept = append(kept, KeepImage(t, cfg, data))
	}
	if kept[0] != kept[1] {
		t.Errorf("the same copy was kept twice: %+v and %+v", kept[0], kept[1])
	}
	if got := annotate(paletted, spot).RGBAAt(100, 70); got != testkit.AnnotateGrey {
		t.Errorf("far from the spot: %v", got)
	}
}
