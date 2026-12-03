//go:build darwin || linux

package testkit

import (
	"bytes"
	"image"
	"image/png"
	"testing"
	"time"
)

// ArtifactsAt is when the artifact tests' captures were taken, a second apart.
var ArtifactsAt = time.Date(2026, 10, 20, 19, 45, 11, 402915736, time.UTC)

// TestMP4 and testWebM are the first bytes of an MP4 and a WebM video, all the routes read of one.
var TestMP4 = []byte("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2mp41\x00\x00\x00\x08free")

func EncodePNG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}
