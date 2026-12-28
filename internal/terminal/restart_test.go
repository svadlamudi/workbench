//go:build darwin || linux

package terminal

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
)

const (
	boot0   int64 = 1_766_826_724
	reboot        = boot0 + 3600
	reboot2       = reboot + 7200
)

var (
	t0    = time.Date(2026, 12, 27, 8, 0, 0, 0, time.UTC)
	tmuxA = &tmuxIdentity{PID: 89038, Start: boot0 + 66}
	tmuxB = &tmuxIdentity{PID: 412, Start: reboot + 40}
	tmuxC = &tmuxIdentity{PID: 977, Start: reboot2 + 30}
)

// restartConv is a made-up conversation id, n its last digits.
func restartConv(n int) string { return fmt.Sprintf("3f2a9c1e-0000-4000-8000-%012d", n) }

// claudePane is a ticket's Claude session running in the active pane of its active window: PROJ-n-1,
// its conversation id n.
func claudePane(n int) restartPane {
	key := fmt.Sprintf("PROJ-%d", n)
	return restartPane{Session: key + "-1", Kind: "claude", Role: "ticket", Ticket: key, Workspace: "/ws/" + key, Cwd: "/ws/" + key + "/api",
		ClaudeSession: restartConv(n), WindowActive: true, PaneActive: true}
}

// proj5Pane is a Claude session of PROJ-5, the ticket of several: PROJ-5-n on conversation conv.
func proj5Pane(n, conv int) restartPane {
	p := claudePane(5)
	p.Session, p.ClaudeSession = fmt.Sprintf("PROJ-5-%d", n), restartConv(conv)
	return p
}

// quit is the pane once its claude ended, with an exit status or a signal.
func quit(p restartPane, status, signal int) restartPane {
	p.Dead, p.Told, p.Status, p.Signal = true, true, status, signal
	return p
}

// step is one sample at a time after t0 with what it reads (a boot time, a tmux server or none, its
// panes), or, with call, a call on the tracker instead; redeploy first puts a new tracker on the
// same file, as a Workbench started again does.
type step struct {
	at       time.Duration
	boot     int64
	tmux     *tmuxIdentity
	panes    []restartPane
	call     func(r *Restart)
	redeploy bool
}

// world is a tracker on a file of its own, its clock, boot time and tmux server stood in.
type world struct {
	path  string
	now   time.Time
	boot  int64
	probe restartProbe
	r     *Restart
}

func newWorld(t *testing.T) *world {
	w := &world{path: filepath.Join(t.TempDir(), "restart.json"), now: t0}
	w.r = w.tracker()
	return w
}

func (w *world) tracker() *Restart {
	return &Restart{Path: w.path, Now: func() time.Time { return w.now },
		Boot:  func() (int64, error) { return w.boot, nil },
		Probe: func(context.Context) (restartProbe, error) { return w.probe, nil }}
}

func (w *world) run(steps []step) {
	for _, s := range steps {
		w.now = t0.Add(s.at)
		if s.redeploy {
			w.r = w.tracker()
		}
		if s.call != nil {
			s.call(w.r)
			continue
		}
		w.boot, w.probe = s.boot, restartProbe{Server: s.tmux, Panes: s.panes}
		w.r.Sample(context.Background())
	}
}

// restartView is what a case reads back: the record's boot and rows ("PROJ-12-1", or once settled
// "PROJ-12-1 seen as PROJ-12-1"), whether it was answered, the live names and the boot time kept.
type restartView struct {
	RecordBoot int64
	Rows       []string
	Answered   bool
	Live       []string
	Boot       int64
}

func viewOf(r *Restart) restartView {
	r.mu.Lock()
	defer r.mu.Unlock()
	v := restartView{Boot: r.st.Boot}
	for _, l := range r.st.Live {
		v.Live = append(v.Live, l.Name)
	}
	if rec := r.st.Restart; rec != nil {
		v.RecordBoot, v.Answered = rec.Boot, rec.Answered != ""
		for _, s := range rec.Sessions {
			row := s.Name
			if s.Resumed != "" {
				row += " " + s.How + " as " + s.ResumedAs
			}
			v.Rows = append(v.Rows, row)
		}
	}
	return v
}

func TestRestartDetection(t *testing.T) {
	p12, p14, p15 := claudePane(12), claudePane(14), claudePane(15)
	live := []restartPane{p12, p14}
	notNow := func(boot int64) func(*Restart) { return func(r *Restart) { _ = r.Answer(boot, "not-now") } }
	proj5 := []restartPane{proj5Pane(1, 51), proj5Pane(2, 52), proj5Pane(3, 53)}
	for _, tc := range []struct {
		name  string
		steps []step
		want  restartView
	}{
		{"first run, two live sessions",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}},
			restartView{Live: []string{"PROJ-12-1", "PROJ-14-1"}, Boot: boot0}},
		{"reboot: a later boot, no tmux server, two were live",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: time.Hour, boot: reboot}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-12-1", "PROJ-14-1"}, Boot: reboot}},
		{"reboot, a new tmux server already up: the old two kept, live the new server's",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: time.Hour, boot: reboot, tmux: tmuxB, panes: []restartPane{p15}}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-12-1", "PROJ-14-1"}, Live: []string{"PROJ-15-1"}, Boot: reboot}},
		{"a redeploy: the same boot and tmux server, a new tracker on the same file",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: time.Minute, boot: boot0, tmux: tmuxA, panes: live, redeploy: true}},
			restartView{Live: []string{"PROJ-12-1", "PROJ-14-1"}, Boot: boot0}},
		{"a session quit (its pane dead, status 0), then reboot: not listed",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: 10 * time.Second, boot: boot0, tmux: tmuxA, panes: []restartPane{quit(p12, 0, 0), p14}}, {at: time.Hour, boot: reboot}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-14-1"}, Boot: reboot}},
		{"the last session ended with Forget, the server gone with it, then reboot: no restart",
			[]step{{boot: boot0, tmux: tmuxA, panes: []restartPane{p12}}, {at: 5 * time.Second, call: func(r *Restart) { r.Forget("PROJ-12-1") }},
				{at: 10 * time.Second, boot: boot0}, {at: time.Hour, boot: reboot}},
			restartView{Boot: reboot}},
		{"a session gone from a running server, then reboot: not listed",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: 10 * time.Second, boot: boot0, tmux: tmuxA, panes: []restartPane{p14}}, {at: time.Hour, boot: reboot}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-14-1"}, Boot: reboot}},
		{"a pane dead by signal 15, reboot at the next sample: listed",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: 10 * time.Second, boot: boot0, tmux: tmuxA, panes: []restartPane{quit(p12, 0, 15), p14}}, {at: time.Hour, boot: reboot}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-12-1", "PROJ-14-1"}, Boot: reboot}},
		{"a pane dead by signal 15, a sample 91 s later, then reboot: not listed",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: 10 * time.Second, boot: boot0, tmux: tmuxA, panes: []restartPane{quit(p12, 0, 15), p14}},
				{at: 101 * time.Second, boot: boot0, tmux: tmuxA, panes: []restartPane{quit(p12, 0, 15), p14}}, {at: time.Hour, boot: reboot}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-14-1"}, Boot: reboot}},
		{"a pane dead, its end not told yet, then reboot: listed",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: 10 * time.Second, boot: boot0, tmux: tmuxA, panes: []restartPane{func() restartPane { p := claudePane(12); p.Dead = true; return p }(), p14}}, {at: time.Hour, boot: reboot}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-12-1", "PROJ-14-1"}, Boot: reboot}},
		{"a pane dead, its end not told yet, then told status 0, then reboot: not listed",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: 10 * time.Second, boot: boot0, tmux: tmuxA, panes: []restartPane{func() restartPane { p := claudePane(12); p.Dead = true; return p }(), p14}},
				{at: 20 * time.Second, boot: boot0, tmux: tmuxA, panes: []restartPane{quit(p12, 0, 0), p14}}, {at: time.Hour, boot: reboot}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-14-1"}, Boot: reboot}},
		{"a pane dead with status 143, reboot at the next sample: listed",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: 10 * time.Second, boot: boot0, tmux: tmuxA, panes: []restartPane{quit(p12, 143, 0), p14}}, {at: time.Hour, boot: reboot}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-12-1", "PROJ-14-1"}, Boot: reboot}},
		{"no tmux server for 4 minutes, then reboot: listed",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: 10 * time.Second, boot: boot0}, {at: 4*time.Minute + 10*time.Second, boot: boot0}, {at: time.Hour, boot: reboot}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-12-1", "PROJ-14-1"}, Boot: reboot}},
		{"no tmux server for 6 minutes, the Mac up, then reboot: not listed",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: 10 * time.Second, boot: boot0}, {at: 6*time.Minute + 10*time.Second, boot: boot0}, {at: time.Hour, boot: reboot}},
			restartView{Boot: reboot}},
		{"the boot time moved 30 s: nothing changes",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: 10 * time.Second, boot: boot0 + 30, tmux: tmuxA, panes: live}},
			restartView{Live: []string{"PROJ-12-1", "PROJ-14-1"}, Boot: boot0}},
		{"the boot time moved 10 minutes, the same tmux server (the clock was set): no restart, the boot adopted",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: 10 * time.Second, boot: boot0 + 600, tmux: tmuxA, panes: live}},
			restartView{Live: []string{"PROJ-12-1", "PROJ-14-1"}, Boot: boot0 + 600}},
		{"the boot time moved back 10 minutes, the same tmux server: the boot adopted",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: 10 * time.Second, boot: boot0 - 600, tmux: tmuxA, panes: live}},
			restartView{Live: []string{"PROJ-12-1", "PROJ-14-1"}, Boot: boot0 - 600}},
		{"Remote Control's session, a shell, a codex, a claude with no conversation id, a pane not shown: never live",
			[]step{{boot: boot0, tmux: tmuxA, panes: []restartPane{
				func() restartPane { p := claudePane(1); p.Session = remoteSession; return p }(),
				func() restartPane { p := claudePane(2); p.Kind = "shell"; return p }(),
				func() restartPane { p := claudePane(3); p.Kind = "codex"; return p }(),
				func() restartPane { p := claudePane(4); p.ClaudeSession = "not-a-uuid"; return p }(),
				func() restartPane { p := claudePane(5); p.PaneActive = false; return p }(),
				func() restartPane { p := claudePane(6); p.WindowActive = false; return p }(),
				p12}}, {at: time.Hour, boot: reboot}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-12-1"}, Boot: reboot}},
		{"reboot with nothing live, an older record on file: the older record stays",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: time.Hour, boot: reboot, tmux: tmuxB}, {at: 2 * time.Hour, boot: reboot2}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-12-1", "PROJ-14-1"}, Boot: reboot2}},
		{"a second reboot with sessions: the record replaced, its answer empty",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: time.Hour, boot: reboot, tmux: tmuxB, panes: []restartPane{p15}},
				{at: time.Hour + time.Minute, call: notNow(reboot)}, {at: 2 * time.Hour, boot: reboot2, tmux: tmuxC}},
			restartView{RecordBoot: reboot2, Rows: []string{"PROJ-15-1"}, Boot: reboot2}},
		{"a live session on a row's conversation at a sample: the row settled, seen",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: time.Hour, boot: reboot},
				{at: time.Hour + time.Minute, boot: reboot, tmux: tmuxB, panes: []restartPane{func() restartPane { p := claudePane(12); p.Session = "PROJ-12-2"; return p }()}}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-12-1 seen as PROJ-12-2", "PROJ-14-1"}, Live: []string{"PROJ-12-2"}, Boot: reboot}},
		{"a live ticket session of a row's ticket, a new conversation: the row settled, replaced",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: time.Hour, boot: reboot},
				{at: time.Hour + time.Minute, boot: reboot, tmux: tmuxB, panes: []restartPane{func() restartPane {
					p := claudePane(14)
					p.Session, p.ClaudeSession = "PROJ-14-2", restartConv(99)
					return p
				}()}}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-12-1", "PROJ-14-1 replaced as PROJ-14-2"}, Live: []string{"PROJ-14-2"}, Boot: reboot}},
		{"three rows of one ticket, the first's conversation live at a sample: the other two still wait",
			[]step{{boot: boot0, tmux: tmuxA, panes: proj5}, {at: time.Hour, boot: reboot},
				{at: time.Hour + time.Minute, boot: reboot, tmux: tmuxB, panes: []restartPane{proj5Pane(4, 51)}}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-5-1 seen as PROJ-5-4", "PROJ-5-2", "PROJ-5-3"}, Live: []string{"PROJ-5-4"}, Boot: reboot}},
		{"a row's own session on a new conversation since (/clear): no fresh session, the other two still wait",
			[]step{{boot: boot0, tmux: tmuxA, panes: proj5}, {at: time.Hour, boot: reboot},
				{at: time.Hour + time.Minute, call: func(r *Restart) { r.Resumed(restartConv(51), "PROJ-5-4", "job") }},
				{at: time.Hour + 2*time.Minute, boot: reboot, tmux: tmuxB, panes: []restartPane{proj5Pane(4, 99)}}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-5-1 job as PROJ-5-4", "PROJ-5-2", "PROJ-5-3"}, Live: []string{"PROJ-5-4"}, Boot: reboot}},
		{"rows a fresh session replaced, then their own conversations resumed and seen: settled again as their own",
			[]step{{boot: boot0, tmux: tmuxA, panes: proj5}, {at: time.Hour, boot: reboot},
				{at: time.Hour + time.Minute, boot: reboot, tmux: tmuxB, panes: []restartPane{proj5Pane(9, 99)}},
				{at: time.Hour + 2*time.Minute, call: func(r *Restart) { r.Resumed(restartConv(52), "PROJ-5-10", "route") }},
				{at: time.Hour + 3*time.Minute, boot: reboot, tmux: tmuxB, panes: []restartPane{proj5Pane(9, 99), proj5Pane(10, 52), proj5Pane(11, 53)}}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-5-1 replaced as PROJ-5-9", "PROJ-5-2 route as PROJ-5-10", "PROJ-5-3 seen as PROJ-5-11"},
				Live: []string{"PROJ-5-9", "PROJ-5-10", "PROJ-5-11"}, Boot: reboot}},
		{"a settled row's session quits later: it stays settled",
			[]step{{boot: boot0, tmux: tmuxA, panes: live}, {at: time.Hour, boot: reboot},
				{at: time.Hour + time.Minute, call: func(r *Restart) { r.Resumed(restartConv(12), "PROJ-12-1", "route") }},
				{at: time.Hour + 2*time.Minute, boot: reboot, tmux: tmuxB, panes: []restartPane{p12}},
				{at: time.Hour + 3*time.Minute, boot: reboot, tmux: tmuxB, panes: []restartPane{quit(p12, 0, 0)}},
				{at: time.Hour + 4*time.Minute, boot: reboot, tmux: tmuxB}},
			restartView{RecordBoot: reboot, Rows: []string{"PROJ-12-1 route as PROJ-12-1", "PROJ-14-1"}, Boot: reboot}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := newWorld(t)
			w.run(tc.steps)
			got := viewOf(w.r)
			if fmt.Sprint(got) != fmt.Sprint(tc.want) {
				t.Errorf("got  %+v\nwant %+v", got, tc.want)
			}
			// what was written is what the tracker holds: a new tracker reads the same
			again := w.tracker()
			again.mu.Lock()
			again.load()
			again.mu.Unlock()
			if fmt.Sprint(viewOf(again)) != fmt.Sprint(got) {
				t.Errorf("the file holds %+v, the tracker %+v", viewOf(again), got)
			}
		})
	}
}

// TestRestartRecordAnswer: the first tab's answer stays (a second tab's is a no-op), an answer or a
// job for another boot is ErrStaleRestart, and Record is a copy.
func TestRestartRecordAnswer(t *testing.T) {
	w := newWorld(t)
	w.run([]step{{boot: boot0, tmux: tmuxA, panes: []restartPane{claudePane(12)}}, {at: time.Hour, boot: reboot}})
	w.now = t0.Add(time.Hour + time.Minute)
	first := w.r.Answer(reboot, "not-now")
	w.now = t0.Add(time.Hour + 2*time.Minute)
	second := w.r.Answer(reboot, "resume")
	rec := w.r.Record()
	if first != nil || second != nil || rec.Answered != "2026-12-27T09:01:00Z" || rec.Answer != "not-now" {
		t.Errorf("answers %v, %v: %+v", first, second, rec)
	}
	if err := w.r.Answer(boot0, "resume"); !errors.Is(err, ErrStaleRestart) {
		t.Errorf("another boot's answer: %v", err)
	}
	if err := w.r.SetJob(boot0, "job-1"); !errors.Is(err, ErrStaleRestart) {
		t.Errorf("another boot's job: %v", err)
	}
	if err := w.r.Answer(reboot, "later"); err == nil {
		t.Error("an answer that is neither not-now nor resume was taken")
	}
	if err := w.r.SetJob(reboot, "job-1"); err != nil || w.r.Record().Job != "job-1" {
		t.Errorf("job: %v, %+v", err, w.r.Record())
	}
	rec.Sessions[0].Name = "changed"
	if w.r.Record().Sessions[0].Name != "PROJ-12-1" {
		t.Error("Record handed out the tracker's own rows")
	}
	if err := newWorld(t).r.Answer(reboot, "resume"); !errors.Is(err, ErrStaleRestart) {
		t.Errorf("no record: %v", err)
	}
}

func TestRestartFile(t *testing.T) {
	two := []restartPane{claudePane(12), claudePane(14)}
	t.Run("the file cannot be read, then can: nothing written meanwhile, its state intact after", func(t *testing.T) {
		w := newWorld(t)
		w.run([]step{{boot: boot0, tmux: tmuxA, panes: two}})
		before, err := os.ReadFile(w.path)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(w.path, 0); err != nil {
			t.Fatal(err)
		}
		w.run([]step{{at: time.Hour, boot: reboot, redeploy: true}, {at: time.Hour + 10*time.Second, boot: reboot, call: func(r *Restart) { r.Forget("PROJ-14-1") }}})
		if err := os.Chmod(w.path, 0o600); err != nil {
			t.Fatal(err)
		}
		if after, _ := os.ReadFile(w.path); string(after) != string(before) {
			t.Fatalf("written while it could not be read:\n%s", after)
		}
		w.run([]step{{at: time.Hour + 20*time.Second, boot: reboot}})
		if got := viewOf(w.r); fmt.Sprint(got.Rows) != "[PROJ-12-1]" {
			t.Errorf("after it could be read: %+v", got)
		}
	})
	t.Run("the file does not parse: set aside as .bad, a fresh state", func(t *testing.T) {
		w := newWorld(t)
		if err := os.WriteFile(w.path, []byte("{not json"), 0o600); err != nil {
			t.Fatal(err)
		}
		w.run([]step{{boot: reboot, tmux: tmuxB, panes: two}})
		bad, _ := os.ReadFile(w.path + ".bad")
		if got := viewOf(w.r); string(bad) != "{not json" || got.RecordBoot != 0 || got.Boot != reboot || len(got.Live) != 2 {
			t.Errorf(".bad %q, state %+v", bad, got)
		}
	})
	t.Run("a sample after the server stops writes nothing", func(t *testing.T) {
		w := newWorld(t)
		w.run([]step{{boot: boot0, tmux: tmuxA, panes: two}})
		before, _ := os.ReadFile(w.path)
		w.r.Stop()
		w.run([]step{{at: 10 * time.Second, boot: boot0}, {at: time.Hour, boot: reboot}, {at: time.Hour, call: func(r *Restart) { r.Forget("PROJ-12-1") }}})
		if after, _ := os.ReadFile(w.path); string(after) != string(before) {
			t.Errorf("written after stop:\n%s", after)
		}
	})
	t.Run("the file as written: version 1, empty lists as []", func(t *testing.T) {
		w := newWorld(t)
		w.run([]step{{boot: boot0}})
		data, _ := os.ReadFile(w.path)
		var got map[string]any
		if err := json.Unmarshal(data, &got); err != nil {
			t.Fatal(err)
		}
		want := map[string]any{"version": 1.0, "boot": float64(boot0), "tmux": nil, "noServerSince": "", "live": []any{}, "ended": []any{}, "restart": nil}
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Errorf("got %v\nwant %v", got, want)
		}
	})
	t.Run("seen alone changing is written once a minute", func(t *testing.T) {
		w := newWorld(t)
		writes := func(at time.Duration) string {
			w.run([]step{{at: at, boot: boot0, tmux: tmuxA, panes: two}})
			data, _ := os.ReadFile(w.path)
			return string(data)
		}
		first := writes(0)
		if writes(30*time.Second) != first {
			t.Error("seen alone written within the minute")
		}
		if writes(61*time.Second) == first {
			t.Error("seen not written after a minute")
		}
	})
	t.Run("no file: the state kept in memory", func(t *testing.T) {
		w := newWorld(t)
		w.r.Path = ""
		w.run([]step{{boot: boot0, tmux: tmuxA, panes: two}, {at: time.Hour, boot: reboot}})
		if _, err := os.Stat(w.path); !errors.Is(err, os.ErrNotExist) || len(viewOf(w.r).Rows) != 2 {
			t.Errorf("file %v, state %+v", err, viewOf(w.r))
		}
	})
}

// A session forgotten while a sample's probe was being read is not brought back by that sample.
func TestRestartForgetDuringProbe(t *testing.T) {
	w := newWorld(t)
	w.run([]step{{boot: boot0, tmux: tmuxA, panes: []restartPane{claudePane(12)}}})
	read := w.r.Probe
	w.r.Probe = func(ctx context.Context) (restartProbe, error) {
		p, err := read(ctx)
		w.r.Forget("PROJ-12-1")
		return p, err
	}
	w.run([]step{{at: 10 * time.Second, boot: boot0, tmux: tmuxA, panes: []restartPane{claudePane(12)}}})
	w.r.Probe = read
	w.run([]step{{at: 20 * time.Second, boot: boot0}, {at: time.Hour, boot: reboot}})
	if got := viewOf(w.r); got.RecordBoot != 0 || len(got.Live) != 0 {
		t.Errorf("a session forgotten during the probe came back: %+v", got)
	}
}

// A sample that cannot read the boot time or the tmux server changes nothing.
func TestRestartSkipsAFailedRead(t *testing.T) {
	w := newWorld(t)
	w.run([]step{{boot: boot0, tmux: tmuxA, panes: []restartPane{claudePane(12)}}})
	w.r.Probe = func(context.Context) (restartProbe, error) {
		return restartProbe{}, errors.New("tmux list-panes: timed out")
	}
	w.run([]step{{at: time.Hour, boot: reboot}})
	w.r.Boot = func() (int64, error) { return 0, errors.New("sysctl failed") }
	w.run([]step{{at: 2 * time.Hour}})
	if got := viewOf(w.r); got.RecordBoot != 0 || got.Boot != boot0 || len(got.Live) != 1 {
		t.Errorf("a failed read changed the state: %+v", got)
	}
}

func TestParseRestartPanes(t *testing.T) {
	line := func(f ...string) string { return strings.Join(f, "\x1f") + "\n" }
	out := line("89038", "1766826790", "PROJ-12-1", "claude", "ticket", "PROJ-12", "/ws/PROJ-12", restartConv(12), "0", "", "", "/ws/PROJ-12/api", "1", "1") +
		line("89038", "1766826790", "sh-2", "shell", "", "", "/ws/PROJ-12", "", "1", "", "15", "/ws/PROJ-12", "0", "1") +
		line("89038", "1766826790", "x-3", "", "", "", "", "", "1", "", "term", "", "0", "0") +
		line("89038", "1766826790", "x-4", "", "", "", "", "", "1", "", "SIGKILL", "", "0", "0") +
		line("89038", "1766826790", "x-5", "", "", "", "", "", "1", "", "usr1", "", "0", "0") +
		line("89038", "1766826790", "x-6", "", "", "", "", "", "1", "", "", "", "0", "0")
	got, err := parseRestartPanes(out)
	want := restartProbe{Server: &tmuxIdentity{PID: 89038, Start: 1766826790}, Panes: []restartPane{
		{Session: "PROJ-12-1", Kind: "claude", Role: "ticket", Ticket: "PROJ-12", Workspace: "/ws/PROJ-12", ClaudeSession: restartConv(12), Cwd: "/ws/PROJ-12/api", WindowActive: true, PaneActive: true},
		{Session: "sh-2", Kind: "shell", Workspace: "/ws/PROJ-12", Dead: true, Told: true, Signal: 15, Cwd: "/ws/PROJ-12", PaneActive: true},
		{Session: "x-3", Dead: true, Told: true, Signal: 15}, {Session: "x-4", Dead: true, Told: true, Signal: 9}, {Session: "x-5", Dead: true, Told: true, Signal: -1},
		{Session: "x-6", Dead: true}}}
	if err != nil || fmt.Sprintf("%+v %+v", *got.Server, got.Panes) != fmt.Sprintf("%+v %+v", *want.Server, want.Panes) {
		t.Errorf("got %+v %+v, %v", got.Server, got.Panes, err)
	}
	if _, err := parseRestartPanes("1\x1f2\n"); err == nil {
		t.Error("a line short of fields was taken")
	}
	if p, err := parseRestartPanes(""); err != nil || p.Server != nil {
		t.Errorf("no panes: %+v, %v", p, err)
	}
}

func TestBootTime(t *testing.T) {
	got, err := BootTime()
	if err != nil || got <= 0 || got > time.Now().Unix() {
		t.Errorf("BootTime() = %d, %v", got, err)
	}
}

// probeRestart on a tmux server of its own (a private socket): the server's identity, a ticket's
// claude running with its tags, one ended by SIGTERM kept as a dead pane, and none once the server
// is gone.
func TestProbeRestartReadsTmux(t *testing.T) {
	tc := StartTestTmux(t)
	tags := func(n int) [][2]string {
		key := fmt.Sprintf("PROJ-%d", n)
		return [][2]string{{"@cb_kind", "claude"}, {"@cb_role", "ticket"}, {"@cb_ticket", key}, {"@cb_workspace", "/ws/" + key}, {"@cb_claude_session", restartConv(n)}}
	}
	dir := t.TempDir()
	for _, s := range []NewSessionCmd{
		{Name: "PROJ-12-1", Dir: dir, Cols: 80, Rows: 24, Argv: []string{"/bin/sh", "-c", "sleep 60"}, Tags: tags(12), KeepDead: true},
		{Name: "PROJ-14-1", Dir: dir, Cols: 80, Rows: 24, Argv: []string{"/bin/sh", "-c", "kill -TERM $$"}, Tags: tags(14), KeepDead: true},
	} {
		if err := tc.NewSession(s); err != nil {
			t.Fatal(err)
		}
	}
	ctx := context.Background()
	var got restartProbe
	for range 100 { // the second pane's sh dies at once; its end is told once tmux reaped it
		var err error
		if got, err = probeRestart(ctx, tc.Socket); err != nil {
			t.Fatal(err)
		}
		if len(got.Panes) == 2 && got.Panes[1].Told {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	pid, _ := strconv.Atoi(MustTmux(t, tc, "display-message", "-p", "#{pid}"))
	start, _ := strconv.ParseInt(MustTmux(t, tc, "display-message", "-p", "#{start_time}"), 10, 64)
	real, _ := filepath.EvalSymlinks(dir)
	want := []restartPane{
		{Session: "PROJ-12-1", Kind: "claude", Role: "ticket", Ticket: "PROJ-12", Workspace: "/ws/PROJ-12", ClaudeSession: restartConv(12), Cwd: real, WindowActive: true, PaneActive: true},
		{Session: "PROJ-14-1", Kind: "claude", Role: "ticket", Ticket: "PROJ-14", Workspace: "/ws/PROJ-14", ClaudeSession: restartConv(14), Dead: true, Told: true, Signal: 15, WindowActive: true, PaneActive: true},
	}
	if got.Server == nil || *got.Server != (tmuxIdentity{PID: pid, Start: start}) || fmt.Sprintf("%+v", got.Panes) != fmt.Sprintf("%+v", want) {
		t.Errorf("got %+v %+v\nwant %d %d %+v", got.Server, got.Panes, pid, start, want)
	}
	// a server up with no session left answers "no current target", as one does on its way out
	if _, err := tc.Run([]string{"set-option", "-g", "exit-empty", "off"}, []string{"kill-session", "-t", "PROJ-12-1"}, []string{"kill-session", "-t", "PROJ-14-1"}); err != nil {
		t.Fatal(err)
	}
	if got, err := probeRestart(ctx, tc.Socket); err != nil || got.Server != nil || len(got.Panes) != 0 {
		t.Errorf("a server with no session: %+v, %v", got, err)
	}
	MustTmux(t, tc, "kill-server")
	if got, err := probeRestart(ctx, tc.Socket); err != nil || got.Server != nil || len(got.Panes) != 0 {
		t.Errorf("no server: %+v, %v", got, err)
	}
}

// A session ended on purpose (End session, End several, a ticket's end) leaves the tracker's list at
// once, before the kill: ending the last one ends the tmux server too, which a sample would take for
// a shutdown under way.
func TestKillSessionForgetsIt(t *testing.T) {
	tm, _ := NewTestTerminals(t, &configpkg.Config{})
	for _, name := range []string{"PROJ-12-1", "PROJ-14-1"} {
		if err := tm.Tmux.NewSession(NewSessionCmd{Name: name, Dir: t.TempDir(), Cols: 80, Rows: 24, Argv: []string{"/bin/sh", "-c", "exec sleep 300"}}); err != nil {
			t.Fatal(err)
		}
	}
	r := RestartWith(t, tm.S, RestartRecord{}, "PROJ-12-1", "PROJ-14-1")
	if err := tm.KillSession("PROJ-12-1"); err != nil {
		t.Fatal(err)
	}
	if got := r.LiveNames(); !slices.Equal(got, []string{"PROJ-14-1"}) {
		t.Errorf("live after the kill: %q", got)
	}
}
