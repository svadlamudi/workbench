//go:build darwin || linux

package main

import (
	"bytes"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"testing"
)

// annotateGrey is the base the annotation tests draw on, a grey every band's colour shows on.
var annotateGrey = color.RGBA{128, 128, 128, 255}

// annotateBase is a w×h image of annotateGrey.
func annotateBase(w, h int) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(img, img.Bounds(), image.NewUniform(annotateGrey), image.Point{}, draw.Src)
	return img
}

// over is c drawn over a pixel of annotateGrey, as annotate draws its bands.
func over(c color.RGBA) color.RGBA {
	px := annotateBase(1, 1)
	draw.Draw(px, px.Bounds(), image.NewUniform(c), image.Point{}, draw.Over)
	return px.RGBAAt(0, 0)
}

// checkPixels checks that img holds, at each point, the colour named.
func checkPixels(t *testing.T, img *image.RGBA, want map[image.Point]color.RGBA) {
	t.Helper()
	names := map[color.RGBA]string{annotateGrey: "grey", over(annotateHairline): "hairline", annotateRing: "ring", over(annotateHalo): "halo"}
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
	img := annotate(annotateBase(200, 100), reviewMedia{Shape: shapeBox, X: 0.25, Y: 0.25, W: 0.5, H: 0.5})
	hair, ring, halo, grey := over(annotateHairline), annotateRing, over(annotateHalo), annotateGrey
	checkPixels(t, img, map[image.Point]color.RGBA{
		{50, 25}: grey, {149, 74}: grey, {100, 50}: grey, {50, 74}: grey,
		{49, 50}: hair, {150, 50}: hair, {100, 24}: hair, {100, 75}: hair, {49, 24}: hair, {150, 75}: hair,
		{48, 50}: ring, {46, 50}: ring, {151, 50}: ring, {153, 50}: ring, {100, 23}: ring, {100, 21}: ring, {100, 78}: ring, {46, 21}: ring,
		{45, 50}: halo, {154, 50}: halo, {100, 20}: halo, {100, 79}: halo, {45, 20}: halo, {154, 79}: halo,
		{44, 50}: grey, {155, 50}: grey, {100, 19}: grey, {100, 80}: grey,
	})
}

// A side with less room than its bands to the image's edge draws them inside the box, from that edge
// inward: the halo, the ring, the hairline. The other sides stay outside, the bands joining.
func TestAnnotateBoxAtEdge(t *testing.T) {
	img := annotate(annotateBase(200, 100), reviewMedia{Shape: shapeBox, X: 0, Y: 0.25, W: 0.5, H: 0.5})
	hair, ring, halo, grey := over(annotateHairline), annotateRing, over(annotateHalo), annotateGrey
	checkPixels(t, img, map[image.Point]color.RGBA{
		{0, 50}: halo, {1, 50}: ring, {3, 50}: ring, {4, 50}: hair, {5, 50}: grey, {99, 50}: grey,
		{100, 50}: hair, {101, 50}: ring, {104, 50}: halo,
		{4, 24}: hair, {50, 24}: hair, {3, 24}: ring, {3, 23}: ring, {50, 21}: ring, {0, 20}: halo, {50, 20}: halo, {0, 19}: grey,
		{4, 75}: hair, {0, 79}: halo,
	})

	// A box over the whole image draws every band inside it.
	whole := annotate(annotateBase(200, 100), reviewMedia{Shape: shapeBox, X: 0, Y: 0, W: 1, H: 1})
	checkPixels(t, whole, map[image.Point]color.RGBA{{0, 50}: halo, {199, 50}: halo, {100, 0}: halo, {100, 99}: halo, {2, 50}: ring,
		{4, 50}: hair, {195, 50}: hair, {100, 50}: grey})
}

// A point is a ring around it with a hairline inside and a halo outside, a dot at its centre and four
// ticks along the axes, each with a halo; near a corner they are clipped.
func TestAnnotatePoint(t *testing.T) {
	// 400×300: s 3, r 12, the dot 2; the ticks from 17 to 23 pixels out, 3 thick.
	img := annotate(annotateBase(400, 300), reviewMedia{Shape: shapePoint, X: 0.5, Y: 0.5})
	hair, ring, halo, grey := over(annotateHairline), annotateRing, over(annotateHalo), annotateGrey
	checkPixels(t, img, map[image.Point]color.RGBA{
		{200, 150}: ring, {201, 150}: ring, {201, 151}: ring, {202, 150}: halo, {203, 150}: grey,
		{210, 150}: grey, {211, 150}: hair, {208, 158}: hair, {212, 150}: ring, {214, 150}: ring, {200, 136}: ring, {215, 150}: halo,
		{216, 150}: halo, {217, 150}: ring, {222, 150}: ring, {222, 151}: ring, {223, 150}: halo, {224, 150}: grey,
		{217, 152}: halo, {217, 153}: grey, {183, 150}: ring, {178, 150}: ring, {177, 150}: halo, {175, 150}: grey,
		{200, 167}: ring, {200, 172}: ring, {201, 172}: ring, {200, 173}: halo, {200, 128}: ring, {200, 127}: halo,
	})
	for _, spot := range []reviewMedia{{Shape: shapePoint, X: 0, Y: 0}, {Shape: shapePoint, X: 1, Y: 1}, {Shape: shapeBox, X: 0.99, Y: 0.99, W: 0.01, H: 0.01}} {
		corner := annotate(annotateBase(30, 20), spot)
		if corner.Bounds() != image.Rect(0, 0, 30, 20) {
			t.Errorf("%+v: bounds %v", spot, corner.Bounds())
		}
	}
	if c := annotate(annotateBase(30, 20), reviewMedia{Shape: shapePoint, X: 0, Y: 0}); c.RGBAAt(0, 0) != ring {
		t.Errorf("a point at the corner: %v", c.RGBAAt(0, 0))
	}
}

// The copy keeps the base's bounds and pixels elsewhere, whatever its type, and the same spot on the
// same image gives the same bytes, which keepAttachment keeps once.
func TestAnnotateDeterministic(t *testing.T) {
	cfg := &config{DocsDir: t.TempDir()}
	spot := reviewMedia{Shape: shapeBox, X: 0.1, Y: 0.2, W: 0.3, H: 0.4}
	paletted := image.NewPaletted(image.Rect(0, 0, 120, 80), color.Palette{annotateGrey})
	var kept []attachment
	for range 2 {
		data, err := annotatedPNG(annotate(paletted, spot))
		if err != nil {
			t.Fatal(err)
		}
		img, err := png.Decode(bytes.NewReader(data))
		if err != nil || img.Bounds() != paletted.Bounds() {
			t.Fatalf("the copy: %v, %v", img.Bounds(), err)
		}
		kept = append(kept, keepImage(t, cfg, data))
	}
	if kept[0] != kept[1] {
		t.Errorf("the same copy was kept twice: %+v and %+v", kept[0], kept[1])
	}
	if got := annotate(paletted, spot).RGBAAt(100, 70); got != annotateGrey {
		t.Errorf("far from the spot: %v", got)
	}
}
