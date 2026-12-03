//go:build darwin || linux

package testkit

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// AttachNow is when the attachment tests keep their images: on 2026-10-19.
var AttachNow = time.Date(2026, 10, 19, 9, 30, 0, 0, time.Local)

// TestWebP is a 1×1 lossless WebP image, which the stdlib cannot encode.
var TestWebP = []byte("RIFF\x1a\x00\x00\x00WEBPVP8L\x0d\x00\x00\x00\x2f\x00\x00\x00\x10\x07\x10\x11\x11\x88\x88\xfe\x07\x00")

// TestImage is a w×h image of a type the stdlib encodes: png, jpeg or gif.
func TestImage(t *testing.T, kind string, w, h int) []byte {
	t.Helper()
	img := image.NewPaletted(image.Rect(0, 0, w, h), color.Palette{color.Black, color.White})
	img.SetColorIndex(0, 0, 1)
	var b bytes.Buffer
	var err error
	switch kind {
	case "png":
		err = png.Encode(&b, img)
	case "jpeg":
		err = jpeg.Encode(&b, img, nil)
	case "gif":
		err = gif.Encode(&b, img, nil)
	default:
		t.Fatalf("no %s images", kind)
	}
	if err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// StdinRecorder writes a stand-in to dir that appends what it reads on stdin to stdin.log, a record
// per call ended by \036, then runs the shell script standin with its arguments. It returns the
// stand-in's argv, the environment it needs and a reader of its records.
func StdinRecorder(t *testing.T, dir, standin string) (argv, env []string, records func() []string) {
	t.Helper()
	script := filepath.Join(dir, "stdin-recorder.sh")
	WriteFile(t, script, "#!/bin/sh\n{ cat; printf '\\036'; } >> \"$STDIN_LOG\"\nexec /bin/sh \"$STDIN_STANDIN\" \"$@\"\n")
	log := filepath.Join(dir, "stdin.log")
	return []string{"/bin/sh", script}, []string{"STDIN_LOG=" + log, "STDIN_STANDIN=" + standin}, func() []string {
		data, err := os.ReadFile(log)
		if os.IsNotExist(err) {
			return nil
		}
		if err != nil {
			t.Fatal(err)
		}
		return strings.Split(strings.TrimSuffix(string(data), "\x1e"), "\x1e")
	}
}

// claudeStdin is the line a claude stand-in read on stdin, as the test reads it.
type claudeStdin struct {
	Type    string `json:"type"`
	Message struct {
		Role    string `json:"role"`
		Content []struct {
			Type   string `json:"type"`
			Text   string `json:"text"`
			Source *struct {
				Type      string `json:"type"`
				MediaType string `json:"media_type"`
				Data      string `json:"data"`
			} `json:"source"`
		} `json:"content"`
	} `json:"message"`
}

// ReadClaudeStdin decodes a record of StdinRecorder: one line of JSON.
func ReadClaudeStdin(t *testing.T, record string) claudeStdin {
	t.Helper()
	if strings.Count(record, "\n") != 1 || !strings.HasSuffix(record, "\n") {
		t.Fatalf("stdin is not one line: %q", record)
	}
	var line claudeStdin
	if err := json.Unmarshal([]byte(record), &line); err != nil {
		t.Fatalf("stdin %q: %v", record, err)
	}
	return line
}
