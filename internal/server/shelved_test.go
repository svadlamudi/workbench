package server

import "testing"

func TestShelvedFoldersAreNoWorkspaces(t *testing.T) {
	for name, want := range map[string]bool{
		".git": true, "_archive": true, "archive": true, "Archive": true,
		"PROJ-12": false, "nt-api-cleanup": false, "archive-tool": false,
	} {
		if got := shelved(name); got != want {
			t.Errorf("shelved(%q) = %v, want %v", name, got, want)
		}
	}
}
