package tickets

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// holdGit has the makings' git hold the worktree add of the group and repo named in which ("G1/api")
// until stopAt lets it go. Each worktree add notes in trace, with the time, its start, its every open
// and read of the FIFOs and its exec of git; stopAt notes its own, for a hold never reached.
func (s *breakupEnv) holdGit(t *testing.T) (which, held, gate, trace string) {
	t.Helper()
	git, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	hold := filepath.Join(s.Root, "breakup-hold") // apart from the ticket env's own board gate
	if err := os.MkdirAll(hold, 0o755); err != nil {
		t.Fatal(err)
	}
	which, held, gate, trace = filepath.Join(hold, "which"), filepath.Join(hold, "held"), filepath.Join(hold, "gate"), filepath.Join(hold, "git.trace")
	for _, f := range []string{held, gate} {
		if testkit.Exists(f) {
			continue
		}
		if err := syscall.Mkfifo(f, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	textx.WriteScript(t, filepath.Join(s.Bin, "git"), holdGitScript, "TRACE", trace, "WHICH", which, "HELD", held, "GATE", gate, "GIT", git)
	return which, held, gate, trace
}

const holdGitScript = `#!/bin/sh
case "$*" in *'worktree add'*)
	note() { echo "$(date +%T) git $$ $*" >> TRACE; }
	note "start $*"
	w=$(cat WHICH 2>/dev/null)
	note "which $w"
	if [ -n "$w" ]; then
		case "$*" in *"/$w "*)
			note "opening held"
			echo > HELD
			note "wrote held, opening gate"
			read x < GATE
			note "read gate: $?" ;;
		esac
	fi
	note "exec git" ;;
esac
exec GIT "$@"
`

// note adds what the test did, with the time, to the hold's trace.
func note(trace, what string) {
	if f, err := os.OpenFile(trace, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
		fmt.Fprintf(f, "%s test %s\n", time.Now().Format("15:04:05.000"), what)
		f.Close()
	}
}

// goArgs is what a record's Open is given, nil without one.
func goArgs(g *activity.Go) map[string]string {
	if g == nil {
		return nil
	}
	var args map[string]string
	_ = json.Unmarshal(g.Args, &args)
	return args
}

// What is left after a making names the repos each made group was made in, sorted: a group stacked
// after it starts on it there.
func TestBreakupAfterNamesTheReposOfMadeGroups(t *testing.T) {
	t.Parallel()
	e := newBreakupEnv(t)
	first := e.stopAt(t, "G1/web", map[string]any{"ws": e.space, "mode": "stacked", "pieces": []any{
		piece("Both", "web/ui.js", "api/cache.go"),
		piece("Store", "api/store.go"),
	}})
	rec := testkit.Call(t, e.Mux, "GET", "/api/stacks/breakup?ws="+e.space+"&after="+first.ID, nil)
	ans := testkit.Decode[breakupChanges](t, rec)
	if want := (&breakupAfter{Job: first.ID, Mode: "stacked", Made: []breakupMadeGroup{{ID: "G1", Title: "Both", Repos: []string{"api", "web"}}}, Next: "G2"}); rec.Code != http.StatusOK || !reflect.DeepEqual(ans.After, want) {
		t.Errorf("after G1: %d %+v, want %+v", rec.Code, ans.After, want)
	}
}

// What is left of a file names the made groups holding part of it, in their order; a file
// none took part of, or one taken whole, names none.
func TestBreakupLeftMade(t *testing.T) {
	file := func(path string, ids ...string) breakupFile {
		f := breakupFile{Path: path, Add: 2 * len(ids)}
		for _, id := range ids {
			f.Hunks = append(f.Hunks, breakupHunk{ID: id, Lines: 2, Add: 2})
		}
		return f
	}
	files := []breakupFile{file("a.go", "a1", "a2", "a3"), file("b.go", "b1", "b2"), file("c.go", "c1"), file("d.go", "d1", "d2")}
	for _, c := range []struct {
		name string
		made []breakupPieceIn
		want []string
	}{
		{name: "none made", want: []string{"a.go []", "b.go []", "c.go []", "d.go []"}},
		{name: "a change of a file", made: []breakupPieceIn{{Title: "G1", Hunks: map[string][]string{"a.go": {"a1"}}}},
			want: []string{"a.go [G1]", "b.go []", "c.go []", "d.go []"}},
		{name: "one change left of two", made: []breakupPieceIn{{Title: "G1", Hunks: map[string][]string{"b.go": {"b2"}}}},
			want: []string{"a.go []", "b.go [G1]", "c.go []", "d.go []"}},
		{name: "two groups", made: []breakupPieceIn{
			{Title: "G1", Hunks: map[string][]string{"a.go": {"a1", "a2"}, "d.go": {"d1"}}},
			{Title: "G2", Files: []string{"c.go"}, Hunks: map[string][]string{"a.go": {"a3:1-1"}}}},
			want: []string{"a.go [G1 G2]", "b.go []", "d.go [G1]"}},
		{name: "taken whole", made: []breakupPieceIn{{Title: "G1", Files: []string{"b.go"}}, {Title: "G2", Hunks: map[string][]string{"d.go": {"d1", "d2"}}}},
			want: []string{"a.go []", "c.go []"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			var got []string
			for _, f := range breakupLeft(files, c.made) {
				got = append(got, fmt.Sprintf("%s %v", f.Path, f.Made))
			}
			if !reflect.DeepEqual(got, c.want) {
				t.Errorf("left: %q, want %q", got, c.want)
			}
		})
	}
}

// stopAt starts a making and stops it while it adds the worktree at ("G1/api"): it ends stopped once
// that group is made.
func (s *breakupEnv) stopAt(t *testing.T, at string, body map[string]any) activity.Record {
	t.Helper()
	which, held, gate, trace := s.holdGit(t)
	testkit.WriteFile(t, which, at)
	defer os.Remove(which)
	code, r := s.started(t, "/api/stacks/breakup", body)
	if code != http.StatusAccepted {
		t.Fatalf("making: %d %+v", code, r)
	}
	note(trace, "started "+r.ID+", opening held")
	reached := make(chan struct{})
	go func() {
		_, _ = os.ReadFile(held)
		note(trace, "read held")
		close(reached)
	}()
	for waited := false; !waited; {
		select {
		case <-reached:
			waited = true
		case <-time.After(20 * time.Millisecond):
			if got, _, _ := activity.JobsOf(s.Srv).Get(r.ID); got.State != activity.StateQueued && got.State != activity.StateRunning {
				_ = os.WriteFile(held, nil, 0o600) // lets the reader go
				steps, _ := os.ReadFile(trace)
				t.Fatalf("the making ended before it made %s: %+v %s\nthe hold's steps:\n%s", at, faceOf(got), got.Job.Result, steps)
			}
		}
	}
	if rec := testkit.Call(t, s.Mux, "POST", "/api/activity/"+r.ID+"/stop", nil); rec.Code >= 300 {
		t.Fatalf("stop: %d %s", rec.Code, rec.Body)
	}
	note(trace, "stopped, opening gate")
	if err := os.WriteFile(gate, []byte("go\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	note(trace, "wrote gate")
	r = endsOf(s.Srv).wait(t, r.ID)
	if r.State != activity.StateStopped {
		steps, _ := os.ReadFile(trace)
		t.Fatalf("making: %+v %s\nthe hold's steps:\n%s", faceOf(r), r.Job.Result, steps)
	}
	return r
}

// left reads GET /api/stacks/breakup?after=job: its status, each file as "<path> +add −del" and its
// changes' ids (as n, by s.ids' numbers of the full list) with what is free of them, and its after.
func (s *hunkEnv) left(t *testing.T, job string, all map[string]breakupFile) (int, []string, *breakupAfter, string) {
	t.Helper()
	rec := testkit.Call(t, s.Mux, "GET", "/api/stacks/breakup?ws="+s.space+"&after="+job, nil)
	if rec.Code != http.StatusOK {
		return rec.Code, nil, nil, refusal(rec.Body.Bytes())
	}
	ans := testkit.Decode[breakupChanges](t, rec)
	var files []string
	for _, f := range ans.Files {
		line := fmt.Sprintf("%s +%d −%d", f.Path, f.Add, f.Del)
		for _, h := range f.Hunks {
			n := 0
			for k, o := range all[f.Path].Hunks {
				if o.ID == h.ID {
					n = k + 1
				}
			}
			line += fmt.Sprintf(" %d", n)
			if h.Free != nil {
				line += fmt.Sprint(h.Free)
			}
		}
		if f.Made != nil {
			line += " made " + strings.Join(f.Made, " ")
		}
		files = append(files, line)
	}
	for _, r := range ans.Repos {
		files = append(files, fmt.Sprintf("repo %s %d", r.Repo, r.Files))
	}
	return rec.Code, files, ans.After, ""
}

// Break up what is left: a making stopped after G1 says what G1 took; the changes after it are the
// workspace's less those, a change cut keeping the lines G1 left free; a making of them comes after
// G1, and one after that after both. Stacked, the new groups stack on the made ones, the last holding
// the workspace's files; Separate, each starts on the base with its own changes alone.
func TestBreakupWhatIsLeft(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		mode               string
		g3Base, g4Base     string // the branch G3 and G4 start on in api
		g3M, g4M, g4Blk    func(ws string) string
		g1Blk              string
		madeTwo, madeTwoAt string
	}{
		{mode: "stacked", g3Base: "me/ACME-12-first", g4Base: "me/ACME-12-rest-of-m",
			g3M:   func(string) string { return mGo(map[int]string{2: "L2", 5: "L5"}) },
			g4M:   func(ws string) string { return testkit.ReadText(t, filepath.Join(ws, "api", "m.go")) },
			g4Blk: func(ws string) string { return testkit.ReadText(t, filepath.Join(ws, "api", "blk.go")) },
			g1Blk: "a\n1\n2\nz\n"},
		{mode: "separate",
			g3M:   func(string) string { return mGo(map[int]string{5: "L5"}) },
			g4M:   func(string) string { return mGo(map[int]string{9: "L9"}) },
			g4Blk: func(string) string { return "a\n3\nz\n" },
			g1Blk: "a\n1\n2\nz\n"},
	} {
		t.Run(c.mode, func(t *testing.T) {
			t.Parallel()
			s := newHunkEnv(t)
			all := s.changes(t)
			m := func(nums ...string) []string { return s.ids(t, all, "api/m.go", nums...) }
			blk := func(nums ...string) []string { return s.ids(t, all, "api/blk.go", nums...) }
			first := s.stopAt(t, "G1/api", map[string]any{"ws": s.space, "mode": c.mode, "pieces": []any{
				map[string]any{"title": "First", "files": []string{"api/one.go"}, "hunks": map[string][]string{"api/m.go": m("1"), "api/blk.go": blk("1:1-2")}},
				piece("Web", "web/w.js"),
				map[string]any{"title": "Rest", "hunks": map[string][]string{"api/m.go": m("2", "3")}},
			}})
			var ans breakupAnswer
			if err := json.Unmarshal(first.Job.Result, &ans); err != nil || len(ans.Groups) != 1 {
				t.Fatalf("first: %s", first.Job.Result)
			}
			if !ans.Rest {
				t.Errorf("first: rest %v, want true", ans.Rest)
			}
			if got, want := ans.Groups[0].Took, (&breakupTook{Files: []string{"api/one.go"}, Hunks: map[string][]string{"api/m.go": m("1"), "api/blk.go": blk("1:1-2")}}); !reflect.DeepEqual(got, want) {
				t.Errorf("what G1 took: %+v, want %+v", got, want)
			}

			code, files, after, _ := s.left(t, first.ID, all)
			want := []string{"api/big.go +201 −201", "api/bin.dat +0 −0", "api/blk.go +3 −0 1[[3 3]] made G1", "api/link +1 −0", "api/m.go +2 −2 2 3 made G1",
				"api/new.go +3 −0 1", "api/old.go +0 −1", "api/run.sh +0 −0", "web/w.js +2 −2 1 2", "repo api 8", "repo web 1"}
			if code != http.StatusOK || !reflect.DeepEqual(files, want) || !reflect.DeepEqual(after, &breakupAfter{Job: first.ID, Mode: c.mode, Made: []breakupMadeGroup{{ID: "G1", Title: "First", Repos: []string{"api"}}}, Next: "G2"}) {
				t.Errorf("left after G1: %d %+v\n%s\nwant\n%s", code, after, strings.Join(files, "\n"), strings.Join(want, "\n"))
			}

			second := s.stopAt(t, "G2/web", map[string]any{"ws": s.space, "mode": c.mode, "after": first.ID, "pieces": []any{
				piece("Web", "web/w.js"),
				map[string]any{"title": "Rest of m", "hunks": map[string][]string{"api/m.go": m("2")}},
			}})
			if second.Text != "Stopped: made 1 of 2 groups" || second.Job.Parts[0].Key != "G2" {
				t.Errorf("second: %+v %+v", faceOf(second), second.Job.Parts)
			}
			code, files, after, _ = s.left(t, second.ID, all)
			want = []string{"api/big.go +201 −201", "api/bin.dat +0 −0", "api/blk.go +3 −0 1[[3 3]] made G1", "api/link +1 −0", "api/m.go +2 −2 2 3 made G1",
				"api/new.go +3 −0 1", "api/old.go +0 −1", "api/run.sh +0 −0", "repo api 8", "repo web 0"}
			if code != http.StatusOK || !reflect.DeepEqual(files, want) || !reflect.DeepEqual(after, &breakupAfter{Job: second.ID, Mode: c.mode, Made: []breakupMadeGroup{{ID: "G1", Title: "First", Repos: []string{"api"}}, {ID: "G2", Title: "Web", Repos: []string{"web"}}}, Next: "G3"}) {
				t.Errorf("left after G2: %d %+v\n%s\nwant\n%s", code, after, strings.Join(files, "\n"), strings.Join(want, "\n"))
			}

			code, last, raw := s.made(t, map[string]any{"ws": s.space, "mode": c.mode, "after": second.ID, "pieces": []any{
				map[string]any{"title": "Rest of m", "hunks": map[string][]string{"api/m.go": m("2")}},
				map[string]any{"title": "Tail", "hunks": map[string][]string{"api/m.go": m("3"), "api/blk.go": blk("1:3-3")}},
			}})
			if code != http.StatusOK || last.Text != "Made 2 groups" {
				t.Fatalf("last: %d %s", code, raw)
			}
			var got breakupAnswer
			_ = json.Unmarshal(raw, &got)
			if got.Rest || got.After != second.ID {
				t.Errorf("last: rest %v after %q, want no rest, after %s", got.Rest, got.After, second.ID)
			}
			var made []string
			for _, g := range got.Groups {
				made = append(made, g.ID+" "+g.Branch+" on "+g.Bases["api"])
			}
			if want := []string{"G3 me/ACME-12-rest-of-m on " + c.g3Base, "G4 me/ACME-12-tail on " + c.g4Base}; !reflect.DeepEqual(made, want) {
				t.Errorf("made %q, want %q", made, want)
			}
			copies := map[string]string{
				"G1/api/m.go": testkit.ReadText(t, filepath.Join(s.stack, "G1", "api", "m.go")), "G1/api/blk.go": testkit.ReadText(t, filepath.Join(s.stack, "G1", "api", "blk.go")),
				"G3/api/m.go": testkit.ReadText(t, filepath.Join(s.stack, "G3", "api", "m.go")), "G4/api/m.go": testkit.ReadText(t, filepath.Join(s.stack, "G4", "api", "m.go")),
				"G4/api/blk.go": testkit.ReadText(t, filepath.Join(s.stack, "G4", "api", "blk.go")),
			}
			wantCopies := map[string]string{"G1/api/m.go": mGo(map[int]string{2: "L2"}), "G1/api/blk.go": c.g1Blk, "G3/api/m.go": c.g3M(s.space), "G4/api/m.go": c.g4M(s.space), "G4/api/blk.go": c.g4Blk(s.space)}
			if !reflect.DeepEqual(copies, wantCopies) {
				t.Errorf("copies %q\nwant %q", copies, wantCopies)
			}
		})
	}
}

// What is left is refused: after no making of the workspace, one that runs still, one cut off making a
// group, one that made none, or whose group is not as it was made; a making of it in another mode, or
// naming what a made group took.
func TestBreakupWhatIsLeftRefused(t *testing.T) {
	t.Parallel()
	s := newHunkEnv(t)
	all := s.changes(t)
	m := func(nums ...string) []string { return s.ids(t, all, "api/m.go", nums...) }
	blk := func(nums ...string) []string { return s.ids(t, all, "api/blk.go", nums...) }
	first := s.stopAt(t, "G1/api", map[string]any{"ws": s.space, "mode": "stacked", "pieces": []any{
		map[string]any{"title": "First", "files": []string{"api/one.go"}, "hunks": map[string][]string{"api/m.go": m("1"), "api/blk.go": blk("1:1-2")}},
		piece("Web", "web/w.js"),
	}})
	js := activity.JobsOf(s.Srv)
	release := make(chan struct{})
	defer close(release)
	// record is a making of ws's stack that runs until the test ends, or ends with end, its parts as given
	record := func(ws string, parts []activity.Part, end error) string {
		r, _, err := js.Start(activity.Spec{Name: breakupCreateJob, Key: "ACME-12", Text: "Making 2 groups", Place: &activity.Place{View: "stack", Ref: ws + "-stack"}},
			func(ctx context.Context, j *activity.Run) (activity.Result, error) {
				j.Parts(parts)
				if end == nil {
					<-release
				}
				return activity.Result{}, end
			})
		if err != nil {
			t.Fatal(err)
		}
		if end != nil {
			endsOf(s.Srv).wait(t, r.ID)
		}
		return r.ID
	}
	half := record(s.space, []activity.Part{{Key: "G1", State: "running"}, {Key: "G2", State: "queued"}}, errors.New("Workbench restarted before it finished"))
	none := record(s.space, []activity.Part{{Key: "G1", State: "undone"}, {Key: "G2", State: "failed"}}, errors.New("cannot commit"))
	other := record(filepath.Join(s.Spaces, "ACME-13"), []activity.Part{{Key: "G1", State: "done"}, {Key: "G2", State: "queued"}}, errors.New("stopped"))
	running := record(s.space, []activity.Part{{Key: "G1", State: "running"}, {Key: "G2", State: "queued"}}, nil)
	unkept := record(s.space, []activity.Part{{Key: "G1", State: "done"}, {Key: "G2", State: "queued"}}, errors.New("stopped"))
	proposal, _, err := js.Start(proposeSpec(s.space, "ACME-12", breakupAsk{Mode: "stacked"}), func(context.Context, *activity.Run) (activity.Result, error) {
		return activity.Result{}, errors.New("no")
	})
	if err != nil {
		t.Fatal(err)
	}
	endsOf(s.Srv).wait(t, proposal.ID)

	for _, c := range []struct {
		name, after string
		code        int
		want        string
	}{
		{"no such job", "nope", http.StatusNotFound, "nope is no making Workbench knows"},
		{"a proposal", proposal.ID, http.StatusNotFound, proposal.ID + " is no making Workbench knows"},
		{"another workspace's", other, http.StatusNotFound, other + " made groups of another workspace"},
		{"running", running, http.StatusConflict, running + " is making its groups still"},
		{"cut off making G1", half, http.StatusConflict, "G1 may be half made, as Workbench stopped: what is left cannot be told"},
		{"made none", none, http.StatusConflict, none + " made no group: break up the workspace anew"},
		{"its result not kept", unkept, http.StatusConflict, "what " + unkept + " made is not kept: break up the workspace anew"},
	} {
		if code, _, _, got := s.left(t, c.after, all); code != c.code || got != c.want {
			t.Errorf("%s: %d %q, want %d %q", c.name, code, got, c.code, c.want)
		}
	}

	for _, c := range []struct {
		name string
		body map[string]any
		code int
		want string
	}{
		{"another mode", map[string]any{"mode": "separate", "pieces": []any{piece("Web", "web/w.js")}}, http.StatusBadRequest, "G1 was made stacked: what is left breaks up stacked too"},
		{"a file G1 took", map[string]any{"pieces": []any{piece("Again", "api/one.go")}}, http.StatusBadRequest, "api/one.go is in G1 (made already) and piece 1"},
		{"a change G1 took", map[string]any{"pieces": []any{map[string]any{"title": "Again", "hunks": map[string][]string{"api/m.go": m("1")}}}}, http.StatusBadRequest, "change 1 of api/m.go is named twice"},
		{"lines G1 took", map[string]any{"pieces": []any{map[string]any{"title": "Again", "hunks": map[string][]string{"api/blk.go": blk("1:2-3")}}}}, http.StatusBadRequest, "lines of change 1 of api/blk.go are named twice"},
		{"a file G1 holds in part, whole", map[string]any{"pieces": []any{piece("Whole", "api/m.go")}}, http.StatusBadRequest, "api/m.go is whole in piece 1 and in part in G1 (made already)"},
	} {
		body := map[string]any{"ws": s.space, "mode": "stacked", "after": first.ID}
		for k, v := range c.body {
			body[k] = v
		}
		rec := testkit.Call(t, s.Mux, "POST", "/api/stacks/breakup", body)
		if got := refusal(rec.Body.Bytes()); rec.Code != c.code || got != c.want {
			t.Errorf("%s: %d %q, want %d %q", c.name, rec.Code, got, c.code, c.want)
		}
	}

	g1 := filepath.Join(s.stack, "G1", "api")
	testkit.WriteFile(t, filepath.Join(g1, "extra.go"), "package api\n")
	testkit.Git(t, g1, "add", "-A")
	testkit.Git(t, g1, "commit", "-q", "-m", "more")
	const changed = "G1 is no longer what the workspace's changes make of it (G1's branch me/ACME-12-first in api is not as it was made): break up the workspace anew"
	if code, _, _, got := s.left(t, first.ID, all); code != http.StatusConflict || got != changed {
		t.Errorf("G1 changed: %d %q, want 409 %q", code, got, changed)
	}
	rec := testkit.Call(t, s.Mux, "POST", "/api/stacks/breakup", map[string]any{"ws": s.space, "mode": "stacked", "after": first.ID, "pieces": []any{piece("Web", "web/w.js")}})
	if got := refusal(rec.Body.Bytes()); rec.Code != http.StatusConflict || got != changed {
		t.Errorf("a making after G1 changed: %d %q", rec.Code, got)
	}
}

// refusal is a refusal's words, "" for an answer that is none.
func refusal(body []byte) string {
	var no breakupRefused
	_ = json.Unmarshal(body, &no)
	return no.Error
}

// What is free of a change of lines lines that a made group took refs of.
func TestBreakupFree(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		lines int
		refs  []breakupRef
		free  [][2]int
		left  bool
	}{
		{3, nil, nil, true},
		{3, []breakupRef{{id: "a"}}, nil, false},
		{0, []breakupRef{{id: "a"}}, nil, false},
		{3, []breakupRef{{id: "a", from: 1, to: 2}}, [][2]int{{3, 3}}, true},
		{3, []breakupRef{{id: "a", from: 2, to: 2}}, [][2]int{{1, 1}, {3, 3}}, true},
		{3, []breakupRef{{id: "a", from: 1, to: 1}, {id: "a", from: 3, to: 3}}, [][2]int{{2, 2}}, true},
		{3, []breakupRef{{id: "a", from: 1, to: 3}}, nil, false},
		{5, []breakupRef{{id: "a", from: 2, to: 3}, {id: "a", from: 3, to: 4}}, [][2]int{{1, 1}, {5, 5}}, true},
	} {
		if free, left := breakupFree(c.lines, c.refs); !reflect.DeepEqual(free, c.free) || left != c.left {
			t.Errorf("breakupFree(%d, %+v) = %v %v, want %v %v", c.lines, c.refs, free, left, c.free, c.left)
		}
	}
}

// A proposal of what a making left: Claude gets the workspace less what the made groups took, the
// files they took whole gone from its prompt and patches; a piece naming what they took has it
// dropped; its record keeps what it was asked, after included. After no making of the workspace it is
// refused at once.
func TestBreakupProposeWhatIsLeft(t *testing.T) {
	t.Parallel()
	rest := func(hunks map[string][]string, files ...string) breakupProposed {
		return breakupProposed{Title: breakupRestTitle, Files: files, Hunks: hunks, Why: "The files the proposal left out."}
	}
	for _, c := range []struct {
		name    string
		g1      func(readme string) map[string]any // G1's piece, given api/README's change's id
		want    func(readme string) []breakupProposed
		patches string
		absent  string // from the prompt
	}{
		{name: "G1 took files whole",
			g1: func(string) map[string]any { return piece("Cache", "api/cache.go", "api/cache_test.go") },
			want: func(string) []breakupProposed {
				return []breakupProposed{{Title: "Part 1", Files: []string{"web/README"}, Why: "Docs."}, rest(nil, "api/README", "api/store.go", "web/ui.js")}
			},
			patches: "./api/README.patch ./api/store.go.patch ./web/README.patch ./web/ui.js.patch ", absent: "api/cache.go"},
		{name: "G1 took a line of a change",
			g1: func(readme string) map[string]any {
				return map[string]any{"title": "Readme y", "hunks": map[string][]string{"api/README": {readme + ":1-1"}}}
			},
			want: func(readme string) []breakupProposed {
				return []breakupProposed{{Title: "Add the token cache", Files: []string{"api/cache.go"}, Why: "The cache alone."}, {Title: "Part 2", Files: []string{"web/README"}, Why: "Docs."},
					rest(map[string][]string{"api/README": {readme + ":2-2"}}, "api/cache_test.go", "api/store.go", "web/ui.js")}
			},
			patches: "./api/README.patch ./api/cache.go.patch ./api/cache_test.go.patch ./api/store.go.patch ./web/README.patch ./web/ui.js.patch "},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			e, _, log := proposeEnv(t)
			rec := testkit.Call(t, e.Mux, "GET", "/api/stacks/breakup?ws="+e.space, nil)
			readme := ""
			for _, f := range testkit.Decode[breakupChanges](t, rec).Files {
				if f.Path == "api/README" && len(f.Hunks) == 1 {
					readme = f.Hunks[0].ID
				}
			}
			first := e.stopAt(t, "G1/api", map[string]any{"ws": e.space, "mode": "stacked", "pieces": []any{c.g1(readme), piece("UI", "web/ui.js")}})
			asked := testkit.Call(t, e.Mux, "POST", "/api/stacks/breakup/propose", map[string]any{"ws": e.space, "mode": "stacked", "after": first.ID})
			started := testkit.Decode[struct {
				Job activity.Record `json:"job"`
			}](t, asked)
			job := started.Job.ID
			if asked.Code != http.StatusAccepted || job == "" {
				t.Fatalf("propose: %d %s", asked.Code, asked.Body)
			}
			if got, want := goArgs(started.Job.Go), (map[string]string{"path": e.space, "after": first.ID}); !reflect.DeepEqual(got, want) {
				t.Errorf("its record's Open while it runs: %v, want %v", got, want)
			}
			events := e.events(t, job)
			var got breakupProposal
			if done := events[len(events)-1]; done.OK == nil || !*done.OK || done.Data == nil || json.Unmarshal(*done.Data, &got) != nil {
				t.Fatalf("done: %+v", done)
			}
			if want := (breakupProposal{Note: "Split by layer; check the build.", Pieces: c.want(readme)}); !reflect.DeepEqual(got, want) {
				t.Errorf("proposal\n%+v\nwant\n%+v", got, want)
			}
			call := lastCall(t, log)
			if call.patches != c.patches {
				t.Errorf("the patches Claude may read: %q, want %q", call.patches, c.patches)
			}
			if c.absent != "" && strings.Contains(call.stdin, c.absent) || !strings.Contains(call.stdin, "A api/store.go") {
				t.Errorf("the prompt, want api/store.go and no %q:\n%s", c.absent, call.stdin)
			}
			r := endsOf(e.Srv).wait(t, job)
			var result struct {
				Ask breakupAsk `json:"ask"`
			}
			if err := json.Unmarshal(r.Job.Result, &result); err != nil || result.Ask != (breakupAsk{Mode: "stacked", After: first.ID}) {
				t.Errorf("its record's ask: %+v (%v)", result.Ask, err)
			}
			if got, want := goArgs(r.Go), (map[string]string{"path": e.space, "after": first.ID, "breakup": job}); !reflect.DeepEqual(got, want) {
				t.Errorf("its record's Open once suggested: %v, want %v", got, want)
			}
			whole := testkit.Decode[struct {
				Job activity.Record `json:"job"`
			}](t, testkit.Call(t, e.Mux, "POST", "/api/stacks/breakup/propose", map[string]any{"ws": e.space, "mode": "stacked"}))
			if got, want := goArgs(whole.Job.Go), (map[string]string{"path": e.space}); !reflect.DeepEqual(got, want) {
				t.Errorf("a whole workspace's proposal's Open while it runs: %v, want %v", got, want)
			}
			endsOf(e.Srv).wait(t, whole.Job.ID)
			rec = testkit.Call(t, e.Mux, "POST", "/api/stacks/breakup/propose", map[string]any{"ws": e.space, "mode": "stacked", "after": "nope"})
			if got := refusal(rec.Body.Bytes()); rec.Code != http.StatusNotFound || got != "nope is no making Workbench knows" {
				t.Errorf("after no making: %d %q", rec.Code, got)
			}
		})
	}
}

// The check of a proposal of what is left: what made groups hold is no piece's; what is left of a
// file only they hold part of goes to the rest; in Separate a cut is undone among the new pieces
// alone.
func TestBreakupProposalCheckTaken(t *testing.T) {
	t.Parallel()
	k := breakupKnown{files: []string{"api/a.go", "api/b.go", "api/c.go"}, hunks: map[string][]breakupHunk{
		"api/a.go": {{ID: "ha1", N: 1}, {ID: "ha2", N: 2}, {ID: "ha3", N: 3}},
		"api/b.go": {{ID: "hb1", N: 1, Lines: 6}},
	}, taken: map[string][][]bool{
		"api/a.go": {{true}, {false}, {false}},
		"api/b.go": {{false, true, true, false, false, false, false}},
	}}
	type p = breakupProposed
	for _, c := range []struct {
		name   string
		mode   string
		pieces []p
		want   []string
		found  breakupChecked
	}{
		{"what groups made hold is dropped", breakupStacked,
			[]p{{Title: "P1", Files: []string{"api/c.go"}, Hunks: map[string][]string{"api/a.go": {"1", "2"}}}, {Title: "P2", Files: []string{"api/b.go"}}},
			[]string{"P1 [api/c.go] api/a.go:ha2,ha3", "P2 [] api/b.go:hb1:3-6"}, breakupChecked{Pieces: 2, Dropped: 1, Joined: 1}},
		{"what is left of files none named: the rest", breakupStacked,
			[]p{{Title: "P1", Files: []string{"api/c.go"}}},
			[]string{"P1 [api/c.go]", breakupRestTitle + " [] api/a.go:ha2,ha3 api/b.go:hb1:3-6"}, breakupChecked{Pieces: 2, Joined: 3}},
		{"separate: a cut undone among the new pieces", breakupSeparate,
			[]p{{Title: "P1", Files: []string{"api/c.go"}, Hunks: map[string][]string{"api/b.go": {"1:3-4"}}}, {Title: "P2", Files: []string{"api/a.go"}, Hunks: map[string][]string{"api/b.go": {"1:5-6"}}}},
			[]string{"P1 [api/c.go] api/b.go:hb1:3-6", "P2 [] api/a.go:ha2,ha3"}, breakupChecked{Pieces: 2, Undone: 1}},
	} {
		out, found := breakupProposal{Pieces: c.pieces}.check(k, c.mode)
		var got []string
		for _, piece := range out.Pieces {
			line := fmt.Sprintf("%s %v", piece.Title, piece.Files)
			for _, path := range slices.Sorted(maps.Keys(piece.Hunks)) {
				line += " " + path + ":" + strings.Join(piece.Hunks[path], ",")
			}
			got = append(got, line)
		}
		if !reflect.DeepEqual(got, c.want) || found != c.found {
			t.Errorf("%s:\n%q %+v\nwant\n%q %+v", c.name, got, found, c.want, c.found)
		}
	}
}
