//go:build darwin || linux

package testkit

import (
	"net/url"
	"os"
	"path/filepath"
	"testing"
)

const PROpen = "https://github.com/example/web/pull/12"
const PRDraftGHE = "https://ghe.example.com/team/app/pull/3"

func PRFixture(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", "prs", name))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func PRQueryOf(urls ...string) string { return "/api/prs?" + url.Values{"url": urls}.Encode() }
