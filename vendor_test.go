package main

import (
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/web"
)

// monacoDir is the vendored Monaco editor, embedded with the rest of web/.
const monacoDir = "vendor/monaco-0.57.0"

// TestVendoredMonaco checks the embedded Monaco tree against its SHA256SUMS, like
// `shasum -a 256 -c SHA256SUMS` in that directory: every listed file is there byte for byte, and
// no file was added without a sum.
func TestVendoredMonaco(t *testing.T) {
	sums, err := fs.ReadFile(web.FS, monacoDir+"/SHA256SUMS")
	if err != nil {
		t.Fatal(err)
	}
	listed := map[string]bool{}
	for _, line := range strings.Split(strings.TrimSpace(string(sums)), "\n") {
		want, name, ok := strings.Cut(line, "  ")
		if !ok || len(want) != 64 || name == "" {
			t.Fatalf("bad SHA256SUMS line %q", line)
		}
		listed[name] = true
		data, err := fs.ReadFile(web.FS, monacoDir+"/"+name)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if sum := sha256.Sum256(data); hex.EncodeToString(sum[:]) != want {
			t.Errorf("%s: sha256 %x, want %s", name, sum, want)
		}
	}
	for _, need := range []string{"LICENSE", "ThirdPartyNotices.txt", "DOMPurify.LICENSE", "UPSTREAM.txt", "vs/loader.js", "vs/editor/editor.main.js"} {
		if !listed[need] {
			t.Errorf("SHA256SUMS does not list %s", need)
		}
	}
	err = fs.WalkDir(web.FS, monacoDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		if name := strings.TrimPrefix(path, monacoDir+"/"); name != "SHA256SUMS" && !listed[name] {
			t.Errorf("%s has no line in SHA256SUMS", name)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
