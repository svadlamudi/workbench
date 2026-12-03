package testkit

import (
	"os"
	"path/filepath"
	"testing"
)

func FixtureTranscript(name string) string {
	return filepath.Join("testdata", "dashboard", "transcripts", name)
}

func AppendTranscript(t *testing.T, path, content string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(content); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}
