package main

import (
	"maps"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// mkStackRepo makes a folder that looks like a worktree to stackGroups: its .git a file, as a
// worktree's is, or a folder, as a clone's is.
func mkStackRepo(t *testing.T, dir string, clone bool) {
	t.Helper()
	if clone {
		if err := os.MkdirAll(filepath.Join(dir, ".git"), 0o755); err != nil {
			t.Fatal(err)
		}
		return
	}
	writeFile(t, filepath.Join(dir, ".git"), "gitdir: /nowhere\n")
}

func mkDirs(t *testing.T, dirs ...string) {
	t.Helper()
	for _, d := range dirs {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
}

func TestStackOf(t *testing.T) {
	spaces := filepath.Join(realTempDir(t), "ws")
	parent, stack := filepath.Join(spaces, "ACME-12"), filepath.Join(spaces, "ACME-12-stack")
	g4 := filepath.Join(stack, "G4")
	mkDirs(t, parent, filepath.Join(g4, "api", "pkg"), filepath.Join(spaces, "BETA-3-stack", "G1"))
	want := stackRef{Key: "ACME-12", Parent: parent, Group: "G4", Path: g4}
	for _, path := range []string{g4, g4 + "/", filepath.Join(g4, "api"), filepath.Join(g4, "api", "pkg", "x.go"), filepath.Join(stack, "G4", "..", "G4")} {
		if got, ok := stackOf(spaces, path); !ok || got != want {
			t.Errorf("stackOf(%s) = %+v %v, want %+v", path, got, ok, want)
		}
	}
	for _, path := range []string{stack, parent, filepath.Join(parent, "api"), filepath.Join(stack, ".trash", "api"), filepath.Join(spaces, "BETA-3-stack", "G1"),
		filepath.Join(spaces, "-stack", "G1"), spaces, filepath.Dir(spaces), "ws/ACME-12-stack/G4", filepath.Join(spaces, "..", "elsewhere", "ACME-12-stack", "G4")} {
		if got, ok := stackOf(spaces, path); ok {
			t.Errorf("stackOf(%s) = %+v, want none", path, got)
		}
	}
	if _, ok := stackOf("ws", g4); ok {
		t.Error("a relative spaces_dir found a stack")
	}
}

func TestStackGroups(t *testing.T) {
	spaces := filepath.Join(realTempDir(t), "ws")
	stack := filepath.Join(spaces, "ACME-12-stack")
	for _, g := range []string{"G10", "G2", "G1"} {
		mkStackRepo(t, filepath.Join(stack, g, "api"), false)
	}
	mkStackRepo(t, filepath.Join(stack, "G2", "web"), true)
	mkStackRepo(t, filepath.Join(stack, ".old", "api"), false)
	mkDirs(t, filepath.Join(stack, "logs"), filepath.Join(stack, "launch", "plain"), filepath.Join(stack, "G1", "notes"))
	writeFile(t, filepath.Join(stack, "go.work"), "go 1.24\n")
	writeFile(t, filepath.Join(stack, "G3"), "a file, not a group\n")
	got := stackGroups(spaces, "ACME-12")
	want := []stackGroupDir{
		{Group: "G1", Path: filepath.Join(stack, "G1"), Repos: []string{"api"}},
		{Group: "G2", Path: filepath.Join(stack, "G2"), Repos: []string{"api", "web"}},
		{Group: "G10", Path: filepath.Join(stack, "G10"), Repos: []string{"api"}},
	}
	if !slices.EqualFunc(got, want, func(a, b stackGroupDir) bool {
		return a.Group == b.Group && a.Path == b.Path && slices.Equal(a.Repos, b.Repos)
	}) {
		t.Errorf("stackGroups = %+v, want %+v", got, want)
	}
	if got := stackGroups(spaces, "BETA-3"); len(got) != 0 {
		t.Errorf("no stack: %+v", got)
	}
}

func TestNaturalCompare(t *testing.T) {
	names := []string{"G10", "b", "G2", "G1", "G02", "a10", "a9", "G", "G1b", "G1a"}
	slices.SortFunc(names, naturalCompare)
	if want := []string{"G", "G1", "G1a", "G1b", "G2", "G02", "G10", "a9", "a10", "b"}; !slices.Equal(names, want) {
		t.Errorf("sorted %q, want %q", names, want)
	}
}

func TestStackNameAndKeyHint(t *testing.T) {
	for _, c := range []struct{ key, group, branch, name, hint string }{
		{"ACME-12", "G4", "me/ACME-12-widget-sync", "widget-sync", ""},
		{"ACME-12", "G5", "me/acme-12-lower-case", "lower-case", ""},
		{"ACME-12", "G6", "me/nt-acme12-quiet-hours", "quiet-hours", ""},
		{"ACME-12", "G7", "me/ACME-9-restore-id", "restore-id", "ACME-9"},
		{"ACME-12", "G8", "no-owner-branch", "no-owner-branch", ""},
		{"ACME-12", "G9", "", "G9", ""},
		{"ACME-12", "G10", "me/ACME-12", "ACME-12", ""},
		{"ACME-12", "G11", "me/ACME-12-", "G11", ""},
		{"ACME-12", "G12", "me/ACME-12-fix-ACME-31-too", "fix-ACME-31-too", "ACME-31"},
		{"nt-acme-tidy", "G1", "me/nt-acme-tidy-first-cut", "first-cut", ""},
	} {
		if got := stackName(c.key, c.group, c.branch); got != c.name {
			t.Errorf("stackName(%s, %s, %s) = %q, want %q", c.key, c.group, c.branch, got, c.name)
		}
		if got := stackKeyHint(c.key, c.branch); got != c.hint {
			t.Errorf("stackKeyHint(%s, %s) = %q, want %q", c.key, c.branch, got, c.hint)
		}
	}
}

// discoveredProjects are the auto projects of s: each one's name and path, by its id.
func discoveredProjects(s *server) map[string][2]string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[string][2]string{}
	for id, p := range s.projects {
		if p.cfg.Auto {
			out[id] = [2]string{p.cfg.Name, p.cfg.Path}
		}
	}
	return out
}

func TestDiscoverStackGroups(t *testing.T) {
	spaces := filepath.Join(realTempDir(t), "ws")
	parent, stack, lone := filepath.Join(spaces, "ACME-12"), filepath.Join(spaces, "ACME-12-stack"), filepath.Join(spaces, "BETA-3-stack")
	mkDirs(t, parent, filepath.Join(stack, "logs"))
	mkStackRepo(t, filepath.Join(stack, "G1", "api"), false)
	mkStackRepo(t, filepath.Join(stack, "G2", "api"), false)
	mkStackRepo(t, filepath.Join(lone, "G1", "api"), false)
	s := serverWith(&config{SpacesDir: spaces, Discover: []string{filepath.Join(spaces, "*")}})
	s.discover()
	want := map[string][2]string{
		"acme-12":          {"ACME-12", parent},
		"acme-12-stack-g1": {"ACME-12-stack/G1", filepath.Join(stack, "G1")},
		"acme-12-stack-g2": {"ACME-12-stack/G2", filepath.Join(stack, "G2")},
		"beta-3-stack":     {"BETA-3-stack", lone},
	}
	if got := discoveredProjects(s); !maps.Equal(got, want) {
		t.Fatalf("discovered %v, want %v", got, want)
	}

	rec := httptest.NewRecorder()
	s.handleProjects(rec, httptest.NewRequest("GET", "/api/projects", nil))
	infos := decode[[]struct {
		ID    string     `json:"id"`
		Stack *stackInfo `json:"stack"`
	}](t, rec)
	stacks := map[string]*stackInfo{}
	for _, p := range infos {
		stacks[p.ID] = p.Stack
	}
	if g := stacks["acme-12-stack-g2"]; g == nil || *g != (stackInfo{Key: "ACME-12", Parent: parent, Group: "G2"}) {
		t.Errorf("the group's stack: %+v", g)
	}
	for _, id := range []string{"acme-12", "beta-3-stack"} {
		if stacks[id] != nil {
			t.Errorf("%s has a stack: %+v", id, stacks[id])
		}
	}

	if err := os.RemoveAll(filepath.Join(stack, "G2")); err != nil {
		t.Fatal(err)
	}
	s.discover()
	delete(want, "acme-12-stack-g2")
	if got := discoveredProjects(s); !maps.Equal(got, want) {
		t.Fatalf("after G2 went: %v, want %v", got, want)
	}

	if err := os.RemoveAll(parent); err != nil {
		t.Fatal(err)
	}
	s.discover()
	want = map[string][2]string{"acme-12-stack": {"ACME-12-stack", stack}, "beta-3-stack": {"BETA-3-stack", lone}}
	if got := discoveredProjects(s); !maps.Equal(got, want) {
		t.Fatalf("after the ticket's space went: %v, want %v", got, want)
	}
}
