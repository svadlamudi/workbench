//go:build darwin || linux

package review

import (
	"encoding/binary"
	"image"
	"image/draw"
	"io"
)

// A JPEG's EXIF may say to turn it to show it, as a phone's photo does: the browser shows it turned
// (image-orientation: from-image), so the captures' sizes, thumbnails, spots and annotated copies
// turn it too, or a spot drawn on what the page shows would mark another region of the bytes stored.

const (
	orientNormal     = 1         // shown as stored; also what a JPEG without the tag, or bytes of none, gets
	orientMax        = 8         // the last of the eight EXIF orientations
	orientSideways   = 5         // this one and those after it swap the width and the height
	exifScanLen      = 128 << 10 // the first bytes of a JPEG its EXIF segment is looked for in
	exifOrientTag    = 0x0112
	exifShortType    = 3  // a TIFF field of 16-bit values
	tiffHeaderLen    = 8  // byte order, 42, the first IFD's offset
	tiffEntryLen     = 12 // tag, type, count, value
	jpegMarkerSOS    = 0xda
	jpegMarkerEOI    = 0xd9
	jpegMarkerAPP1   = 0xe1
	jpegMarkerTEM    = 0x01
	jpegMarkerRST0   = 0xd0
	jpegMarkerRST7   = 0xd7
	jpegSegmentStart = 2 // after the SOI marker
)

var exifHeader = []byte("Exif\x00\x00")

// jpegOrientation is the orientation a JPEG's EXIF gives it, 1 to 8 (orientNormal without one): the
// Orientation tag of the first IFD of its APP1 segment, read among its first exifScanLen bytes.
func jpegOrientation(r io.ReaderAt) int {
	head := make([]byte, exifScanLen)
	n, err := r.ReadAt(head, 0)
	if err != nil && err != io.EOF {
		return orientNormal
	}
	b := head[:n]
	if len(b) < jpegSegmentStart || b[0] != 0xff || b[1] != 0xd8 {
		return orientNormal
	}
	for i := jpegSegmentStart; i+4 <= len(b); {
		if b[i] != 0xff {
			return orientNormal
		}
		marker := b[i+1]
		switch {
		case marker == 0xff: // a fill byte
			i++
			continue
		case marker == jpegMarkerSOS || marker == jpegMarkerEOI:
			return orientNormal
		case marker == jpegMarkerTEM || marker >= jpegMarkerRST0 && marker <= jpegMarkerRST7:
			i += 2
			continue
		}
		length := int(binary.BigEndian.Uint16(b[i+2:]))
		end := i + 2 + length
		if length < 2 || end > len(b) {
			return orientNormal
		}
		if data := b[i+4 : end]; marker == jpegMarkerAPP1 && len(data) > len(exifHeader) && string(data[:len(exifHeader)]) == string(exifHeader) {
			return tiffOrientation(data[len(exifHeader):])
		}
		i = end
	}
	return orientNormal
}

// tiffOrientation is the Orientation tag of the first IFD of an EXIF block's TIFF structure, read in
// its byte order; orientNormal for a block without one, or one that does not parse.
func tiffOrientation(t []byte) int {
	if len(t) < tiffHeaderLen {
		return orientNormal
	}
	var order binary.ByteOrder
	switch string(t[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return orientNormal
	}
	ifd := int(order.Uint32(t[4:]))
	if ifd < tiffHeaderLen || ifd+2 > len(t) {
		return orientNormal
	}
	count := int(order.Uint16(t[ifd:]))
	for e := ifd + 2; count > 0 && e+tiffEntryLen <= len(t); e, count = e+tiffEntryLen, count-1 {
		if order.Uint16(t[e:]) != exifOrientTag {
			continue
		}
		if o := int(order.Uint16(t[e+8:])); order.Uint16(t[e+2:]) == exifShortType && o >= orientNormal && o <= orientMax {
			return o
		}
		return orientNormal
	}
	return orientNormal
}

// sideways reports whether an orientation swaps an image's width and height: a quarter turn, or a
// transpose.
func sideways(o int) bool { return o >= orientSideways && o <= orientMax }

// shownSize is the width and height of a w×h image as stored, shown in orientation o.
func shownSize(w, h, o int) (int, int) {
	if sideways(o) {
		return h, w
	}
	return w, h
}

// rgbaOf is img drawn into RGBA, from 0,0.
func rgbaOf(img image.Image) *image.RGBA {
	b := img.Bounds()
	dst := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(dst, dst.Rect, img, b.Min, draw.Src)
	return dst
}

// oriented is img, as stored, turned as orientation o says to show it; img itself for orientNormal.
func oriented(img *image.RGBA, o int) *image.RGBA {
	if o <= orientNormal || o > orientMax {
		return img
	}
	sw, sh := img.Rect.Dx(), img.Rect.Dy()
	dw, dh := shownSize(sw, sh, o)
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	for y := range dh {
		for x := range dw {
			sx, sy := storedAt(o, x, y, sw, sh)
			at := img.PixOffset(img.Rect.Min.X+sx, img.Rect.Min.Y+sy)
			copy(dst.Pix[dst.PixOffset(x, y):][:4], img.Pix[at:at+4])
		}
	}
	return dst
}

// storedAt is the pixel of an sw×sh image as stored that shows at x, y once turned as orientation o
// says: mirrored (2, 4), turned half round (3), transposed (5, 7), or turned a quarter (6, 8).
func storedAt(o, x, y, sw, sh int) (int, int) {
	switch o {
	case 2:
		return sw - 1 - x, y
	case 3:
		return sw - 1 - x, sh - 1 - y
	case 4:
		return x, sh - 1 - y
	case 5:
		return y, x
	case 6:
		return y, sh - 1 - x
	case 7:
		return sw - 1 - y, sh - 1 - x
	case 8:
		return sw - 1 - y, x
	}
	return x, y
}
