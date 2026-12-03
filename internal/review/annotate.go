//go:build darwin || linux

package review

import (
	"bytes"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"math"
)

// The annotated copy of a comment on a capture (reviewmedia.go) is the whole image its spot is on, the
// capture or the still of its frame, with the spot drawn: a box ringed by bands outside it, a point by
// a ring around it with a dot and four ticks. The agent opens it with Read, so its colours are fixed,
// the same in every theme: a pink ring, which a white hairline inside and a dark halo outside carry
// over a colour as light as it, such as a light page's brand blue.

// The annotation's colours, premultiplied, each drawn over the image.
var (
	annotateHairline = color.RGBA{R: 230, G: 230, B: 230, A: 230} // white at alpha 0.9
	annotateRing     = color.RGBA{R: 0xff, G: 0x2e, B: 0x88, A: 0xff}
	annotateHalo     = color.RGBA{R: 0, G: 0, B: 0, A: 191} // black at alpha 0.75
)

const (
	minAnnotateStroke = 3   // the ring's width in pixels, at least,
	maxAnnotateStroke = 12  // at most,
	annotateShare     = 200 // and else this share of the image's shorter side: 1/200
	minPointRadius    = 12  // a point's ring's inner radius in pixels, at least
)

// annotate draws a comment's spot on base, the image it is on, in a copy of its bounds.
func annotate(base image.Image, m reviewMedia) *image.RGBA {
	b := base.Bounds()
	dst := image.NewRGBA(b)
	draw.Draw(dst, b, base, b.Min, draw.Src)
	s := annotateStroke(b.Dx(), b.Dy())
	if m.Shape == shapePoint {
		x, y := m.pixelPoint(b.Dx(), b.Dy())
		drawPoint(dst, b.Min.X+x, b.Min.Y+y, s)
		return dst
	}
	x0, y0, x1, y1 := m.pixelBox(b.Dx(), b.Dy())
	drawBox(dst, b.Min.X+x0, b.Min.Y+y0, b.Min.X+x1, b.Min.Y+y1, s)
	return dst
}

// annotateStroke is the ring's width on a w×h image: 1/200 of its shorter side, from 3 to 12 pixels.
func annotateStroke(w, h int) int {
	return min(maxAnnotateStroke, max(minAnnotateStroke, int(math.Round(float64(min(w, h))/annotateShare))))
}

// annotatedPNG encodes an annotated copy, fast rather than small; the same image is the same bytes,
// which keepAttachment keeps once.
func annotatedPNG(img *image.RGBA) ([]byte, error) {
	var b bytes.Buffer
	err := (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&b, img)
	return b.Bytes(), err
}

// drawBox rings the box of pixels x0..x1 by y0..y1 with three bands outside it, from the inside out:
// the hairline at distance 1, the ring of s pixels from distance 2 and the halo at distance s+2. A
// side with less room than that to the image's edge draws its bands inside the box instead, from the
// box's edge inward: the halo, the ring, the hairline. A band is drawn an outline at a distance at a
// time, the outlines nesting, so that no pixel is drawn twice; what the box marks is drawn over only on
// a side without room outside.
func drawBox(dst *image.RGBA, x0, y0, x1, y1, s int) {
	b, reach := dst.Bounds(), s+2
	outside := func(room int) bool { return room > reach }
	left, top, right, bottom := outside(x0-b.Min.X), outside(y0-b.Min.Y), outside(b.Max.X-1-x1), outside(b.Max.Y-1-y1)
	// at is a side's line at distance d from the box's edge: outward, or inside the box, mirrored.
	at := func(edge, outward, d int, out bool) int {
		if out {
			return edge + outward*d
		}
		return edge - outward*(reach-d)
	}
	for d := 1; d <= reach; d++ {
		c := annotateRing
		switch d {
		case 1:
			c = annotateHairline
		case reach:
			c = annotateHalo
		}
		outline(dst, at(x0, -1, d, left), at(y0, -1, d, top), at(x1, 1, d, right), at(y1, 1, d, bottom), c)
	}
}

// drawPoint rings the pixel px, py, measuring from pixel centres, r being 4s and minPointRadius at
// least: the hairline from r-1 to r, the ring from r to r+s and the halo from r+s to r+s+1; a dot in
// the ring's colour within max(2, s/2), with a halo of a pixel; and four ticks along the axes, from
// r+s+2 to r+3s+2 and s pixels thick, in the ring's colour, each with a halo of a pixel.
func drawPoint(dst *image.RGBA, px, py, s int) {
	r, stroke := float64(max(minPointRadius, 4*s)), float64(s)
	dot := max(2, stroke/2)
	band := func(d float64) (color.RGBA, bool) {
		switch {
		case d < dot:
			return annotateRing, true
		case d < dot+1:
			return annotateHalo, true
		case d >= r-1 && d < r:
			return annotateHairline, true
		case d >= r && d < r+stroke:
			return annotateRing, true
		case d >= r+stroke && d < r+stroke+1:
			return annotateHalo, true
		}
		return color.RGBA{}, false
	}
	reach := int(r) + s + 1
	for y := py - reach; y <= py+reach; y++ {
		for x := px - reach; x <= px+reach; x++ {
			if c, ok := band(math.Hypot(float64(x-px), float64(y-py))); ok {
				paint(dst, x, y, x, y, c)
			}
		}
	}
	from, to := int(r)+s+2, int(r)+3*s+2
	across := -s / 2 // the tick's first pixel across its axis, s of them centred on it
	for _, sign := range []int{1, -1} {
		near, far := px+sign*from, px+sign*(to-1)
		tick(dst, min(near, far), py+across, max(near, far), py+across+s-1)
		near, far = py+sign*from, py+sign*(to-1)
		tick(dst, px+across, min(near, far), px+across+s-1, max(near, far))
	}
}

// tick draws the pixels x0..x1 by y0..y1 in the ring's colour, with a halo of a pixel around them.
func tick(dst *image.RGBA, x0, y0, x1, y1 int) {
	outline(dst, x0-1, y0-1, x1+1, y1+1, annotateHalo)
	paint(dst, x0, y0, x1, y1, annotateRing)
}

// outline draws the outline of the pixels l..r by t..b in c, each pixel once: the top and bottom rows,
// then the sides between them. Bounds turned inside out, as the bands of a box too small for them
// cross, outline nothing.
func outline(dst *image.RGBA, l, t, r, b int, c color.RGBA) {
	if l > r || t > b {
		return
	}
	paint(dst, l, t, r, t, c)
	if b > t {
		paint(dst, l, b, r, b, c)
	}
	paint(dst, l, t+1, l, b-1, c)
	if r > l {
		paint(dst, r, t+1, r, b-1, c)
	}
}

// paint draws c over the pixels x0..x1 by y0..y1 that dst holds: none when x1 < x0 or y1 < y0.
func paint(dst *image.RGBA, x0, y0, x1, y1 int, c color.RGBA) {
	if x1 < x0 || y1 < y0 {
		return
	}
	draw.Draw(dst, image.Rectangle{Min: image.Pt(x0, y0), Max: image.Pt(x1+1, y1+1)}, image.NewUniform(c), image.Point{}, draw.Over)
}
