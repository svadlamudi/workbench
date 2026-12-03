//go:build darwin || linux

package terminal

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// A base's names count up from the highest number any session in use has under it, the names of
// before included, never give out a number twice and skip the names in use.
func TestNameCounts(t *testing.T) {
	c := &NameCounts{}
	next := func(base string, inUse ...string) string {
		t.Helper()
		name, err := c.Next(base, inUse)
		if err != nil {
			t.Fatalf("%s: %v", base, err)
		}
		return name
	}
	// PROJ-1003's ticket session and three ad-hoc claudes of before: the next is PROJ-1003-4. Its
	// shell, and PROJ-10031's session, number nothing of PROJ-1003's.
	before := []string{"PROJ-1003-claude", "PROJ-1003-claude-1", "PROJ-1003-claude-3", "PROJ-1003-claude-2", "PROJ-1003-sh-7", "PROJ-10031-9", "PROJ-1003-codex-5"}
	if got := next("PROJ-1003", before...); got != "PROJ-1003-4" {
		t.Errorf("after the names of before: %s", got)
	}
	if got := next("PROJ-1003"); got != "PROJ-1003-5" {
		t.Errorf("once PROJ-1003-4 is gone: %s, want PROJ-1003-5", got)
	}
	if got := next("PROJ-1003", "PROJ-1003-9"); got != "PROJ-1003-10" {
		t.Errorf("past a new name in use: %s", got)
	}
	if got := next("PROJ-1004"); got != "PROJ-1004-1" {
		t.Errorf("another base counts on its own: %s", got)
	}

	// nt- keys as they are: nt-fix-2 names another item, whose sessions count for it alone.
	if got := next("nt-fix", "nt-fix-2-1", "nt-fix-2-2"); got != "nt-fix-1" {
		t.Errorf("nt-fix: %s", got)
	}
	if got := next("nt-fix-2", "nt-fix-1", "nt-fix-2-2"); got != "nt-fix-2-3" {
		t.Errorf("nt-fix-2: %s", got)
	}
	if got := next("codebrowse", "codebrowse-claude-2", "codebrowse-sh-4"); got != "codebrowse-3" {
		t.Errorf("a workspace's stem: %s", got)
	}

	// A base too long for tmux is cut to leave room for six digits, as is an nt- key at its longest.
	long := next(strings.Repeat("w", 70) + "-x")
	if len(long) > 64 || !SessionNameRe.MatchString(long) || long != strings.Repeat("w", 57)+"-1" {
		t.Errorf("a long base: %q", long)
	}
	key := "nt-" + strings.Repeat("a", keys.MaxNoTicketKey-3)
	if got := next(key); got != key+"-1" || !SessionNameRe.MatchString(got) {
		t.Errorf("the longest nt- key: %q", got)
	}
	if got := numberedName(NameStem(key), maxNameNumber); len(got) != 64 || !SessionNameRe.MatchString(got) {
		t.Errorf("its last name %q", got)
	}

	c.counts["DONE-1"] = maxNameNumber
	if name, err := c.Next("DONE-1", nil); err == nil {
		t.Errorf("past the last number: %s", name)
	}
}

func TestNameNumber(t *testing.T) {
	for _, tc := range []struct {
		name string
		want int
	}{
		{"A-1-3", 3}, {"A-1-claude-12", 12}, {"A-1-claude", 0}, {"A-1-sh-2", 0}, {"A-1-codex-2", 0}, {"A-1", 0}, {"A-12-3", 0},
		{"A-1-", 0}, {"A-1-3x", 0}, {"A-1--3", 0}, {"A-1-1000000", 0}, {"B-1-3", 0},
	} {
		if got := nameNumber("A-1", tc.name); got != tc.want {
			t.Errorf("nameNumber(A-1, %q) = %d, want %d", tc.name, got, tc.want)
		}
	}
}

// The counts live next to the config file, so a restart goes on where the server left off; a file
// that does not parse counts as none, the names in use still counting.
func TestNameCountsKeptInConfigDir(t *testing.T) {
	dir := t.TempDir()
	serve := func() *serverpkg.Server {
		s := serverpkg.ServerWith(&configpkg.Config{})
		s.Cfg.Path = filepath.Join(dir, "config.json")
		return s
	}
	first := SessionNamesOf(serve())
	for _, want := range []string{"PROJ-1-1", "PROJ-1-2"} {
		if got, err := first.Next("PROJ-1", nil); err != nil || got != want {
			t.Fatalf("got %q, %v, want %s", got, err, want)
		}
	}
	data, err := os.ReadFile(filepath.Join(dir, SessionNamesFile))
	if err != nil {
		t.Fatal(err)
	}
	var counts map[string]int
	if err := json.Unmarshal(data, &counts); err != nil || counts["PROJ-1"] != 2 {
		t.Fatalf("the file holds %s, %v", data, err)
	}
	if got, err := SessionNamesOf(serve()).Next("PROJ-1", nil); err != nil || got != "PROJ-1-3" {
		t.Errorf("after a restart: %q, %v", got, err)
	}
	testkit.WriteFile(t, filepath.Join(dir, SessionNamesFile), "{not json")
	if got, err := SessionNamesOf(serve()).Next("PROJ-1", []string{"PROJ-1-3"}); err != nil || got != "PROJ-1-4" {
		t.Errorf("with a broken file: %q, %v", got, err)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "*.tmp")); len(left) != 0 {
		t.Errorf("temporary files left: %q", left)
	}

	s := serverpkg.ServerWith(&configpkg.Config{})
	if got, err := SessionNamesOf(s).Next("X-1", nil); err != nil || got != "X-1-1" || SessionNamesOf(s).Path != "" {
		t.Errorf("a server without a config file: %q, %v", got, err)
	}
}

// A claude's own name counts too: the registry's, a crash's leftover entry included.
func TestClaudeNameSeesRegistry(t *testing.T) {
	sessions := t.TempDir()
	ledger.WriteProc(t, sessions, 999990, ledger.ClaudeProc{PID: 999990, Name: "PROJ-9-6", Kind: "interactive", SessionID: testkit.TestSessionID})
	ledger.WriteProc(t, sessions, 999991, ledger.ClaudeProc{PID: 999991, Name: "PROJ-9", Kind: "interactive"})
	testkit.WriteFile(t, filepath.Join(sessions, "999992.0123abcd.key"), `{"name": "PROJ-9-20"}`)
	tm := &Terminals{S: serverpkg.ServerWith(&configpkg.Config{ClaudeSessionsDir: sessions})}
	if got, err := tm.ClaudeName("PROJ-9", []string{"PROJ-9-2"}); err != nil || got != "PROJ-9-7" {
		t.Errorf("got %q, %v, want PROJ-9-7", got, err)
	}
}

// A ticket's own session is told by its tags, a session of an older Workbench by its old kind or
// its old name too, never by its new name alone.
func TestOwnsTicket(t *testing.T) {
	for _, tc := range []struct {
		key, name, kind, role, ticket string
		want                          bool
	}{
		{"A-1", "A-1-3", keys.SessionClaude, TicketRole, "A-1", true},
		{"A-1", "A-1-claude", keys.SessionClaude, TicketRole, "A-1", true},
		{"A-1", "A-1-claude", "ticket", "", "A-1", true},
		{"A-1", "A-1-claude", keys.SessionClaude, "", "A-1", true},
		{"A-1", "A-1-2", keys.SessionClaude, AdhocRole, "A-1", false},
		{"A-1", "A-1-claude-2", keys.SessionClaude, AdhocRole, "A-1", false},
		{"A-1", "A-1-1", keys.SessionClaude, "", "", false},
		{"A-1", "A-1-3", keys.SessionClaude, TicketRole, "A-2", false},
		{"", "x-1", keys.SessionClaude, TicketRole, "", false},
		{"nt-fix", "nt-fix-1", keys.SessionClaude, TicketRole, "nt-fix", true},
	} {
		if got := OwnsTicket(tc.key, tc.name, tc.kind, tc.role, tc.ticket); got != tc.want {
			t.Errorf("ownsTicket(%q, %q, %q, %q, %q) = %v", tc.key, tc.name, tc.kind, tc.role, tc.ticket, got)
		}
	}

	list := []termSession{
		{Name: "A-1-claude", Kind: keys.SessionClaude, Role: TicketRole, Ticket: "A-1", Dead: true, Created: 10},
		{Name: "A-1-2", Kind: keys.SessionClaude, Role: AdhocRole, Ticket: "A-1", Created: 20},
		{Name: "A-1-5", Kind: keys.SessionClaude, Role: TicketRole, Ticket: "A-1", Dead: true, Created: 30},
		{Name: "B-1-1", Kind: keys.SessionClaude, Role: TicketRole, Ticket: "B-1", Created: 40},
	}
	if s := ticketSessionOf(list, "A-1"); s == nil || s.Name != "A-1-5" {
		t.Errorf("of two exited, the newest: %+v", s)
	}
	list[0].Dead = false
	if s := ticketSessionOf(list, "A-1"); s == nil || s.Name != "A-1-claude" {
		t.Errorf("a running one before an exited one: %+v", s)
	}
	if s := ticketSessionOf(list, "C-1"); s != nil {
		t.Errorf("a ticket without one: %+v", s)
	}
}

// Every claude the terminals start is named <base>-<n>, and claude is named after its session: the
// ticket session, which counts on from the names of before, and an ad-hoc one in a ticket's
// workspace. A ticket session of before, <KEY>-claude, is still the ticket's own: a start answers
// 409 with its name, and replace starts again in its pane, which keeps the name.
func TestSessionsAPI_ClaudeNames(t *testing.T) {
	spaces, ticketCwd := testkit.RealTempDir(t), testkit.RealTempDir(t)
	tm, mux := NewTestTerminals(t, &configpkg.Config{SpacesDir: spaces, TicketCwd: ticketCwd})
	claude, record := testkit.ClaudeStandIn(t, "")
	tm.Claude = claude
	space := filepath.Join(spaces, "PROJ-1003")
	if err := os.Mkdir(space, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, s := range []struct{ name, role string }{{"PROJ-1003-claude", TicketRole}, {"PROJ-1003-claude-1", AdhocRole}, {"PROJ-1003-claude-3", AdhocRole}} {
		argv := testkit.Sleeper
		if s.role == TicketRole {
			argv = []string{"/bin/sh", "-c", "exit 0"}
		}
		if err := tm.Tmux.NewSession(NewSessionCmd{Name: s.name, Dir: space, Cols: 80, Rows: 24, Argv: argv, KeepDead: true,
			Tags: SessionTags(space, "PROJ-1003", keys.SessionClaude, s.role, testkit.TestSessionID, nil)}); err != nil {
			t.Fatal(err)
		}
	}
	if !testkit.Eventually(5*time.Second, func() bool { s, err := tm.Session("PROJ-1003-claude"); return err == nil && s.Dead }) {
		t.Fatal("the old ticket session did not exit")
	}

	rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "PROJ-1003"})
	if c := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusConflict || c["name"] != "PROJ-1003-claude" || c["dead"] != true {
		t.Fatalf("a start beside the old ticket session: %d %s", rec.Code, rec.Body)
	}
	rec = testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "PROJ-1003", "replace": true})
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusOK || got["name"] != "PROJ-1003-claude" {
		t.Fatalf("replace: %d %s", rec.Code, rec.Body)
	}
	if !testkit.Eventually(5*time.Second, func() bool {
		r := testkit.Runs(record)
		return len(r) == 1 && strings.Contains(r[0], "\n-n\nPROJ-1003-claude\n")
	}) {
		t.Fatalf("the replacement ran with %q", testkit.Runs(record))
	}
	if s, err := tm.Session("PROJ-1003-claude"); err != nil || s.Dead || s.Role != TicketRole || s.Cwd != ticketCwd {
		t.Errorf("the replaced session %+v, %v", s, err)
	}

	MustTmux(t, tm.Tmux, "kill-session", "-t", TargetSession("PROJ-1003-claude"))
	rec = testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "proj-1003"})
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusOK || got["name"] != "PROJ-1003-4" {
		t.Fatalf("a new ticket session: %d %s", rec.Code, rec.Body)
	}
	if !testkit.Eventually(5*time.Second, func() bool {
		r := testkit.Runs(record)
		return len(r) == 2 && strings.Contains(r[1], "\n-n\nPROJ-1003-4\n")
	}) {
		t.Fatalf("claude ran with %q", testkit.Runs(record))
	}
	rec = testkit.Call(t, mux, "POST", "/api/sessions", map[string]any{"kind": keys.SessionClaude, "workspace": space})
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusOK || got["name"] != "PROJ-1003-5" {
		t.Fatalf("an ad-hoc claude: %d %s", rec.Code, rec.Body)
	}
	if !testkit.Eventually(5*time.Second, func() bool {
		r := testkit.Runs(record)
		return len(r) == 3 && strings.Contains(r[2], "\n-n\nPROJ-1003-5\n")
	}) {
		t.Fatalf("claude ran with %q", testkit.Runs(record))
	}
	if s, err := tm.Session("PROJ-1003-5"); err != nil || s.Role != AdhocRole || s.Ticket != "PROJ-1003" || s.Workspace != space {
		t.Errorf("the ad-hoc session %+v, %v", s, err)
	}
	for kind, want := range map[string]string{keys.SessionShell: "PROJ-1003-sh-1", keys.SessionCodex: "PROJ-1003-codex-1"} {
		rec := testkit.Call(t, mux, "POST", "/api/sessions", map[string]any{"kind": kind, "workspace": space})
		if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusOK || got["name"] != want {
			t.Errorf("%s: %d %s, want %s", kind, rec.Code, rec.Body, want)
		}
	}
	rec = testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "PROJ-1003"})
	if c := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusConflict || c["name"] != "PROJ-1003-4" || c["dead"] != false {
		t.Errorf("a start while the new one runs: %d %s", rec.Code, rec.Body)
	}
}
