package testkit

import (
	"os"
	"path/filepath"
	"testing"
)

// WriteConfigFile writes content as config.json in a fresh directory and returns its path.
func WriteConfigFile(t *testing.T, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func ReadText(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// AssertOnlyFile fails if dir holds anything besides name, such as a leftover temporary file.
func AssertOnlyFile(t *testing.T, dir, name string) {
	t.Helper()
	ents, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(ents) != 1 || ents[0].Name() != name {
		t.Errorf("dir holds %v, want only %s", ents, name)
	}
}

// WriteProfile writes profile.json, content, in the profile folder beside the config at path.
func WriteProfile(t *testing.T, path, content string) string {
	t.Helper()
	file := filepath.Join(filepath.Dir(path), "profile", "profile.json")
	WriteFile(t, file, content)
	return file
}
