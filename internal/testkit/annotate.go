//go:build darwin || linux

package testkit

import (
	"image"
	"image/color"
	"image/draw"
)

// AnnotateGrey is the base the annotation tests draw on, a grey every band's colour shows on.
var AnnotateGrey = color.RGBA{R: 128, G: 128, B: 128, A: 255}

// AnnotateBase is a w×h image of AnnotateGrey.
func AnnotateBase(w, h int) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(img, img.Bounds(), image.NewUniform(AnnotateGrey), image.Point{}, draw.Src)
	return img
}
