package server

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// slowGit puts a git on PATH that runs the real git, logging each run's start ("+ <args>") and end
// ("-") to the returned log; a diff logs "= diff" once git has written it, then waits pause.
func slowGit(t testing.TB, pause time.Duration) (log string) {
	t.Helper()
	real, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	bin := t.TempDir()
	log = filepath.Join(bin, "log")
	script := fmt.Sprintf("#!/bin/sh\necho \"+ $*\" >> %[1]q\n%[2]q \"$@\"\nrc=$?\ncase \" $* \" in *\" diff \"*) echo \"= diff\" >> %[1]q; sleep %.3[3]f ;; esac\necho - >> %[1]q\nexit $rc\n", log, real, pause.Seconds())
	if err := os.WriteFile(filepath.Join(bin, "git"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	return log
}

// gitLog reads slowGit's log: the most git runs at once, and the diffs run, and those written.
func gitLog(t *testing.T, log string) (most, diffs, written int) {
	t.Helper()
	data, err := os.ReadFile(log)
	if os.IsNotExist(err) {
		return 0, 0, 0 // no git ran yet
	} else if err != nil {
		t.Fatal(err)
	}
	now := 0
	for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
		if strings.HasPrefix(line, "+ ") {
			now++
			most = max(most, now)
			if strings.Contains(" "+line+" ", " diff ") {
				diffs++
			}
		} else if line == "= diff" {
			written++
		} else if line == "-" {
			now--
		}
	}
	return most, diffs, written
}

// workspaceOf makes the project a plain directory holding n repos, r0 to r<n-1>, each with f.go
// changed.
func workspaceOf(t testing.TB, n int) *Server {
	t.Helper()
	testkit.GitEnv(t)
	s, _, root := NewTestServer(t)
	for i := range n {
		dir := filepath.Join(root, fmt.Sprintf("r%d", i))
		testkit.Git(t, root, "init", "-q", "-b", "main", dir)
		testkit.WriteFile(t, filepath.Join(dir, "f.go"), "1\n")
		testkit.Git(t, dir, "add", "-A")
		testkit.Git(t, dir, "commit", "-q", "-m", "init")
		testkit.WriteFile(t, filepath.Join(dir, "f.go"), "2\n")
	}
	s.Projects["p"].Index()
	return s
}

// Changes reads the repos at once, at most changesWorkers at a time, and answers them in order.
func TestProjectChanges_ReposAtOnce(t *testing.T) {
	for _, tc := range []struct {
		repos            int
		mostMin, mostMax int
		files            []string
	}{
		{1, 1, 1, []string{"r0/f.go"}},
		{3, 2, 3, []string{"r0/f.go", "r1/f.go", "r2/f.go"}},
		{8, 7, 8, []string{"r0/f.go", "r1/f.go", "r2/f.go", "r3/f.go", "r4/f.go", "r5/f.go", "r6/f.go", "r7/f.go"}},
		{9, 2, 8, []string{"r0/f.go", "r1/f.go", "r2/f.go", "r3/f.go", "r4/f.go", "r5/f.go", "r6/f.go", "r7/f.go", "r8/f.go"}},
	} {
		t.Run(fmt.Sprint(tc.repos), func(t *testing.T) {
			s := workspaceOf(t, tc.repos)
			log := slowGit(t, 100*time.Millisecond)
			pc := s.Projects["p"].Changes("")
			most, _, _ := gitLog(t, log)
			var files, repos []string
			for _, f := range pc.Files {
				files = append(files, filepath.ToSlash(f.Rel)+" "+f.Status+" "+f.Repo)
			}
			for _, r := range pc.Repos {
				repos = append(repos, r.Path+" "+r.Base+" "+r.Branch)
			}
			var wantFiles, wantRepos []string
			for i, f := range tc.files {
				wantFiles = append(wantFiles, f+" M r"+fmt.Sprint(i))
				wantRepos = append(wantRepos, fmt.Sprintf("r%d main main", i))
			}
			if pc.Base != "main" || !reflect.DeepEqual(files, wantFiles) || !reflect.DeepEqual(repos, wantRepos) {
				t.Errorf("base %q files %q repos %q\nwant files %q repos %q", pc.Base, files, repos, wantFiles, wantRepos)
			}
			if most < tc.mostMin || most > tc.mostMax {
				t.Errorf("%d git runs at once, want %d to %d", most, tc.mostMin, tc.mostMax)
			}
		})
	}
}

// SharedChanges: calls at once share a read; a call while one is out waits for the next read, so
// it sees what changed before it asked, and the calls waiting with it share that read.
func TestSharedChanges(t *testing.T) {
	t.Run("calls at once share one read, and one more", func(t *testing.T) {
		s := workspaceOf(t, 1)
		log := slowGit(t, 300*time.Millisecond)
		p := s.Projects["p"]
		var wg sync.WaitGroup
		got := make([]string, 6)
		for i := range got {
			wg.Add(1)
			go func() { defer wg.Done(); got[i] = filepath.ToSlash(p.SharedChanges("").Files[0].Rel) }()
		}
		wg.Wait()
		_, diffs, _ := gitLog(t, log)
		if want := []string{"r0/f.go", "r0/f.go", "r0/f.go", "r0/f.go", "r0/f.go", "r0/f.go"}; !reflect.DeepEqual(got, want) || diffs > 2 {
			t.Errorf("answers %q from %d reads, want %q from at most 2", got, diffs, want)
		}
	})
	t.Run("a call while a read is out sees what changed before it asked", func(t *testing.T) {
		s := workspaceOf(t, 1)
		log := slowGit(t, 300*time.Millisecond)
		p, root := s.Projects["p"], s.Projects["p"].Cfg.Path
		first := make(chan int)
		go func() { first <- len(p.SharedChanges("").Files) }()
		// once the first read's diff is written, f.go is put back as committed, then two more calls
		for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) {
			if _, _, written := gitLog(t, log); written > 0 || time.Now().After(deadline) {
				break
			}
		}
		testkit.WriteFile(t, filepath.Join(root, "r0", "f.go"), "1\n")
		var wg sync.WaitGroup
		later := make([]int, 2)
		for i := range later {
			wg.Add(1)
			go func() { defer wg.Done(); later[i] = len(p.SharedChanges("").Files) }()
		}
		wg.Wait()
		_, diffs, _ := gitLog(t, log)
		if got := []int{<-first, later[0], later[1], diffs}; !reflect.DeepEqual(got, []int{1, 0, 0, 2}) {
			t.Errorf("first, later answers' files and reads = %v, want [1 0 0 2]", got)
		}
	})
}

// BenchmarkProjectChanges times GET /api/changes's read of a review space's 8 repos, each with a
// file changed: as git runs here, and with each diff taking 200ms more (a big tree), where the waves
// of workers show.
func BenchmarkProjectChanges(b *testing.B) {
	for _, pause := range []time.Duration{0, 200 * time.Millisecond} {
		b.Run(fmt.Sprint("diff+", pause), func(b *testing.B) {
			s := workspaceOf(b, 8)
			if pause > 0 {
				slowGit(b, pause)
			}
			p := s.Projects["p"]
			for b.Loop() {
				if pc := p.Changes(""); len(pc.Files) != 8 {
					b.Fatalf("%d files", len(pc.Files))
				}
			}
		})
	}
}
