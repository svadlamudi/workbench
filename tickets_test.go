//go:build darwin || linux

package main

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
	"unicode/utf8"
)

// standInTicket plays the ticket tool against the ledger copy: it logs each call's arguments
// (one per line, then ----), refuses to run while another call runs, and acts out the commands the
// routes use. board blocks while the gate FIFO exists, until the test writes to it; space makes the
// ticket's space unless .space-fails exists in the ledger dir.
const standInTicket = `#!/bin/sh
dir=@DIR@ log=@LOG@ gate=@GATE@ web=@WEB@ spaces=@SPACES@
mkdir "$dir/.busy" 2>/dev/null || { echo OVERLAP >> "$log"; exit 99; }
trap 'rmdir "$dir/.busy"' EXIT
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> "$log"; rm -f "$rec"
case "$1" in
start)
	key=$2 title= jira=
	shift 2
	while [ $# -gt 0 ]; do
		case "$1" in
		--title) title=$2; shift ;;
		--jira) jira=$2; shift ;;
		esac
		shift
	done
	case "$title" in *fail-start*) echo "ticket: cannot start $key" >&2; exit 1 ;; *no-entry*) echo "$key: research"; exit 0 ;; esac
	esc() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
	[ -f "$dir/$key.json" ] || printf '{"key": "%s", "title": "%s", "jira": "%s", "status": "research", "started": "2026-10-16", "updated": "2026-10-16T08:00:00Z", "completed": null, "repos": {}, "sessions": {}}\n' \
		"$key" "$(esc "$title")" "$(esc "$jira")" > "$dir/$key.json"
	echo "$key: research" ;;
repo) echo "$2: {\"pr\":\"$5\"}" ;;
board)
	if [ -p "$gate" ]; then read -r _ < "$gate"; fi
	sed 's/"status": "implementing"/"status": "in-review"/' "$dir/T-1.json" > "$dir/T-1.tmp" && mv "$dir/T-1.tmp" "$dir/T-1.json"
	echo "Ticket board"
	echo "jira: twg batch read failed; statuses may be stale" >&2 ;;
set)
	sed "s/\"status\": \"[a-z-]*\"/\"status\": \"$4\"/" "$dir/$2.json" > "$dir/$2.tmp" && mv "$dir/$2.tmp" "$dir/$2.json"
	echo "$2: $3=$4" ;;
clean)
	if [ "$2" = T-5 ] && [ "$3" != --force ]; then printf 'ticket: T-5 not cleaned:\n  api: uncommitted changes in /x\n' >&2; exit 1; fi
	if [ "$3" = --force ]; then printf '%s cleaned:\n  api: remove /x (git worktree remove)\nforced; what it discarded is backed up in /b/%s\n' "$2" "$2"; exit 0; fi
	if [ "$3" = --dry-run ]; then printf '%s clean would:\n  web: delete merged branch me/%s\n' "$2" "$2"; exit 0; fi
	git -C "$web" branch -q -D "me/$2" 2>/dev/null
	printf '%s cleaned:\n  web: delete merged branch me/%s\n' "$2" "$2" ;;
archive) mkdir -p "$dir/archive" && mv "$dir/$2.json" "$dir/archive/$2.json" && echo "$2 archived to $dir/archive/$2.json" ;;
space)
	if [ -e "$dir/.space-fails" ]; then echo "ticket: cannot add the worktrees of $2" >&2; exit 1; fi
	mkdir -p "$spaces/$2" && echo "$2: space $spaces/$2" ;;
*) echo "ticket: unknown command $1" >&2; exit 1 ;;
esac
`

// standInGH plays gh pr list for the branches of the fixture tickets, logging its arguments.
const standInGH = `#!/bin/sh
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> @LOG@; rm -f "$rec"
repo= head=
while [ $# -gt 0 ]; do
	case "$1" in
	--repo) repo=$2; shift ;;
	--head) head=$2; shift ;;
	esac
	shift
done
case "$repo $head" in
'example/web me/T-1') echo '[{"number":9,"url":"https://github.com/example/web/pull/9","state":"CLOSED","mergedAt":null,"updatedAt":"2026-10-01T00:00:00Z"},{"number":11,"url":"https://github.com/example/web/pull/11","state":"MERGED","mergedAt":"2026-10-14T10:00:00Z","updatedAt":"2026-10-14T10:01:00Z"}]' ;;
'example/api me/T-1') echo '[{"number":8,"url":"https://github.com/example/api/pull/8","state":"MERGED","mergedAt":"2026-10-09T10:00:00Z","updatedAt":"2026-10-09T10:00:00Z"},{"number":12,"url":"https://github.com/example/api/pull/12","state":"OPEN","mergedAt":null,"updatedAt":"2026-10-15T08:00:00Z"}]' ;;
'example/web me/T-4') echo '[]' ;;
*) echo "GraphQL: Could not resolve to a Repository with the name '$repo'. (repository)" >&2; exit 1 ;;
esac
`

// ticketEnv is a server with the ticket routes, working on a copy of testdata/tickets: main clones
// under src (web, api, docs), T-1's space holding a worktree of web, and stand-ins for the
// ticket CLI and gh.
type ticketEnv struct {
	root, src, spaces, tickets, bin, cliLog, ghLog, gate string
	srv                                                  *server
	mux                                                  *http.ServeMux
	o                                                    *ticketTool
}

func newTicketEnv(t *testing.T) *ticketEnv {
	t.Helper()
	gitEnv(t)
	root := realTempDir(t)
	t.Setenv("XDG_CACHE_HOME", filepath.Join(root, "cache")) // where the terminals write their tmux config
	e := &ticketEnv{root: root, src: filepath.Join(root, "src"), spaces: filepath.Join(root, "ws"), bin: filepath.Join(root, "bin"),
		cliLog: filepath.Join(root, "ticket.log"), ghLog: filepath.Join(root, "gh.log"), gate: filepath.Join(root, "gate")}
	e.tickets = copyTicketFixtures(t, filepath.Join(root, "tickets"), e.src, e.spaces)
	web := filepath.Join(e.src, "web")
	cloneAt(t, web, "git@github.com:example/web.git")
	cloneAt(t, filepath.Join(e.src, "api"), "https://github.com/example/api.git")
	cloneAt(t, filepath.Join(e.src, "docs"), "/srv/git/docs.git")
	git(t, web, "worktree", "add", "-q", "-b", "me/T-1", filepath.Join(e.spaces, "T-1", "web"))
	git(t, web, "branch", "me/T-4")
	writeScript(t, filepath.Join(e.bin, "ticket"), standInTicket, "@DIR@", e.tickets, "@LOG@", e.cliLog, "@GATE@", e.gate, "@WEB@", web,
		"@SPACES@", e.spaces)
	writeScript(t, filepath.Join(e.bin, "gh"), standInGH, "@LOG@", e.ghLog)

	claude := filepath.Join(root, "claude")
	e.srv = serverWith(&config{Listen: "127.0.0.1:7878", TicketsDir: e.tickets, SpacesDir: e.spaces, TicketCLI: filepath.Join(e.bin, "ticket"),
		TmuxSocket: "cbt-names-" + randomHex(6), ClaudeSessionsDir: filepath.Join(claude, "sessions"), ClaudeProjectsDir: filepath.Join(claude, "projects")})
	e.mux = http.NewServeMux()
	e.srv.routes(e.mux, http.NotFoundHandler())
	if ticketToolOf(e.srv) == nil {
		registerLowJira(e.srv, e.mux)
	}
	e.o = ticketToolOf(e.srv)
	e.o.login = []string{"/bin/sh", "-c", `exec "$@"`, "sh"}
	e.o.env = []string{"PATH=" + e.bin + ":/usr/bin:/bin", "HOME=" + root}
	e.o.srcDir = e.src
	return e
}

// copyTicketFixtures copies testdata/tickets to dst, filling in the clones and spaces dirs.
func copyTicketFixtures(t *testing.T, dst, src, spaces string) string {
	t.Helper()
	fill := strings.NewReplacer("{SRC}", src, "{SPACES}", spaces)
	ents, err := os.ReadDir(filepath.Join("testdata", "tickets"))
	if err != nil {
		t.Fatal(err)
	}
	for _, ent := range ents {
		data, err := os.ReadFile(filepath.Join("testdata", "tickets", ent.Name()))
		if err != nil {
			t.Fatal(err)
		}
		writeFile(t, filepath.Join(dst, ent.Name()), fill.Replace(string(data)))
	}
	return dst
}

// cloneAt makes a main clone at dir with one commit on main and the given origin.
func cloneAt(t *testing.T, dir, origin string) {
	t.Helper()
	writeFile(t, filepath.Join(dir, "README"), "x\n")
	git(t, dir, "init", "-q", "-b", "main")
	git(t, dir, "add", "-A")
	git(t, dir, "commit", "-q", "-m", "init")
	git(t, dir, "remote", "add", "origin", origin)
}

// writeScript writes an executable script, its placeholders (pairs of name, path) filled in quoted.
func writeScript(t *testing.T, path, script string, placeholders ...string) {
	t.Helper()
	for i := 0; i < len(placeholders); i += 2 {
		script = strings.ReplaceAll(script, placeholders[i], dashQuote(placeholders[i+1]))
	}
	writeFile(t, path, script)
	if err := os.Chmod(path, 0o755); err != nil {
		t.Fatal(err)
	}
}

// invocations reads a stand-in's log: the arguments of each call.
func invocations(t *testing.T, path string) [][]string {
	t.Helper()
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "OVERLAP") {
		t.Errorf("two ticket commands ran at once:\n%s", data)
	}
	var calls [][]string
	var args []string
	for line := range strings.SplitSeq(strings.TrimSuffix(string(data), "\n"), "\n") {
		if line == "----" {
			calls, args = append(calls, args), nil
		} else if line != "" {
			args = append(args, line)
		}
	}
	return calls
}

func joined(calls [][]string) []string {
	var out []string
	for _, c := range calls {
		out = append(out, strings.Join(c, " "))
	}
	return out
}

// waitRefresh waits for the running refresh to end and returns its result.
func ticketEnvWaitRefresh(e *ticketEnv, t *testing.T) *ticketRefresh {
	t.Helper()
	e.o.mu.Lock()
	done := ticketOpsOf(e.srv).done
	e.o.mu.Unlock()
	select {
	case <-done:
	case <-time.After(time.Minute):
		t.Fatal("the refresh did not end")
	}
	return ticketOpsOf(e.srv).refreshState()
}

// dashboard reads GET /api/dashboard, every ticket included.
func ticketEnvDashboard(e *ticketEnv, t *testing.T) (*ticketRefresh, map[string]*dashTicket) {
	t.Helper()
	rec := call(t, e.mux, "GET", "/api/dashboard?days=3650", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("dashboard: %d %s", rec.Code, rec.Body)
	}
	body := decode[struct {
		Refresh *ticketRefresh `json:"refresh"`
		Tickets []*dashTicket  `json:"tickets"`
	}](t, rec)
	tickets := map[string]*dashTicket{}
	for _, tk := range body.Tickets {
		tickets[tk.Key] = tk
	}
	return body.Refresh, tickets
}

// openGate makes the stand-in's board wait until release is called.
func (e *ticketEnv) openGate(t *testing.T) (release func()) {
	t.Helper()
	if err := syscall.Mkfifo(e.gate, 0o600); err != nil {
		t.Fatal(err)
	}
	return func() {
		t.Helper()
		done := make(chan error, 1)
		go func() {
			f, err := os.OpenFile(e.gate, os.O_WRONLY, 0) // blocks until board opens it
			if err == nil {
				_, err = f.WriteString("go\n")
				f.Close()
			}
			done <- err
		}()
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(30 * time.Second):
			t.Fatal("board never read the gate")
		}
		_ = os.Remove(e.gate)
	}
}

func TestTicketsRefresh(t *testing.T) {
	e := newTicketEnv(t)
	if refresh, _ := ticketEnvDashboard(e, t); refresh != nil {
		t.Fatalf("refresh before the first run = %+v", refresh)
	}
	rec := call(t, e.mux, "POST", "/api/dashboard/refresh", nil)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("code %d, %s", rec.Code, rec.Body)
	}
	if st := decode[map[string]*ticketRefresh](t, rec)["refresh"]; st == nil || !st.Running || st.StartedAt == "" || st.FinishedAt != "" {
		t.Fatalf("started refresh = %+v", st)
	}
	got := ticketEnvWaitRefresh(e, t)

	wantDiscovered := []discoveredPR{
		{Key: "T-1", Repo: "api", URL: "https://github.com/example/api/pull/12", State: "OPEN"},
		{Key: "T-1", Repo: "web", URL: "https://github.com/example/web/pull/11", State: "MERGED"},
	}
	wantWarnings := []string{
		"T-3 app: no clone at " + filepath.Join(e.src, "app"),
		"T-3 docs: origin of " + filepath.Join(e.src, "docs") + ": not a GitHub remote",
		"T-5 api: gh pr list --repo example/api --head me/T-5: GraphQL: Could not resolve to a Repository with the name 'example/api'. (repository)",
		"jira: twg batch read failed; statuses may be stale",
	}
	if got.Running || !got.OK || got.Error != "" || got.FinishedAt == "" || !reflect.DeepEqual(got.Discovered, wantDiscovered) ||
		!reflect.DeepEqual(got.Changed, []statusChange{{Key: "T-1", From: "implementing", To: "in-review"}}) ||
		!reflect.DeepEqual(got.Warnings, wantWarnings) {
		t.Errorf("refresh = %+v\nwarnings %q", got, got.Warnings)
	}
	wantCLI := []string{
		"repo T-1 api --pr https://github.com/example/api/pull/12",
		"repo T-1 web --pr https://github.com/example/web/pull/11",
		"board --refresh",
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, wantCLI) {
		t.Errorf("ticket calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(wantCLI, "\n"))
	}
	// T-2 is done and T-3's worker has its PR; T-3's docs has no GitHub origin to ask, and its app no clone.
	ghCalls := joined(invocations(t, e.ghLog))
	slices.Sort(ghCalls)
	var wantGH []string
	for _, c := range [][2]string{{"example/api", "me/T-1"}, {"example/api", "me/T-5"}, {"example/web", "me/T-1"}, {"example/web", "me/T-4"}} {
		wantGH = append(wantGH, strings.Join(ghListArgs(c[0], c[1])[1:], " "))
	}
	if !slices.Equal(ghCalls, wantGH) {
		t.Errorf("gh calls:\n%s\nwant:\n%s", strings.Join(ghCalls, "\n"), strings.Join(wantGH, "\n"))
	}

	refresh, tickets := ticketEnvDashboard(e, t)
	if !reflect.DeepEqual(refresh, got) || tickets["T-1"].Status != "in-review" {
		t.Errorf("dashboard refresh = %+v, T-1 %s", refresh, tickets["T-1"].Status)
	}
}

func TestTicketsRefreshRunsOneAtATime(t *testing.T) {
	e := newTicketEnv(t)
	release := e.openGate(t)
	first := call(t, e.mux, "POST", "/api/dashboard/refresh", nil)
	if first.Code != http.StatusAccepted {
		t.Fatalf("first: %d %s", first.Code, first.Body)
	}
	started := decode[map[string]*ticketRefresh](t, first)["refresh"]
	second := call(t, e.mux, "POST", "/api/dashboard/refresh", nil)
	if st := decode[map[string]*ticketRefresh](t, second)["refresh"]; second.Code != http.StatusConflict || !st.Running || st.StartedAt != started.StartedAt {
		t.Fatalf("second: %d %s", second.Code, second.Body)
	}

	if !eventually(30*time.Second, func() bool { return slices.Contains(joined(invocations(t, e.cliLog)), "board --refresh") }) {
		t.Fatal("board --refresh never started")
	}
	if len(e.o.cli) != 1 {
		t.Error("board --refresh runs without the CLI lock")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	req := httptest.NewRequest("POST", "/api/tickets/status?key=T-3&status=parked", nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Errorf("a status change while the refresh runs, from a client that left: %d %s", rec.Code, rec.Body)
	}

	release()
	if got := ticketEnvWaitRefresh(e, t); !got.OK || len(got.Changed) != 1 {
		t.Errorf("refresh = %+v", got)
	}
	if len(e.o.cli) != 0 {
		t.Error("the refresh kept the CLI lock")
	}
	if rec := call(t, e.mux, "POST", "/api/tickets/status", map[string]any{"key": "T-3", "status": "parked"}); rec.Code != http.StatusOK {
		t.Errorf("status after the refresh: %d %s", rec.Code, rec.Body)
	}
	if third := call(t, e.mux, "POST", "/api/dashboard/refresh", nil); third.Code != http.StatusAccepted {
		t.Errorf("a refresh after the first ended: %d %s", third.Code, third.Body)
	}
	ticketEnvWaitRefresh(e, t)
	wantCLI := []string{"repo T-1 api --pr https://github.com/example/api/pull/12", "repo T-1 web --pr https://github.com/example/web/pull/11",
		"board --refresh", "set T-3 status parked"}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls[:4], wantCLI) {
		t.Errorf("ticket calls: %q", calls)
	}
}

func TestTicketsRefreshTimesOut(t *testing.T) {
	e := newTicketEnv(t)
	for _, key := range []string{"T-1", "T-3", "T-4", "T-5"} { // nothing to discover
		if err := os.Remove(filepath.Join(e.tickets, key+".json")); err != nil {
			t.Fatal(err)
		}
	}
	e.o.timeout = 500 * time.Millisecond
	e.openGate(t) // never released: board waits until it is stopped
	if rec := call(t, e.mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("code %d, %s", rec.Code, rec.Body)
	}
	got := ticketEnvWaitRefresh(e, t)
	if got.OK || got.Running || got.Error != "timed out after 500ms" {
		t.Errorf("refresh = %+v", got)
	}
	if len(e.o.cli) != 0 {
		t.Error("the stopped refresh kept the CLI lock")
	}
}

// standInCloseOut plays the ticket CLI for close-outs, logging and refusing overlaps as standInTicket
// does. board fails while .board-fails exists in the ledger dir; else it moves the tickets with a
// .merge-KEY to merged, those with a .review-KEY to in-review, and stamps every jira_sync checked now, as a Jira read does, unless
// .jira-fails exists: then it only warns. clean KEY refuses, printing .refuse-KEY, while that exists
// (its dry run lists the refusal's lines as blocking), fails printing .fail-KEY while that exists,
// and else has nothing to remove; set fails while .refuse-set exists. While .slow exists, board
// sleeps for the seconds in it once it has done its work, and clean first.
const standInCloseOut = `#!/bin/sh
dir=@DIR@ log=@LOG@
mkdir "$dir/.busy" 2>/dev/null || { echo OVERLAP >> "$log"; exit 99; }
trap 'rmdir "$dir/.busy"' EXIT
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> "$log"; rm -f "$rec"
case "$1" in
board)
	if [ -e "$dir/.board-fails" ]; then echo 'ticket: gh: not logged in' >&2; exit 1; fi
	for m in "$dir"/.merge-*; do
		[ -e "$m" ] || continue
		f="$dir/${m##*/.merge-}.json"
		sed 's/"status": "[a-z-]*"/"status": "merged"/' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
	done
	for m in "$dir"/.review-*; do
		[ -e "$m" ] || continue
		f="$dir/${m##*/.review-}.json"
		sed 's/"status": "[a-z-]*"/"status": "in-review"/' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
	done
	if [ -e "$dir/.jira-fails" ]; then
		echo 'jira: twg batch read failed; statuses may be stale' >&2
	else
		now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
		for f in "$dir"/*.json; do
			sed "s/\"checked\": \"[^\"]*\"/\"checked\": \"$now\"/" "$f" > "$f.tmp" && mv "$f.tmp" "$f"
		done
	fi
	if [ -e "$dir/.slow" ]; then sleep "$(cat "$dir/.slow")"; fi
	echo "Ticket board" ;;
clean)
	if [ -e "$dir/.slow" ]; then sleep "$(cat "$dir/.slow")"; fi
	if [ "$3" = --dry-run ]; then
		printf '%s clean would:\n  nothing to remove\n' "$2"
		if [ -e "$dir/.refuse-$2" ]; then echo 'but is blocked by:'; sed 1d "$dir/.refuse-$2"; fi
		exit 0
	fi
	if [ -e "$dir/.refuse-$2" ]; then cat "$dir/.refuse-$2" >&2; exit 1; fi
	if [ -e "$dir/.fail-$2" ]; then cat "$dir/.fail-$2" >&2; exit 1; fi
	printf '%s cleaned:\n  nothing to remove\n' "$2" ;;
set)
	if [ -e "$dir/.refuse-set" ]; then echo 'ticket: the ledger is locked' >&2; exit 1; fi
	sed "s/\"status\": \"[a-z-]*\"/\"status\": \"$4\"/" "$dir/$2.json" > "$dir/$2.tmp" && mv "$dir/$2.tmp" "$dir/$2.json"
	echo "$2: $3=$4" ;;
*) echo "ticket: unknown command $1" >&2; exit 1 ;;
esac
`

// newCloseOutEnv is a ticket env without the fixture tickets, whose ticket CLI is standInCloseOut and
// whose terminals are a private tmux server.
func newCloseOutEnv(t *testing.T) (*ticketEnv, *tmuxCtl) {
	t.Helper()
	e := newTicketEnv(t)
	for _, key := range []string{"T-1", "T-2", "T-3", "T-4", "T-5"} {
		if err := os.Remove(filepath.Join(e.tickets, key+".json")); err != nil {
			t.Fatal(err)
		}
	}
	writeScript(t, e.srv.cfg.TicketCLI, standInCloseOut, "@DIR@", e.tickets, "@LOG@", e.cliLog)
	tc := startTestTmux(t)
	e.o.term = &terminals{s: e.srv, tmux: tc, shell: testShell(t), host: "test-host"}
	return e, tc
}

// ticket writes a ledger entry, with the Jira status and category of its jira_sync when given, read
// from Jira an hour ago.
func (e *ticketEnv) ticket(t *testing.T, key, status, jira, category string) {
	t.Helper()
	e.ticketCompleted(t, key, status, jira, category, "2026-10-15")
}

// ticketCompleted writes a ledger entry as ticket does, completed on the given day.
func (e *ticketEnv) ticketCompleted(t *testing.T, key, status, jira, category, completed string) {
	t.Helper()
	sync := "null"
	if jira != "" {
		sync = fmt.Sprintf(`{"status": %q, "category": %q, "checked": %q}`, jira, category, rfc3339(time.Now().Add(-time.Hour)))
	}
	writeFile(t, filepath.Join(e.tickets, key+".json"),
		fmt.Sprintf(`{"key": %q, "status": %q, "completed": %q, "jira_sync": %s}`, key, status, completed, sync))
}

// terminal starts a session of the terminals for the ticket, tagged with its key, kind and space,
// running argv, and returns its pane's process.
func (e *ticketEnv) terminal(t *testing.T, tc *tmuxCtl, name, ticket, kind string, argv ...string) int {
	t.Helper()
	tags := [][2]string{{"@cb_ticket", ticket}, {"@cb_kind", kind}, {"@cb_workspace", filepath.Join(e.spaces, ticket)}}
	if kind == sessionClaude {
		tags = append(tags, [2]string{"@cb_role", ticketRole})
	}
	if err := tc.newSession(newSessionCmd{name: name, dir: e.root, cols: 80, rows: 24, argv: argv, tags: tags, keepDead: true}); err != nil {
		t.Fatal(err)
	}
	return panePID(t, tc, name)
}

// panePID is the process of a session's pane, 0 once it exited: tmux forgets a dead pane's.
func panePID(t *testing.T, tc *tmuxCtl, name string) int {
	t.Helper()
	out := mustTmux(t, tc, "list-panes", "-t", targetPane(name), "-F", "#{pane_pid}")
	if out == "" {
		return 0
	}
	pid, err := strconv.Atoi(out)
	if err != nil {
		t.Fatal(err)
	}
	return pid
}

// sessionNames lists the terminals' sessions by name.
func (e *ticketEnv) sessionNames(t *testing.T) []string {
	t.Helper()
	list, err := e.o.term.sessions()
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, s := range list {
		names = append(names, s.Name)
	}
	slices.Sort(names)
	return names
}

// refresh runs a refresh as the Refresh button does and returns how it went.
func ticketEnvRefresh(e *ticketEnv, t *testing.T) *ticketRefresh {
	t.Helper()
	if rec := call(t, e.mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	return ticketEnvWaitRefresh(e, t)
}

// notes lists the tickets a refresh could not close out, as ticketOps keeps them.
func (e *ticketEnv) notes() []string {
	e.o.mu.Lock()
	defer e.o.mu.Unlock()
	return slices.Sorted(maps.Keys(e.o.notes))
}

// A refresh closes out the merged tickets Done in Jira: once a dry run of `ticket clean` finds
// nothing blocking it, their idle and exited terminals are killed, then `ticket clean` and `ticket
// set KEY status done` run. A ticket whose cleanup would refuse keeps its terminals and stays merged
// with the refusal as its note, and the next refresh closes it out once it can.
func TestTicketsCloseOut(t *testing.T) {
	e, tc := newCloseOutEnv(t)
	e.ticket(t, "CO-1", "merged", "Done", "done")
	e.ticket(t, "CO-2", "merged", "Done", "done")
	e.srv.cfg.JiraWorkflow = exampleJiraWorkflow(t)
	e.ticket(t, "CO-3", "merged", "Ready to Ship", "indeterminate")
	e.ticket(t, "CO-4", "in-review", "Done", "done")
	e.ticket(t, "CO-5", "merged", "", "")
	e.ticket(t, "nt-docs", "merged", "Done", "done")
	ws := filepath.Join(e.spaces, "CO-2")
	writeFile(t, filepath.Join(e.tickets, ".refuse-CO-2"), "ticket: CO-2 not cleaned:\n  web: uncommitted changes in "+filepath.Join(ws, "web")+
		"\n  api: 2 commit(s) in "+filepath.Join(ws, "api")+" that no origin branch has\n")
	e.terminal(t, tc, "CO-1-sh-1", "CO-1", sessionShell, testShell(t)...)
	e.terminal(t, tc, "CO-1-claude", "CO-1", sessionClaude, "/bin/sh", "-c", "exit 3")
	e.terminal(t, tc, "CO-1-2", "CO-1", sessionClaude, "/bin/sh", "-c", "exit 0")
	e.terminal(t, tc, "CO-2-sh-1", "CO-2", sessionShell, testShell(t)...)
	e.terminal(t, tc, "CO-3-sh-1", "CO-3", sessionShell, testShell(t)...)
	for _, name := range []string{"CO-1-claude", "CO-1-2"} {
		if !eventually(5*time.Second, func() bool {
			return mustTmux(t, tc, "display-message", "-p", "-t", targetPane(name), "#{pane_dead}") == "1"
		}) {
			t.Fatalf("%s did not exit", name)
		}
	}

	got := ticketEnvRefresh(e, t)
	reason := "web: uncommitted changes in ~/ws/CO-2/web; api: 2 commit(s) in ~/ws/CO-2/api that no origin branch has"
	if !got.OK || got.Trigger != refreshManual || !slices.Equal(got.Closed, []string{"CO-1"}) ||
		!reflect.DeepEqual(got.Blocked, []autoCleanBlock{{Key: "CO-2", Reason: reason}}) ||
		!reflect.DeepEqual(got.Changed, []statusChange{{Key: "CO-1", From: "merged", To: "done"}}) {
		t.Errorf("refresh = %+v", got)
	}
	wantCLI := []string{"board --refresh", "clean CO-1 --dry-run", "clean CO-1", "set CO-1 status done", "clean CO-2 --dry-run"}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, wantCLI) {
		t.Errorf("ticket calls: %q, want %q", calls, wantCLI)
	}
	if names := e.sessionNames(t); !slices.Equal(names, []string{"CO-2-sh-1", "CO-3-sh-1"}) {
		t.Errorf("sessions left: %v", names)
	}
	refresh, tickets := ticketEnvDashboard(e, t)
	if n := tickets["CO-2"].AutoClean; n == nil || n.Blocked != reason || n.At == "" || tickets["CO-2"].Status != "merged" {
		t.Errorf("CO-2 is %s with note %+v", tickets["CO-2"].Status, n)
	}
	for _, key := range []string{"CO-1", "CO-3", "CO-4", "CO-5", "nt-docs"} {
		if tickets[key].AutoClean != nil {
			t.Errorf("%s has a note: %+v", key, tickets[key].AutoClean)
		}
	}
	if tickets["CO-1"].Status != "done" || !reflect.DeepEqual(refresh, got) {
		t.Errorf("dashboard: CO-1 %s, refresh %+v", tickets["CO-1"].Status, refresh)
	}

	if err := os.Remove(filepath.Join(e.tickets, ".refuse-CO-2")); err != nil {
		t.Fatal(err)
	}
	got = ticketEnvRefresh(e, t)
	if !got.OK || !slices.Equal(got.Closed, []string{"CO-2"}) || len(got.Blocked) != 0 ||
		!reflect.DeepEqual(got.Changed, []statusChange{{Key: "CO-2", From: "merged", To: "done"}}) {
		t.Errorf("second refresh = %+v", got)
	}
	_, tickets = ticketEnvDashboard(e, t)
	if tickets["CO-2"].AutoClean != nil || tickets["CO-2"].Status != "done" || len(e.notes()) != 0 {
		t.Errorf("after the second refresh: CO-2 %s, note %+v, notes %v", tickets["CO-2"].Status, tickets["CO-2"].AutoClean, e.notes())
	}
	for key, want := range map[string]string{"CO-3": "merged", "CO-4": "in-review", "CO-5": "merged", "nt-docs": "merged"} {
		if tickets[key].Status != want {
			t.Errorf("%s is %s, want %s", key, tickets[key].Status, want)
		}
	}
	wantCLI = append(wantCLI, "board --refresh", "clean CO-2 --dry-run", "clean CO-2", "set CO-2 status done")
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, wantCLI) {
		t.Errorf("ticket calls: %q, want %q", calls, wantCLI)
	}
	if names := e.sessionNames(t); !slices.Equal(names, []string{"CO-3-sh-1"}) {
		t.Errorf("sessions left after the second refresh: %v", names)
	}
}

// The close-out kills a ticket's terminals only after the dry run, and before `ticket clean` removes
// the worktrees they sit in.
func TestTicketsCloseOutKillsBeforeClean(t *testing.T) {
	e, tc := newCloseOutEnv(t)
	e.ticket(t, "CO-1", "merged", "Done", "done")
	e.terminal(t, tc, "CO-1-sh-1", "CO-1", sessionShell, testShell(t)...)
	writeFile(t, filepath.Join(e.tickets, ".slow"), "1")
	if rec := call(t, e.mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	for _, step := range []struct {
		call string
		want []string
	}{{"clean CO-1 --dry-run", []string{"CO-1-sh-1"}}, {"clean CO-1", nil}} {
		if !eventually(30*time.Second, func() bool { return slices.Contains(joined(invocations(t, e.cliLog)), step.call) }) {
			t.Fatalf("%s never ran", step.call)
		}
		if names := e.sessionNames(t); !slices.Equal(names, step.want) {
			t.Errorf("sessions while %s runs: %v, want %v", step.call, names, step.want)
		}
	}
	if got := ticketEnvWaitRefresh(e, t); !slices.Equal(got.Closed, []string{"CO-1"}) {
		t.Errorf("refresh = %+v", got)
	}
}

// A ticket whose dry run went through but whose cleanup then failed has lost its terminals, stays
// merged and says why.
func TestTicketsCloseOutCleanFails(t *testing.T) {
	e, tc := newCloseOutEnv(t)
	e.ticket(t, "CO-1", "merged", "Done", "done")
	e.terminal(t, tc, "CO-1-sh-1", "CO-1", sessionShell, testShell(t)...)
	writeFile(t, filepath.Join(e.tickets, ".fail-CO-1"), "ticket: git worktree remove CO-1 did not finish:\n  "+filepath.Join(e.spaces, "CO-1", "api")+": device busy\n")
	got := ticketEnvRefresh(e, t)
	want := "git worktree remove CO-1 did not finish:; ~/ws/CO-1/api: device busy"
	if !got.OK || len(got.Closed) != 0 || !reflect.DeepEqual(got.Blocked, []autoCleanBlock{{Key: "CO-1", Reason: want}}) || len(got.Changed) != 0 {
		t.Errorf("refresh = %+v", got)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"board --refresh", "clean CO-1 --dry-run", "clean CO-1"}) {
		t.Errorf("ticket calls: %q", calls)
	}
	if names := e.sessionNames(t); len(names) != 0 {
		t.Errorf("sessions left: %v", names)
	}
	if _, tickets := ticketEnvDashboard(e, t); tickets["CO-1"].Status != "merged" || tickets["CO-1"].AutoClean == nil || tickets["CO-1"].AutoClean.Blocked != want {
		t.Errorf("CO-1 is %s with note %+v", tickets["CO-1"].Status, tickets["CO-1"].AutoClean)
	}
}

// A close-out kills nothing while a claude of the ticket is starting, busy, waiting or running a
// background shell; once that claude is idle, its terminals go with the ticket.
func TestTicketsCloseOutWaitsForClaude(t *testing.T) {
	e, tc := newCloseOutEnv(t)
	e.ticket(t, "CO-1", "merged", "Done", "done")
	e.terminal(t, tc, "CO-1-sh-1", "CO-1", sessionShell, testShell(t)...)
	pid := e.terminal(t, tc, "CO-1-claude", "CO-1", sessionClaude, sleeper...)
	for _, step := range []struct{ status, waitingFor, want string }{
		{"", "", "claude in CO-1-claude is starting"}, // not registered yet
		{claudeBusy, "", "claude in CO-1-claude is busy"},
		{claudeWaiting, "permission prompt", "CO-1-claude is waiting for you: permission prompt"},
		{claudeShell, "", "claude in CO-1-claude is running a background shell"},
	} {
		if step.status != "" {
			writeProc(t, e.srv.cfg.ClaudeSessionsDir, pid, claudeProc{PID: pid, SessionID: testSessionID, ProcStart: procStartOf(t, pid),
				Kind: "interactive", Status: step.status, WaitingFor: step.waitingFor})
		}
		got := ticketEnvRefresh(e, t)
		if !got.OK || len(got.Closed) != 0 || !reflect.DeepEqual(got.Blocked, []autoCleanBlock{{Key: "CO-1", Reason: step.want}}) {
			t.Errorf("claude %q: refresh = %+v", step.status, got)
		}
		if names := e.sessionNames(t); !slices.Equal(names, []string{"CO-1-claude", "CO-1-sh-1"}) {
			t.Fatalf("claude %q: sessions left: %v", step.status, names)
		}
		if _, tickets := ticketEnvDashboard(e, t); tickets["CO-1"].AutoClean == nil || tickets["CO-1"].AutoClean.Blocked != step.want {
			t.Errorf("claude %q: note %+v", step.status, tickets["CO-1"].AutoClean)
		}
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, slices.Repeat([]string{"board --refresh", "clean CO-1 --dry-run"}, 4)) {
		t.Errorf("ticket calls while claude worked: %q", calls)
	}

	writeProc(t, e.srv.cfg.ClaudeSessionsDir, pid, claudeProc{PID: pid, SessionID: testSessionID, ProcStart: procStartOf(t, pid), Kind: "interactive", Status: claudeIdle})
	if got := ticketEnvRefresh(e, t); !slices.Equal(got.Closed, []string{"CO-1"}) || len(got.Blocked) != 0 {
		t.Errorf("idle claude: refresh = %+v", got)
	}
	if names := e.sessionNames(t); len(names) != 0 {
		t.Errorf("sessions left: %v", names)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls[8:], []string{"board --refresh", "clean CO-1 --dry-run", "clean CO-1", "set CO-1 status done"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// A shell of the ticket at its prompt with a job running in the background keeps the ticket from
// being closed out: killing the shell would take the job with it.
func TestTicketsCloseOutWaitsForBackgroundJobs(t *testing.T) {
	e, tc := newCloseOutEnv(t)
	e.ticket(t, "CO-1", "merged", "Done", "done")
	shell := e.terminal(t, tc, "CO-1-sh-1", "CO-1", sessionShell, testShell(t)...)
	mustTmux(t, tc, "send-keys", "-t", targetPane("CO-1-sh-1"), "-l", "sleep 300 &")
	mustTmux(t, tc, "send-keys", "-t", targetPane("CO-1-sh-1"), "Enter")
	var job int
	if !eventually(5*time.Second, func() bool {
		children, err := childProcesses(context.Background(), []int{shell})
		if err != nil || len(children[shell]) != 1 {
			return false
		}
		job = children[shell][0]
		return mustTmux(t, tc, "display-message", "-p", "-t", targetPane("CO-1-sh-1"), "#{pane_current_command}") == filepath.Base(testShell(t)[0])
	}) {
		t.Fatal("the job did not start in the background")
	}

	got := ticketEnvRefresh(e, t)
	if !got.OK || len(got.Closed) != 0 || !reflect.DeepEqual(got.Blocked, []autoCleanBlock{{Key: "CO-1", Reason: "CO-1-sh-1 is running a background job"}}) {
		t.Errorf("refresh = %+v", got)
	}
	if names := e.sessionNames(t); !slices.Equal(names, []string{"CO-1-sh-1"}) {
		t.Errorf("sessions left: %v", names)
	}
	if err := syscall.Kill(job, 0); err != nil {
		t.Errorf("the job is gone: %v", err)
	}

	if err := syscall.Kill(job, syscall.SIGKILL); err != nil {
		t.Fatal(err)
	}
	if !eventually(5*time.Second, func() bool {
		children, err := childProcesses(context.Background(), []int{shell})
		return err == nil && len(children[shell]) == 0
	}) {
		t.Fatal("the shell kept its job")
	}
	if got := ticketEnvRefresh(e, t); !slices.Equal(got.Closed, []string{"CO-1"}) || len(got.Blocked) != 0 {
		t.Errorf("once the job ended: refresh = %+v", got)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"board --refresh", "clean CO-1 --dry-run", "board --refresh",
		"clean CO-1 --dry-run", "clean CO-1", "set CO-1 status done"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// A shell of the ticket running a command, another terminal working in its space, and a claude
// working on the ticket outside its terminals keep it from being closed out.
func TestTicketsCloseOutWaitsForCommandsAndClaudeElsewhere(t *testing.T) {
	e, tc := newCloseOutEnv(t)
	e.ticket(t, "CO-1", "merged", "Done", "done")
	e.ticket(t, "CO-2", "merged", "Done", "done")
	e.ticket(t, "CO-3", "merged", "Done", "done")
	e.terminal(t, tc, "CO-1-sh-1", "CO-1", sessionShell, sleeper...)
	e.terminal(t, tc, "CO-2-sh-1", "CO-2", sessionShell, testShell(t)...)
	e.terminal(t, tc, "CO-3-sh-1", "CO-3", sessionShell, testShell(t)...)
	inSpace := filepath.Join(e.spaces, "CO-3", "web")
	if err := os.MkdirAll(inSpace, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := tc.newSession(newSessionCmd{name: "docs-sh-1", dir: inSpace, cols: 80, rows: 24, argv: testShell(t),
		tags: [][2]string{{"@cb_kind", sessionShell}, {"@cb_workspace", filepath.Join(e.src, "docs")}}}); err != nil {
		t.Fatal(err)
	}
	if !eventually(5*time.Second, func() bool {
		return mustTmux(t, tc, "display-message", "-p", "-t", targetPane("CO-1-sh-1"), "#{pane_current_command}") == "sleep"
	}) {
		t.Fatal("CO-1-sh-1 does not run sleep")
	}
	pid, start := startSleeper(t)
	writeProc(t, e.srv.cfg.ClaudeSessionsDir, pid, claudeProc{PID: pid, SessionID: testSessionID, ProcStart: start, Kind: "interactive",
		Status: claudeIdle, CWD: filepath.Join(e.spaces, "CO-2", "web")})

	got := ticketEnvRefresh(e, t)
	want := []autoCleanBlock{
		{Key: "CO-1", Reason: "CO-1-sh-1 is running sleep"},
		{Key: "CO-2", Reason: fmt.Sprintf("claude (pid %d) works on CO-2 outside Workbench, in ~/ws/CO-2/web", pid)},
		{Key: "CO-3", Reason: "docs-sh-1 works in ~/ws/CO-3/web"},
	}
	if !got.OK || len(got.Closed) != 0 || !reflect.DeepEqual(got.Blocked, want) {
		t.Errorf("refresh = %+v", got)
	}
	if names := e.sessionNames(t); !slices.Equal(names, []string{"CO-1-sh-1", "CO-2-sh-1", "CO-3-sh-1", "docs-sh-1"}) {
		t.Errorf("sessions left: %v", names)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"board --refresh", "clean CO-1 --dry-run", "clean CO-2 --dry-run", "clean CO-3 --dry-run"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// A ticket cleaned up but not marked done keeps a note, and the next refresh marks it done.
func TestTicketsCloseOutMarkDoneFails(t *testing.T) {
	e, _ := newCloseOutEnv(t)
	e.ticket(t, "CO-1", "merged", "Done", "done")
	writeFile(t, filepath.Join(e.tickets, ".refuse-set"), "")
	got := ticketEnvRefresh(e, t)
	want := "cleaned up, but ticket set CO-1 status done failed: the ledger is locked"
	if !got.OK || len(got.Closed) != 0 || !reflect.DeepEqual(got.Blocked, []autoCleanBlock{{Key: "CO-1", Reason: want}}) || len(got.Changed) != 0 {
		t.Errorf("refresh = %+v", got)
	}
	if _, tickets := ticketEnvDashboard(e, t); tickets["CO-1"].Status != "merged" || tickets["CO-1"].AutoClean == nil || tickets["CO-1"].AutoClean.Blocked != want {
		t.Errorf("CO-1 is %s with note %+v", tickets["CO-1"].Status, tickets["CO-1"].AutoClean)
	}

	if err := os.Remove(filepath.Join(e.tickets, ".refuse-set")); err != nil {
		t.Fatal(err)
	}
	if got := ticketEnvRefresh(e, t); !slices.Equal(got.Closed, []string{"CO-1"}) || len(got.Blocked) != 0 {
		t.Errorf("second refresh = %+v", got)
	}
	if notes := e.notes(); len(notes) != 0 {
		t.Errorf("notes left: %v", notes)
	}
	once := []string{"board --refresh", "clean CO-1 --dry-run", "clean CO-1", "set CO-1 status done"}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, slices.Concat(once, once)) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// No close-out follows a board refresh that failed.
func TestTicketsCloseOutNeedsTheBoardRefresh(t *testing.T) {
	e, _ := newCloseOutEnv(t)
	e.ticket(t, "CO-1", "merged", "Done", "done")
	writeFile(t, filepath.Join(e.tickets, ".board-fails"), "")
	got := ticketEnvRefresh(e, t)
	if got.OK || !strings.Contains(got.Error, "board --refresh") || len(got.Closed) != 0 || len(got.Blocked) != 0 {
		t.Errorf("refresh = %+v", got)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"board --refresh"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// Nor does one follow a board refresh the refresh's deadline cut off, though it read Jira first.
func TestTicketsCloseOutNeedsTheBoardRefreshInTime(t *testing.T) {
	e, _ := newCloseOutEnv(t)
	e.ticket(t, "CO-1", "merged", "Done", "done")
	e.o.timeout = time.Second
	writeFile(t, filepath.Join(e.tickets, ".slow"), "3")
	got := ticketEnvRefresh(e, t)
	if got.OK || got.Error != "timed out after 1s" || len(got.Closed) != 0 || len(got.Blocked) != 0 {
		t.Errorf("refresh = %+v", got)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"board --refresh"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// A board refresh that could not read Jira, which it only warns about, leaves the Jira statuses of
// before: no ticket is closed out on them, and the notes stay. The next refresh that reads Jira
// closes the tickets out.
func TestTicketsCloseOutNeedsAFreshJiraRead(t *testing.T) {
	e, _ := newCloseOutEnv(t)
	e.ticket(t, "CO-2", "merged", "Done", "done")
	writeFile(t, filepath.Join(e.tickets, ".refuse-CO-2"), "ticket: CO-2 not cleaned:\n  web: uncommitted changes in /x\n")
	if got := ticketEnvRefresh(e, t); len(got.Blocked) != 1 {
		t.Fatalf("refresh = %+v", got)
	}

	e.ticket(t, "CO-1", "merged", "Done", "done")
	e.ticket(t, "CO-2", "merged", "Done", "done") // its last Jira read an hour old, not of the second the next refresh starts in
	writeFile(t, filepath.Join(e.tickets, ".jira-fails"), "")
	if err := os.Remove(filepath.Join(e.tickets, ".refuse-CO-2")); err != nil {
		t.Fatal(err)
	}
	got := ticketEnvRefresh(e, t)
	if !got.OK || len(got.Closed) != 0 || len(got.Blocked) != 0 || !slices.Equal(got.Warnings, []string{"jira: twg batch read failed; statuses may be stale"}) {
		t.Errorf("refresh without Jira = %+v", got)
	}
	if notes := e.notes(); !slices.Equal(notes, []string{"CO-2"}) {
		t.Errorf("notes: %v", notes)
	}

	if err := os.Remove(filepath.Join(e.tickets, ".jira-fails")); err != nil {
		t.Fatal(err)
	}
	if got := ticketEnvRefresh(e, t); !slices.Equal(got.Closed, []string{"CO-1", "CO-2"}) || len(got.Blocked) != 0 {
		t.Errorf("refresh with Jira = %+v", got)
	}
	want := []string{"board --refresh", "clean CO-2 --dry-run", "board --refresh", "board --refresh",
		"clean CO-1 --dry-run", "clean CO-1", "set CO-1 status done", "clean CO-2 --dry-run", "clean CO-2", "set CO-2 status done"}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, want) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// The statuses a refresh changed are those its board refresh and its close-outs changed: a ticket
// the board moved to merged and its close-out to done changed once, and one moved by hand while the
// close-outs ran is no change of the refresh's.
func TestTicketsCloseOutChangesAreItsOwn(t *testing.T) {
	e, _ := newCloseOutEnv(t)
	e.ticket(t, "CO-1", "in-review", "Done", "done")
	e.ticket(t, "CO-2", "merged", "Done", "done")
	e.ticket(t, "X-1", "implementing", "In Progress", "indeterminate")
	writeFile(t, filepath.Join(e.tickets, ".merge-CO-1"), "")
	writeFile(t, filepath.Join(e.tickets, ".slow"), "1")
	if rec := call(t, e.mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	if !eventually(30*time.Second, func() bool { return slices.Contains(joined(invocations(t, e.cliLog)), "clean CO-1") }) {
		t.Fatal("clean never ran")
	}
	if rec := call(t, e.mux, "POST", "/api/tickets/status", map[string]any{"key": "X-1", "status": "parked"}); rec.Code != http.StatusOK {
		t.Fatalf("status: %d %s", rec.Code, rec.Body)
	}
	got := ticketEnvWaitRefresh(e, t)
	want := []statusChange{{Key: "CO-1", From: "in-review", To: "done"}, {Key: "CO-2", From: "merged", To: "done"}}
	if !got.OK || !slices.Equal(got.Closed, []string{"CO-1", "CO-2"}) || !reflect.DeepEqual(got.Changed, want) {
		t.Errorf("refresh = %+v", got)
	}
	calls := joined(invocations(t, e.cliLog))
	closeOuts := slices.DeleteFunc(slices.Clone(calls), func(c string) bool { return c == "set X-1 status parked" })
	if len(closeOuts) != len(calls)-1 || !slices.Equal(closeOuts, []string{"board --refresh", "clean CO-1 --dry-run", "clean CO-1",
		"set CO-1 status done", "clean CO-2 --dry-run", "clean CO-2", "set CO-2 status done"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// A close-out holds its ticket's submit slot: a submit of the ticket meanwhile is turned away, and a
// submit running keeps the ticket from being closed out.
func TestTicketsCloseOutHoldsTheSubmitSlot(t *testing.T) {
	e, _ := newCloseOutEnv(t)
	e.ticket(t, "CO-1", "merged", "Done", "done")
	e.ticket(t, "CO-2", "merged", "Done", "done")
	writeFile(t, filepath.Join(e.tickets, ".slow"), "1")
	if held, free := e.o.claimSubmit("CO-2", "a submit of CO-2 is running"); !free {
		t.Fatalf("CO-2's submit slot is held: %s", held)
	}
	if rec := call(t, e.mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	if !eventually(30*time.Second, func() bool { return slices.Contains(joined(invocations(t, e.cliLog)), "clean CO-1 --dry-run") }) {
		t.Fatal("the close-out never started")
	}
	rec := call(t, e.mux, "POST", "/api/tickets/submit", map[string]any{"key": "CO-1", "fresh": true})
	if got := decode[submitConflict](t, rec); rec.Code != http.StatusConflict || got.Reason != "submitting" || got.Detail != "CO-1 is being closed out" {
		t.Errorf("submit during the close-out: %d %s", rec.Code, rec.Body)
	}
	got := ticketEnvWaitRefresh(e, t)
	if !slices.Equal(got.Closed, []string{"CO-1"}) || !reflect.DeepEqual(got.Blocked, []autoCleanBlock{{Key: "CO-2", Reason: "a submit of CO-2 is running"}}) {
		t.Errorf("refresh = %+v", got)
	}
	e.o.releaseSubmit("CO-2")
	if held, free := e.o.claimSubmit("CO-1", "a submit of CO-1 is running"); !free {
		t.Errorf("the close-out kept CO-1's submit slot: %s", held)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"board --refresh", "clean CO-1 --dry-run", "clean CO-1", "set CO-1 status done"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// A merged ticket a refresh could not close out is on the board whatever its age, so that its note
// shows; closed out, it is as old as it was.
func TestTicketsCloseOutOldTicketShowsItsNote(t *testing.T) {
	e, _ := newCloseOutEnv(t)
	e.ticketCompleted(t, "CO-9", "merged", "Done", "done", "2025-06-01")
	writeFile(t, filepath.Join(e.tickets, ".refuse-CO-9"), "ticket: CO-9 not cleaned:\n  web: uncommitted changes in /x\n")
	board := func() (*dashTicket, int) {
		t.Helper()
		body := decode[struct {
			Tickets   []*dashTicket `json:"tickets"`
			DoneOlder int           `json:"doneOlder"`
		}](t, call(t, e.mux, "GET", "/api/dashboard", nil))
		i := slices.IndexFunc(body.Tickets, func(tk *dashTicket) bool { return tk.Key == "CO-9" })
		if i < 0 {
			return nil, body.DoneOlder
		}
		return body.Tickets[i], body.DoneOlder
	}
	if tk, _ := board(); tk != nil {
		t.Errorf("CO-9 is on the board before a refresh tried it: %+v", tk)
	}
	ticketEnvRefresh(e, t)
	if tk, _ := board(); tk == nil || tk.AutoClean == nil || tk.AutoClean.Blocked != "web: uncommitted changes in /x" {
		t.Errorf("CO-9 after its close-out was blocked: %+v", tk)
	}

	if err := os.Remove(filepath.Join(e.tickets, ".refuse-CO-9")); err != nil {
		t.Fatal(err)
	}
	if got := ticketEnvRefresh(e, t); !slices.Equal(got.Closed, []string{"CO-9"}) {
		t.Errorf("refresh = %+v", got)
	}
	if tk, older := board(); tk != nil || older != 1 {
		t.Errorf("CO-9 closed out: %+v, %d done older", tk, older)
	}
}

// A note shows while its ticket is still to be closed out. The routes that change a ticket forget
// its note at once, the dashboard the note of a ticket it finds reopened in Jira, and every refresh,
// whether or not its board refresh went well, those of the tickets moved or gone meanwhile, so that
// none comes back when its ticket is merged again.
func TestTicketsCloseOutNoteGoesWithTheTicket(t *testing.T) {
	e, _ := newCloseOutEnv(t)
	for _, key := range []string{"CO-1", "CO-2", "CO-3", "CO-4", "CO-5"} {
		e.ticket(t, key, "merged", "Done", "done")
		writeFile(t, filepath.Join(e.tickets, ".refuse-"+key), "ticket: "+key+" not cleaned:\n  web: uncommitted changes in /x\n")
	}
	if got := ticketEnvRefresh(e, t); len(got.Blocked) != 5 {
		t.Fatalf("refresh = %+v", got)
	}

	if rec := call(t, e.mux, "POST", "/api/tickets/status", map[string]any{"key": "CO-1", "status": "parked"}); rec.Code != http.StatusOK {
		t.Fatalf("status: %d %s", rec.Code, rec.Body)
	}
	if notes := e.notes(); slices.Contains(notes, "CO-1") {
		t.Errorf("CO-1 moved keeps its note: %v", notes)
	}
	e.ticket(t, "CO-2", "merged", "In Progress", "indeterminate")
	if err := os.Remove(filepath.Join(e.tickets, "CO-3.json")); err != nil {
		t.Fatal(err)
	}
	_, tickets := ticketEnvDashboard(e, t)
	if tickets["CO-1"].AutoClean != nil || tickets["CO-2"].AutoClean != nil || tickets["CO-4"].AutoClean == nil {
		t.Errorf("notes: CO-1 %+v, CO-2 %+v, CO-4 %+v", tickets["CO-1"].AutoClean, tickets["CO-2"].AutoClean, tickets["CO-4"].AutoClean)
	}
	if notes := e.notes(); !slices.Equal(notes, []string{"CO-3", "CO-4", "CO-5"}) {
		t.Errorf("notes after the dashboard read: %v", notes)
	}

	e.ticket(t, "CO-4", "parked", "Done", "done") // as the ticket CLI run elsewhere would
	writeFile(t, filepath.Join(e.tickets, ".board-fails"), "")
	if got := ticketEnvRefresh(e, t); got.OK {
		t.Fatalf("refresh = %+v", got)
	}
	if notes := e.notes(); !slices.Equal(notes, []string{"CO-5"}) {
		t.Errorf("notes after a refresh that failed: %v", notes)
	}
	e.ticket(t, "CO-4", "merged", "Done", "done")
	if _, tickets := ticketEnvDashboard(e, t); tickets["CO-4"].AutoClean != nil || tickets["CO-5"].AutoClean == nil {
		t.Errorf("notes: CO-4 %+v, CO-5 %+v", tickets["CO-4"].AutoClean, tickets["CO-5"].AutoClean)
	}

	if err := os.Remove(filepath.Join(e.tickets, ".board-fails")); err != nil {
		t.Fatal(err)
	}
	got := ticketEnvRefresh(e, t)
	blocked := []autoCleanBlock{{Key: "CO-4", Reason: "web: uncommitted changes in /x"}, {Key: "CO-5", Reason: "web: uncommitted changes in /x"}}
	if !reflect.DeepEqual(got.Blocked, blocked) || len(got.Closed) != 0 {
		t.Errorf("refresh = %+v", got)
	}
	if err := os.Remove(filepath.Join(e.tickets, ".refuse-CO-5")); err != nil {
		t.Fatal(err)
	}
	if rec := call(t, e.mux, "POST", "/api/tickets/clean", map[string]any{"key": "CO-5"}); rec.Code != http.StatusOK || !decode[cleanResult](t, rec).OK {
		t.Fatalf("clean: %d %s", rec.Code, rec.Body)
	}
	if notes := e.notes(); !slices.Equal(notes, []string{"CO-4"}) {
		t.Errorf("notes after cleaning CO-5 up by hand: %v", notes)
	}
	want := []string{"board --refresh", "clean CO-1 --dry-run", "clean CO-2 --dry-run", "clean CO-3 --dry-run", "clean CO-4 --dry-run", "clean CO-5 --dry-run",
		"set CO-1 status parked", "board --refresh", "board --refresh", "clean CO-4 --dry-run", "clean CO-5 --dry-run", "clean CO-5"}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, want) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// Each command of a close-out times out on its own: a board refresh that took most of the refresh's
// time leaves the cleanup its full time, and the refresh runs until its close-outs end.
func TestTicketsCloseOutOutlastsTheRefresh(t *testing.T) {
	e, _ := newCloseOutEnv(t)
	e.ticket(t, "CO-1", "merged", "Done", "done")
	e.o.timeout = 2 * time.Second
	writeFile(t, filepath.Join(e.tickets, ".slow"), "1.3")
	start := time.Now()
	if rec := call(t, e.mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	if !eventually(30*time.Second, func() bool { return slices.Contains(joined(invocations(t, e.cliLog)), "clean CO-1") }) {
		t.Fatal("clean never ran")
	}
	if st := ticketOpsOf(e.srv).refreshState(); !st.Running {
		t.Errorf("the refresh ended before its close-out: %+v", st)
	}
	got := ticketEnvWaitRefresh(e, t)
	if !got.OK || !slices.Equal(got.Closed, []string{"CO-1"}) || len(got.Blocked) != 0 {
		t.Errorf("refresh = %+v", got)
	}
	if took := time.Since(start); took < e.o.timeout {
		t.Errorf("the refresh took %s, not past its %s deadline", took, e.o.timeout)
	}
}

// refresh_every's loop starts refreshes, marked auto, until it is stopped.
func TestTicketsAutoRefresh(t *testing.T) {
	e, _ := newCloseOutEnv(t)
	e.ticket(t, "CO-1", "merged", "Done", "done")
	ctx, cancel := context.WithCancel(context.Background())
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		ticketOpsOf(e.srv).autoRefresh(ctx, 10*time.Millisecond, 50*time.Millisecond)
	}()
	t.Cleanup(func() { cancel(); <-stopped })
	boards := func() int {
		return strings.Count(strings.Join(joined(invocations(t, e.cliLog)), "\n"), "board --refresh")
	}
	if !eventually(30*time.Second, func() bool { return boards() >= 2 }) {
		t.Fatalf("%d board refreshes", boards())
	}
	cancel()
	select {
	case <-stopped:
	case <-time.After(10 * time.Second):
		t.Fatal("the loop did not stop")
	}
	if got := ticketEnvWaitRefresh(e, t); got.Trigger != refreshAuto || !got.OK {
		t.Errorf("refresh = %+v", got)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls[:5], []string{"board --refresh", "clean CO-1 --dry-run", "clean CO-1", "set CO-1 status done", "board --refresh"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// GET /api/dashboard tells the frontend how often the background refresh runs.
func TestDashboardRefreshEvery(t *testing.T) {
	e := newTicketEnv(t)
	every := func() int {
		rec := call(t, e.mux, "GET", "/api/dashboard", nil)
		return decode[struct {
			RefreshEvery int `json:"refreshEvery"`
		}](t, rec).RefreshEvery
	}
	if n := every(); n != 0 {
		t.Errorf("refreshEvery without refresh_every = %d", n)
	}
	e.srv.cfg.RefreshEvery = "30m" // set after the routes: no loop starts
	if n := every(); n != 1800 {
		t.Errorf("refreshEvery = %d, want 1800", n)
	}
}

// A refresh closes out a merged ticket Jira has done, but for one in the workflow's merged status,
// merged and waiting for a release, which without a merged status is done like any other.
func TestCloseOutCandidate(t *testing.T) {
	w, generic := exampleWorkflow(t), (&config{builtin: &settingDefaults{}}).jiraWorkflow()
	done := &jiraSync{Status: "Done", Category: "done"}
	shipping := &jiraSync{Status: "Ready to Ship", Category: "done"}
	for _, tc := range []struct {
		w           workflow
		key, status string
		jira        *jiraSync
		want        bool
	}{
		{w, "PROJ-1", "merged", done, true},
		{w, "PROJ-1", "merged", &jiraSync{Status: "Won't Do", Category: "done"}, true},
		{w, "PROJ-1", "done", done, false},
		{w, "PROJ-1", "in-review", done, false},
		{w, "PROJ-1", "merged", nil, false},
		{w, "PROJ-1", "merged", &jiraSync{Status: "Ready to Ship", Category: "indeterminate"}, false},
		{w, "PROJ-1", "merged", shipping, false},
		{w, "PROJ-1", "merged", &jiraSync{Status: "ready to ship ", Category: "done"}, false},
		{generic, "PROJ-1", "merged", shipping, true},
		{w, "PROJ-1", "merged", &jiraSync{Status: "In Progress", Category: "indeterminate"}, false},
		{w, "nt-docs-cleanup", "merged", done, false},
		{w, "NT-7", "merged", done, true},
		{w, "a b", "merged", done, false},
		{w, "-x", "merged", done, false},
	} {
		if got := closeOutCandidate(tc.w, tc.key, tc.status, tc.jira); got != tc.want {
			t.Errorf("%s %s %+v: %v, want %v", tc.key, tc.status, tc.jira, got, tc.want)
		}
	}
}

// tixOps runs the ticket tool tix for home /home/me.
func tixOps() *ticketOps {
	return &ticketOps{ticketTool: &ticketTool{s: serverWith(&config{TicketCLI: "/home/me/bin/tix"}), env: []string{"HOME=/home/me"}}}
}

// A failure is worded without the tool's own "tix: " prefix, which is its name; another prefix stays.
func TestCloseOutFailure(t *testing.T) {
	o := tixOps()
	for _, tc := range []struct {
		st   cliStep
		want string
	}{
		{cliStep{Cmd: "tix clean PROJ-1003", ExitCode: 1, Output: "tix: PROJ-1003 not cleaned:\n  web: uncommitted changes in /home/me/code/spaces/PROJ-1003/web\n" +
			"  api: 2 commit(s) in /home/me/code/spaces/PROJ-1003/api that no origin branch has"},
			"web: uncommitted changes in ~/code/spaces/PROJ-1003/web; api: 2 commit(s) in ~/code/spaces/PROJ-1003/api that no origin branch has"},
		{cliStep{Cmd: "tix clean PROJ-1003", ExitCode: 2, Output: "tix: git failed\n\nexit status 4"}, "git failed; exit status 4"},
		{cliStep{Cmd: "tix clean PROJ-1003", ExitCode: 2, Output: "ticket: another tool's line"}, "ticket: another tool's line"},
		{cliStep{Cmd: "tix clean PROJ-1003", ExitCode: 1, Output: "tix: PROJ-1003 not cleaned:"}, "tix: PROJ-1003 not cleaned:"},
		{cliStep{Cmd: "tix clean PROJ-1003", ExitCode: 1}, "tix clean PROJ-1003 exited with status 1"},
		{cliStep{Cmd: "tix clean PROJ-1003", ExitCode: -1, Output: "timed out after 3m0s"}, "timed out after 3m0s"},
		{cliStep{Cmd: "tix clean PROJ-1003", ExitCode: 1, Output: "in /home/meg/x and /home/me"}, "in /home/meg/x and /home/me"},
	} {
		if got := o.failure(tc.st, "PROJ-1003"); got != tc.want {
			t.Errorf("failure(%q) = %q, want %q", tc.st.Output, got, tc.want)
		}
	}
}

func TestCloseOutCleanBlocked(t *testing.T) {
	o := tixOps()
	for _, tc := range []struct {
		st   cliStep
		want string
	}{
		{cliStep{Cmd: "tix clean PROJ-1003 --dry-run", Output: "PROJ-1003 clean would:\n  web: remove /home/me/code/spaces/PROJ-1003/web (git worktree remove)\n" +
			"  web: delete merged branch me/PROJ-1003"}, ""},
		{cliStep{Cmd: "tix clean PROJ-1003 --dry-run", Output: "PROJ-1003 clean would:\n  web: remove /home/me/code/spaces/PROJ-1003/web (git worktree remove)\n" +
			"but is blocked by:\n  web: uncommitted changes in /home/me/code/spaces/PROJ-1003/web\n  api: 2 commit(s) on me/PROJ-1003 that no origin branch has"},
			"web: uncommitted changes in ~/code/spaces/PROJ-1003/web; api: 2 commit(s) on me/PROJ-1003 that no origin branch has"},
		{cliStep{Cmd: "tix clean PROJ-1003 --dry-run", Output: "PROJ-1003 clean would:\n  nothing to remove\nbut is blocked by:"}, "tix clean PROJ-1003 would refuse"},
		{cliStep{Cmd: "tix clean PROJ-1003 --dry-run", ExitCode: 1, Output: "tix: unknown ticket PROJ-1003 (run: tix start PROJ-1003)"},
			"unknown ticket PROJ-1003 (run: tix start PROJ-1003)"},
		{cliStep{Cmd: "tix clean PROJ-1003 --dry-run", ExitCode: -1, Output: "timed out after 3m0s"}, "timed out after 3m0s"},
	} {
		if got := o.cleanBlocked(tc.st, "PROJ-1003"); got != tc.want {
			t.Errorf("cleanBlocked(%q) = %q, want %q", tc.st.Output, got, tc.want)
		}
	}

	// the drawer shows the reason whole: a ticket of several repos lists every repo's line
	var out, want []string
	for _, repo := range []string{"web", "api", "jobs", "search", "worker"} {
		out = append(out, fmt.Sprintf("  %s: uncommitted changes in /home/me/code/spaces/PROJ-1003/%s\n  %s: 1 commit(s) in /home/me/code/spaces/PROJ-1003/%s that no origin branch has", repo, repo, repo, repo))
		want = append(want, fmt.Sprintf("%s: uncommitted changes in ~/code/spaces/PROJ-1003/%s; %s: 1 commit(s) in ~/code/spaces/PROJ-1003/%s that no origin branch has", repo, repo, repo, repo))
	}
	long := cliStep{Cmd: "tix clean PROJ-1003 --dry-run", Output: "PROJ-1003 clean would:\n  nothing to remove\nbut is blocked by:\n" + strings.Join(out, "\n")}
	if got := o.cleanBlocked(long, "PROJ-1003"); got != strings.Join(want, "; ") {
		t.Errorf("a long refusal is cut: %q", got)
	}
	if got := o.cleanBlocked(cliStep{Cmd: long.Cmd, Output: "but is blocked by:\n  " + strings.Repeat("x", 3000)}, "PROJ-1003"); utf8.RuneCountInString(got) != blockedLen+1 || !strings.HasSuffix(got, "…") {
		t.Errorf("an endless refusal is %d runes", utf8.RuneCountInString(got))
	}
}

func TestPaneBusy(t *testing.T) {
	now := time.Date(2026, 10, 16, 12, 0, 0, 0, time.UTC)
	pane := func(kind, command string) *tmuxPane {
		return &tmuxPane{Session: "K-1-x", Kind: kind, Command: command, Activity: now.Add(-time.Minute).Unix()}
	}
	proc := func(status, waitingFor string) *claudeProc {
		return &claudeProc{PID: 9, Status: status, WaitingFor: waitingFor}
	}
	dead := pane(sessionClaude, "claude")
	dead.Dead = true
	codexNow := pane(sessionCodex, "node")
	codexNow.Activity = now.Unix()
	for _, tc := range []struct {
		name     string
		pane     *tmuxPane
		proc     *claudeProc
		jobs     bool
		launched time.Time
		want     string
	}{
		{"exited", dead, nil, false, time.Time{}, ""},
		{"shell at its prompt", pane(sessionShell, "sh"), nil, false, time.Time{}, ""},
		{"login shell", pane("", "-sh"), nil, false, time.Time{}, ""},
		{"shell with a job", pane(sessionShell, "sh"), nil, true, time.Time{}, "K-1-x is running a background job"},
		{"shell running make", pane(sessionShell, "make"), nil, false, time.Time{}, "K-1-x is running make"},
		{"shell running make, with a job", pane(sessionShell, "make"), nil, true, time.Time{}, "K-1-x is running make"},
		{"quiet codex", pane(sessionCodex, "node"), nil, false, time.Time{}, ""},
		{"codex printing", codexNow, nil, false, time.Time{}, "codex in K-1-x has recent output"},
		{"idle claude", pane(sessionClaude, "claude"), proc(claudeIdle, ""), false, time.Time{}, ""},
		{"busy claude", pane(sessionClaude, "claude"), proc(claudeBusy, ""), false, time.Time{}, "claude in K-1-x is busy"},
		{"waiting claude", pane(sessionClaude, "claude"), proc(claudeWaiting, "permission prompt"), false, time.Time{}, "K-1-x is waiting for you: permission prompt"},
		{"waiting claude, unsaid", pane(sessionClaude, "claude"), proc(claudeWaiting, ""), false, time.Time{}, "K-1-x is waiting for you: needs input"},
		{"claude with a background shell", pane(sessionClaude, "claude"), proc(claudeShell, ""), false, time.Time{}, "claude in K-1-x is running a background shell"},
		{"claude of a newer status", pane(sessionClaude, "claude"), proc("compacting", ""), false, time.Time{}, "claude in K-1-x is busy"},
		{"claude started from a shell", pane(sessionShell, "claude"), proc(claudeBusy, ""), false, time.Time{}, "claude in K-1-x is busy"},
		{"idle claude started from a shell", pane(sessionShell, "claude"), proc(claudeIdle, ""), false, time.Time{}, ""},
		{"idle claude started from a shell with a job", pane(sessionShell, "claude"), proc(claudeIdle, ""), true, time.Time{}, "K-1-x is running a background job"},
		{"claude starting", pane(sessionClaude, "claude"), nil, false, now.Add(-5 * time.Second), "claude in K-1-x is starting"},
		{"claude stuck at a prompt of its own", pane(sessionClaude, "claude"), nil, false, now.Add(-time.Minute), "K-1-x is waiting for you: check the terminal"},
	} {
		if got := paneBusy(tc.pane, tc.proc, tc.jobs, now, tc.launched); got != tc.want {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestTicketsClean(t *testing.T) {
	e := newTicketEnv(t)
	tc := startTestTmux(t)
	e.o.term = &terminals{s: e.srv, tmux: tc}
	for _, s := range []struct{ name, ticket, workspace string }{
		{"T-4-claude", "T-4", ""},
		{"t-4-sh-1", "", filepath.Join(e.spaces, "T-4")},
		{"other-sh-1", "", filepath.Join(e.spaces, "T-1")},
	} {
		tags := [][2]string{{"@cb_ticket", s.ticket}, {"@cb_workspace", s.workspace}}
		if err := tc.newSession(newSessionCmd{name: s.name, dir: e.root, cols: 80, rows: 24, argv: sleeper, tags: tags}); err != nil {
			t.Fatal(err)
		}
	}
	sessionNames := func() []string {
		list, err := e.o.term.sessions()
		if err != nil {
			t.Fatal(err)
		}
		var names []string
		for _, s := range list {
			names = append(names, s.Name)
		}
		slices.Sort(names)
		return names
	}

	rec := call(t, e.mux, "POST", "/api/tickets/clean", map[string]any{"key": "T-4", "dryRun": true, "killSessions": true, "archive": true})
	terminals := belonging{Kind: endTerminals, What: "2 terminals", Names: []string{"T-4-claude", "t-4-sh-1"}, Goes: true, Live: true, Busy: true,
		Note: "T-4-claude is running sleep; t-4-sh-1 is running sleep"}
	wantPreview := cleanPreview{OK: true, Steps: []cliStep{{Cmd: "ticket clean T-4 --dry-run", Output: "T-4 clean would:\n  web: delete merged branch me/T-4"}},
		Sessions: []string{"T-4-claude", "t-4-sh-1"}, Belongings: []belonging{terminals}}
	if got := decode[cleanPreview](t, rec); !reflect.DeepEqual(got, wantPreview) {
		t.Errorf("dry run = %+v", got)
	}
	if names := sessionNames(); !slices.Equal(names, []string{"T-4-claude", "other-sh-1", "t-4-sh-1"}) {
		t.Errorf("the dry run touched sessions: %v", names)
	}

	rec = call(t, e.mux, "POST", "/api/tickets/clean", map[string]any{"key": "T-4", "killSessions": true, "markDone": true, "archive": true})
	kill := "tmux -L " + tc.socket + " kill-session -t ="
	want := cleanResult{OK: true, Killed: []string{"T-4-claude", "t-4-sh-1"}, Steps: []cliStep{
		{Cmd: kill + "T-4-claude"},
		{Cmd: kill + "t-4-sh-1"},
		{Cmd: "ticket clean T-4", Output: "T-4 cleaned:\n  web: delete merged branch me/T-4"},
		{Cmd: "ticket archive T-4", Output: "T-4 archived to " + filepath.Join(e.tickets, "archive", "T-4.json")},
	}, Ended: []belonging{{Kind: endTerminals, What: "2 terminals", Names: terminals.Names, Goes: true, Live: true, Busy: true, Note: "killed"}}}
	if got := decode[cleanResult](t, rec); !reflect.DeepEqual(got, want) {
		t.Errorf("clean = %+v\nwant %+v", got, want)
	}
	if names := sessionNames(); !slices.Equal(names, []string{"other-sh-1"}) {
		t.Errorf("sessions left: %v", names)
	}
	if _, err := os.Stat(filepath.Join(e.tickets, "archive", "T-4.json")); err != nil {
		t.Errorf("T-4 was not archived: %v", err)
	}

	rec = call(t, e.mux, "POST", "/api/tickets/clean", map[string]any{"key": "T-1", "markDone": true})
	// a terminal working in T-1's space stays, End sessions off, and so do the dev env lock and the jobs
	want = cleanResult{OK: true, Killed: []string{}, Steps: []cliStep{
		{Cmd: "ticket set T-1 status done", Output: "T-1: status=done"},
		{Cmd: "ticket clean T-1", Output: "T-1 cleaned:\n  web: delete merged branch me/T-1"},
	}, Ended: []belonging{{Kind: endTerminals, What: "1 terminal", Names: []string{"other-sh-1"}, Live: true, Busy: true, Note: "other-sh-1 is running sleep",
		Why: "End sessions is off, so it runs on"}}}
	if got := decode[cleanResult](t, rec); !reflect.DeepEqual(got, want) {
		t.Errorf("clean T-1 = %+v", got)
	}

	rec = call(t, e.mux, "POST", "/api/tickets/clean", map[string]any{"key": "T-5", "markDone": false, "archive": true})
	want = cleanResult{Killed: []string{}, Steps: []cliStep{
		{Cmd: "ticket clean T-5", ExitCode: 1, Output: "ticket: T-5 not cleaned:\n  api: uncommitted changes in /x"},
	}}
	if got := decode[cleanResult](t, rec); rec.Code != http.StatusOK || !reflect.DeepEqual(got, want) {
		t.Errorf("refused clean = %d %+v", rec.Code, got)
	}
	if _, err := os.Stat(filepath.Join(e.tickets, "T-5.json")); err != nil {
		t.Error("T-5 was archived although its cleanup failed")
	}

	rec = call(t, e.mux, "POST", "/api/tickets/clean", map[string]any{"key": "T-5", "force": true})
	want = cleanResult{OK: true, Killed: []string{}, Steps: []cliStep{
		{Cmd: "ticket clean T-5 --force", Output: "T-5 cleaned:\n  api: remove /x (git worktree remove)\nforced; what it discarded is backed up in /b/T-5"},
	}}
	if got := decode[cleanResult](t, rec); !reflect.DeepEqual(got, want) {
		t.Errorf("forced clean = %+v", got)
	}
	if rec := call(t, e.mux, "POST", "/api/tickets/clean", map[string]any{"key": "T-5", "force": "maybe"}); rec.Code != http.StatusBadRequest {
		t.Errorf("a bad force flag: %d", rec.Code)
	}

	wantCLI := []string{"clean T-4 --dry-run", "clean T-4", "archive T-4", "set T-1 status done", "clean T-1", "clean T-5", "clean T-5 --force"}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, wantCLI) {
		t.Errorf("ticket calls: %q", calls)
	}
}

func TestTicketsStatusAndArchive(t *testing.T) {
	e := newTicketEnv(t)
	rec := call(t, e.mux, "POST", "/api/tickets/status", map[string]any{"key": "T-3", "status": "parked"})
	if got := decode[map[string]any](t, rec); rec.Code != http.StatusOK || got["ok"] != true || got["output"] != "T-3: status=parked" {
		t.Errorf("status: %d %v", rec.Code, got)
	}
	rec = call(t, e.mux, "POST", "/api/tickets/status?"+url.Values{"key": {"T-3"}, "status": {"verifying"}}.Encode(), nil)
	if rec.Code != http.StatusOK {
		t.Errorf("status from form values: %d %s", rec.Code, rec.Body)
	}
	if rec := call(t, e.mux, "POST", "/api/tickets/status", map[string]any{"key": "T-4", "status": "todo"}); rec.Code != http.StatusBadRequest ||
		!strings.Contains(rec.Body.String(), "POST /api/tickets/todo") {
		t.Errorf("status todo, which forgets the ticket's PRs, is Back to To Do's: %d %s", rec.Code, rec.Body)
	}
	rec = call(t, e.mux, "POST", "/api/tickets/archive", map[string]any{"key": "T-2"})
	if got := decode[map[string]any](t, rec); got["ok"] != true || !strings.HasPrefix(got["output"].(string), "T-2 archived to ") {
		t.Errorf("archive: %v", got)
	}
	rec = call(t, e.mux, "POST", "/api/tickets/archive", map[string]any{"key": "T-2"})
	if rec.Code != http.StatusNotFound {
		t.Errorf("archive of an archived ticket: %d %s", rec.Code, rec.Body)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"set T-3 status parked", "set T-3 status verifying", "archive T-2"}) {
		t.Errorf("ticket calls: %q", calls)
	}
	if _, tickets := ticketEnvDashboard(e, t); tickets["T-3"].Status != "verifying" || tickets["T-4"].Status != statusMerged || tickets["T-2"] != nil {
		t.Errorf("dashboard after: T-3 %s, T-4 %s, T-2 %v", tickets["T-3"].Status, tickets["T-4"].Status, tickets["T-2"])
	}
}

func TestTicketsAwaitingReview(t *testing.T) {
	e := newTicketEnv(t)
	if rec := call(t, e.mux, "POST", "/api/tickets/status", map[string]any{"key": "T-1", "status": "awaiting-review"}); rec.Code != http.StatusOK {
		t.Fatalf("status: %d %s", rec.Code, rec.Body)
	}
	if _, tickets := ticketEnvDashboard(e, t); tickets["T-1"].Status != "awaiting-review" || tickets["T-1"].Column != "awaiting-review" {
		t.Errorf("T-1 is %s in column %s", tickets["T-1"].Status, tickets["T-1"].Column)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"set T-1 status awaiting-review"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// Conversations of the submit tests: DEMO-7's older session, which claude wrote, its newer one,
// which it did not, and the one of a Claude session Workbench runs.
const (
	submitOld  = "5ab0b1d0-0000-4000-8000-000000000001"
	submitNew  = "5ab0b1d0-0000-4000-8000-000000000002"
	submitPane = "5ab0b1d0-0000-4000-8000-000000000003"
)

// submitEnv is a ticket env for submits: a private tmux server, the terminals' claude command a
// stand-in that records its arguments and its agent environment, DEMO-7 awaiting review with the
// two sessions above, and DEMO-8 with none.
type submitEnv struct {
	*ticketEnv
	tc              *tmuxCtl
	record, convDir string
}

func newSubmitEnv(t *testing.T) *submitEnv {
	t.Helper()
	e := newTicketEnv(t)
	tc := startTestTmux(t)
	e.o.term = &terminals{s: e.srv, tmux: tc, shell: testShell(t), host: "test-host"}
	e.o.enterDelay = 0
	e.srv.cfg.TicketCwd = e.root
	s := &submitEnv{ticketEnv: e, tc: tc, record: filepath.Join(e.root, "claude-args"), convDir: filepath.Join(e.root, "conv")}
	e.o.term.claude = []string{"/bin/sh", "-c", `printf '%s %s %s\n' "$DISABLE_AUTO_UPDATE" "$COLORTERM" "$CLAUDE_CODE_TMUX_TRUECOLOR" > "$0.env"; ` +
		`printf '%s\n' "$@" > "$0"; exec sleep 300`, s.record}
	if err := os.MkdirAll(s.convDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(e.tickets, "DEMO-7.json"), `{"key": "DEMO-7", "status": "awaiting-review", "sessions": {`+
		`"`+submitOld+`": {"last_active": "2026-10-14T10:00:00Z"}, "`+submitNew+`": {"last_active": "2026-10-15T10:00:00Z"}}}`)
	writeFile(t, filepath.Join(e.tickets, "DEMO-8.json"), `{"key": "DEMO-8", "status": "awaiting-review"}`)
	s.transcript(t, submitOld)
	return s
}

// profiled gives the env the example profile's settings: an approval runs /commit, then /draft-pr.
func (s *submitEnv) profiled(t *testing.T) *submitEnv {
	t.Helper()
	withExampleProfile(t, s.srv.cfg)
	return s
}

// approval is the message a submit of key has its session told, as the env's settings word it.
func (s *submitEnv) approval(t *testing.T, key string) string {
	t.Helper()
	msg, err := s.srv.cfg.submitPrompt(key)
	if err != nil {
		t.Fatal(err)
	}
	return msg
}

// transcript writes the transcript of conversation id, run in convDir, as claude would.
func (s *submitEnv) transcript(t *testing.T, id string) {
	t.Helper()
	writeFile(t, filepath.Join(s.srv.cfg.ClaudeProjectsDir, "-conv", id+".jsonl"), `{"type":"summary","summary":"x"}`+"\n"+
		`{"type":"user","cwd":"`+s.convDir+`","sessionId":"`+id+`","message":{"role":"user","content":"hi"}}`+"\n")
}

// session starts name tagged as a Claude session of the ticket on conversation conv, running argv,
// and returns its pane's process; 0 once that exited.
func (s *submitEnv) session(t *testing.T, name, ticket, conv string, argv ...string) int {
	t.Helper()
	tags := [][2]string{{"@cb_ticket", ticket}, {"@cb_kind", sessionClaude}, {"@cb_role", ticketRole}, {"@cb_claude_session", conv},
		{"@cb_workspace", filepath.Join(s.spaces, ticket)}}
	if err := s.tc.newSession(newSessionCmd{name: name, dir: s.root, cols: 80, rows: 24, argv: argv, tags: tags, keepDead: true}); err != nil {
		t.Fatal(err)
	}
	return panePID(t, s.tc, name)
}

func (s *submitEnv) pane(t *testing.T, name, format string) string {
	t.Helper()
	return mustTmux(t, s.tc, "display-message", "-p", "-t", targetPane(name), format)
}

// claudeArgs waits for the stand-in to record its arguments.
func (s *submitEnv) claudeArgs(t *testing.T) []string {
	t.Helper()
	var data []byte
	if !eventually(5*time.Second, func() bool { data, _ = os.ReadFile(s.record); return len(data) > 0 }) {
		t.Fatal("claude did not start")
	}
	return strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
}

// claudeEnv is the agent environment the stand-in ran with, recorded before its arguments:
// DISABLE_AUTO_UPDATE, COLORTERM and CLAUDE_CODE_TMUX_TRUECOLOR, as the terminals start claude.
func (s *submitEnv) claudeEnv(t *testing.T) string {
	t.Helper()
	data, err := os.ReadFile(s.record + ".env")
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSuffix(string(data), "\n")
}

func (s *submitEnv) submit(t *testing.T, body map[string]any) (int, map[string]any) {
	t.Helper()
	rec := call(t, s.mux, "POST", "/api/tickets/submit", body)
	return rec.Code, decode[map[string]any](t, rec)
}

func TestTicketsSubmitTyped(t *testing.T) {
	s := newSubmitEnv(t).profiled(t)
	typed := filepath.Join(s.root, "typed")
	pid := s.session(t, "DEMO-7-claude", "DEMO-7", submitPane, "/bin/sh", "-c", `IFS= read -r line; printf '%s\n' "$line" > "$0"; exec sleep 300`, typed)
	register := func(status, waitingFor string) {
		writeProc(t, s.srv.cfg.ClaudeSessionsDir, pid, claudeProc{PID: pid, SessionID: submitPane, ProcStart: procStartOf(t, pid),
			Kind: "interactive", Status: status, WaitingFor: waitingFor})
	}

	if code, got := s.submit(t, map[string]any{"key": "DEMO-7"}); code != http.StatusConflict || got["error"] != "busy" || got["name"] != "DEMO-7-claude" {
		t.Errorf("before claude registered: %d %v", code, got)
	}
	register(claudeBusy, "")
	if code, got := s.submit(t, map[string]any{"key": "DEMO-7"}); code != http.StatusConflict || got["error"] != "busy" || got["detail"] != "claude is busy" {
		t.Errorf("busy: %d %v", code, got)
	}
	register(claudeWaiting, "permission prompt")
	if code, got := s.submit(t, map[string]any{"key": "DEMO-7"}); code != http.StatusConflict || got["error"] != "waiting" || got["detail"] != "permission prompt" {
		t.Errorf("waiting: %d %v", code, got)
	}
	if calls := invocations(t, s.cliLog); len(calls) != 0 {
		t.Errorf("the status changed although nothing was sent: %q", joined(calls))
	}

	// A wheel scroll in the terminal left the pane in copy mode, and no client is attached.
	register(claudeIdle, "")
	mustTmux(t, s.tc, "copy-mode", "-t", targetPane("DEMO-7-claude"))
	code, got := s.submit(t, map[string]any{"key": "DEMO-7"})
	if code != http.StatusOK || !reflect.DeepEqual(got, map[string]any{"ok": true, "name": "DEMO-7-claude", "mode": submitTyped}) {
		t.Fatalf("idle: %d %v", code, got)
	}
	want := s.approval(t, "DEMO-7") + "\n"
	if !eventually(5*time.Second, func() bool { data, _ := os.ReadFile(typed); return string(data) == want }) {
		data, _ := os.ReadFile(typed)
		t.Errorf("claude got %q, want %q", data, want)
	}
	if mode := s.pane(t, "DEMO-7-claude", "#{pane_in_mode}"); mode != "0" {
		t.Errorf("the pane is still in copy mode: pane_in_mode %s", mode)
	}
	if calls := joined(invocations(t, s.cliLog)); !slices.Equal(calls, []string{"set DEMO-7 status pr-open"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// The request goes to the ticket's own session, told by its tags whatever its name, before another
// claude of the ticket.
func TestTicketsSubmitFindsTicketSession(t *testing.T) {
	s := newSubmitEnv(t).profiled(t)
	own, other := filepath.Join(s.root, "own"), filepath.Join(s.root, "other")
	reader := `IFS= read -r line; printf '%s\n' "$line" > "$0"; exec sleep 300`
	if err := s.tc.newSession(newSessionCmd{name: "DEMO-7-4", dir: s.root, cols: 80, rows: 24, argv: []string{"/bin/sh", "-c", reader, other}, keepDead: true,
		tags: sessionTags(filepath.Join(s.spaces, "DEMO-7"), "DEMO-7", sessionClaude, adhocRole, submitNew, nil)}); err != nil {
		t.Fatal(err)
	}
	pid := s.session(t, "DEMO-7-3", "DEMO-7", submitPane, "/bin/sh", "-c", reader, own)
	for name, conv := range map[string]string{"DEMO-7-3": submitPane, "DEMO-7-4": submitNew} {
		p := pid
		if name == "DEMO-7-4" {
			p = panePID(t, s.tc, name)
		}
		writeProc(t, s.srv.cfg.ClaudeSessionsDir, p, claudeProc{PID: p, SessionID: conv, ProcStart: procStartOf(t, p), Kind: "interactive", Status: claudeIdle})
	}
	code, got := s.submit(t, map[string]any{"key": "DEMO-7"})
	if code != http.StatusOK || got["name"] != "DEMO-7-3" || got["mode"] != submitTyped {
		t.Fatalf("%d %v", code, got)
	}
	if got := waitLine(t, own); got != s.approval(t, "DEMO-7")+"\n" {
		t.Errorf("the ticket session got %q", got)
	}
	if _, err := os.Stat(other); err == nil {
		t.Error("the other claude got the request too")
	}
}

func TestTicketsSubmitResumes(t *testing.T) {
	s := newSubmitEnv(t).profiled(t)
	settings := `{"teammateMode":"in-process"}`

	// A dead pane resumes its own conversation, in the directory claude ran it in, under its name.
	s.transcript(t, submitPane)
	s.session(t, "DEMO-7-claude", "DEMO-7", submitPane, "/bin/sh", "-c", "exit 0")
	if !eventually(5*time.Second, func() bool { return s.pane(t, "DEMO-7-claude", "#{pane_dead}") == "1" }) {
		t.Fatal("the pane did not die")
	}
	code, got := s.submit(t, map[string]any{"key": "DEMO-7"})
	if code != http.StatusOK || got["mode"] != submitResumed || got["name"] != "DEMO-7-claude" || got["ok"] != true {
		t.Fatalf("dead pane: %d %v", code, got)
	}
	if args := s.claudeArgs(t); !slices.Equal(args, []string{"--resume", submitPane, "-n", "DEMO-7-claude", "--settings", settings, s.approval(t, "DEMO-7")}) {
		t.Errorf("claude ran with %q", args)
	}
	if env := s.claudeEnv(t); env != "true truecolor 1" {
		t.Errorf("the respawned claude's environment: %q", env)
	}
	if !eventually(5*time.Second, func() bool {
		return s.pane(t, "DEMO-7-claude", "#{pane_dead} #{pane_current_path} #{@cb_claude_session}") == "0 "+s.convDir+" "+submitPane
	}) {
		t.Errorf("the pane: %s", s.pane(t, "DEMO-7-claude", "#{pane_dead} #{pane_current_path} #{@cb_claude_session}"))
	}

	// Without a Workbench session, the ledger's latest conversation that claude wrote resumes in a
	// new ticket session, the ticket's first.
	mustTmux(t, s.tc, "kill-session", "-t", targetSession("DEMO-7-claude"))
	_ = os.Remove(s.record)
	_ = os.Remove(s.record + ".env")
	code, got = s.submit(t, map[string]any{"key": "DEMO-7", "cols": 100, "rows": 30})
	if code != http.StatusOK || got["mode"] != submitResumed || got["name"] != "DEMO-7-1" {
		t.Fatalf("no session: %d %v", code, got)
	}
	if args := s.claudeArgs(t); !slices.Equal(args, []string{"--resume", submitOld, "-n", "DEMO-7-1", "--settings", settings, s.approval(t, "DEMO-7")}) {
		t.Errorf("claude ran with %q", args)
	}
	if env := s.claudeEnv(t); env != "true truecolor 1" {
		t.Errorf("the new session's claude environment: %q", env)
	}
	wantPane := strings.Join([]string{"DEMO-7", "claude", "ticket", submitOld, filepath.Join(s.spaces, "DEMO-7"), s.convDir, "100x30", "on"}, " ")
	if got := s.pane(t, "DEMO-7-1", "#{@cb_ticket} #{@cb_kind} #{@cb_role} #{@cb_claude_session} #{@cb_workspace} #{pane_current_path} #{window_width}x#{window_height} #{remain-on-exit}"); got != wantPane {
		t.Errorf("the new session: %q\nwant %q", got, wantPane)
	}
	if calls := joined(invocations(t, s.cliLog)); !slices.Equal(calls, []string{"set DEMO-7 status pr-open", "set DEMO-7 status pr-open"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

func TestTicketsSubmitConflicts(t *testing.T) {
	s := newSubmitEnv(t).profiled(t)

	// DEMO-7's conversation is open in a claude that no pane of the terminals runs.
	pid, start := startSleeper(t)
	writeProc(t, s.srv.cfg.ClaudeSessionsDir, pid, claudeProc{PID: pid, SessionID: submitNew, ProcStart: start, Kind: "interactive",
		Status: claudeIdle, CWD: "/elsewhere"})
	if code, got := s.submit(t, map[string]any{"key": "DEMO-7"}); code != http.StatusConflict || got["error"] != "external" ||
		!strings.Contains(fmt.Sprint(got["detail"]), fmt.Sprintf("pid %d", pid)) {
		t.Errorf("external: %d %v", code, got)
	}

	if code, got := s.submit(t, map[string]any{"key": "DEMO-8"}); code != http.StatusConflict || got["error"] != "no-session" {
		t.Errorf("nothing to resume: %d %v", code, got)
	}
	s.o.claimSubmit("DEMO-8", "a submit of DEMO-8 is running")
	if code, got := s.submit(t, map[string]any{"key": "DEMO-8", "fresh": true}); code != http.StatusConflict || got["error"] != "submitting" ||
		got["detail"] != "a submit of DEMO-8 is running" {
		t.Errorf("a second submit: %d %v", code, got)
	}
	s.o.releaseSubmit("DEMO-8")
	if calls := invocations(t, s.cliLog); len(calls) != 0 {
		t.Errorf("the status changed although nothing was sent: %q", joined(calls))
	}
	if list, err := s.o.term.sessions(); err != nil || len(list) != 0 {
		t.Errorf("sessions were started: %+v, %v", list, err)
	}

	for _, tc := range []struct {
		body map[string]any
		code int
	}{
		{map[string]any{"key": "DEMO-9"}, http.StatusNotFound},
		{map[string]any{"key": "../DEMO-7"}, http.StatusBadRequest},
		{map[string]any{"key": "DEMO-8", "fresh": "maybe"}, http.StatusBadRequest},
	} {
		if rec := call(t, s.mux, "POST", "/api/tickets/submit", tc.body); rec.Code != tc.code {
			t.Errorf("%v: %d %s, want %d", tc.body, rec.Code, rec.Body, tc.code)
		}
	}
}

func TestTicketsSubmitFresh(t *testing.T) {
	s := newSubmitEnv(t).profiled(t)
	code, got := s.submit(t, map[string]any{"key": "DEMO-8", "fresh": true})
	if code != http.StatusOK || got["mode"] != submitStarted || got["name"] != "DEMO-8-1" || got["ok"] != true {
		t.Fatalf("fresh: %d %v", code, got)
	}
	args := s.claudeArgs(t)
	if len(args) != 7 || args[0] != "--session-id" || !uuidRe.MatchString(args[1]) ||
		!slices.Equal(args[2:], []string{"-n", "DEMO-8-1", "--settings", `{"teammateMode":"in-process"}`, s.approval(t, "DEMO-8")}) {
		t.Fatalf("claude ran with %q", args)
	}
	if got := s.pane(t, "DEMO-8-1", "#{@cb_claude_session} #{pane_current_path}"); got != args[1]+" "+s.root {
		t.Errorf("the session: %q", got)
	}

	// With a ticket_command, the stand-in runs instead of claude, and a resume can rerun it. The
	// session killed keeps its name to itself: the next is DEMO-8-2.
	cmd, record := fakeClaude(t, "")
	s.srv.cfg.TicketCommand = cmd
	mustTmux(t, s.tc, "kill-session", "-t", targetSession("DEMO-8-1"))
	if code, got := s.submit(t, map[string]any{"key": "DEMO-8", "fresh": true}); code != http.StatusOK || got["mode"] != submitStarted || got["name"] != "DEMO-8-2" {
		t.Fatalf("fresh with a ticket_command: %d %v", code, got)
	}
	sid := s.pane(t, "DEMO-8-2", "#{@cb_claude_session}")
	want := "DEMO-8\n" + sid + "\n" + s.approval(t, "DEMO-8") + "\n----\n"
	if !eventually(5*time.Second, func() bool { data, _ := os.ReadFile(record); return string(data) == want }) {
		data, _ := os.ReadFile(record)
		t.Errorf("the stand-in got %q, want %q", data, want)
	}
	if launch := s.pane(t, "DEMO-8-2", "#{@cb_launch}"); !strings.HasPrefix(launch, `["/bin/sh","-c",`) || !strings.Contains(launch, sid) {
		t.Errorf("@cb_launch = %s", launch)
	}

	// The prompt went out, so a failing status change is reported, not undone.
	writeScript(t, s.srv.cfg.TicketCLI, "#!/bin/sh\necho 'ticket: the ledger is locked' >&2\nexit 1\n")
	mustTmux(t, s.tc, "kill-session", "-t", targetSession("DEMO-8-2"))
	code, got = s.submit(t, map[string]any{"key": "DEMO-8", "fresh": true})
	if code != http.StatusOK || got["ok"] != false || got["mode"] != submitStarted || got["name"] != "DEMO-8-3" || got["output"] != "ticket: the ledger is locked" {
		t.Errorf("failing status change: %d %v", code, got)
	}
}

func TestTicketsValidation(t *testing.T) {
	e := newTicketEnv(t)
	writeFile(t, filepath.Join(e.tickets, "CASE-1.json"), `{"key": "CASE-1", "status": "merged"}`)
	for _, tc := range []struct {
		target string
		body   any
		code   int
	}{
		{"/api/tickets/status", map[string]any{"key": "", "status": "done"}, http.StatusBadRequest},
		{"/api/tickets/status", map[string]any{"key": "-x", "status": "done"}, http.StatusBadRequest},
		{"/api/tickets/status", map[string]any{"key": "a b", "status": "done"}, http.StatusBadRequest},
		{"/api/tickets/status", map[string]any{"key": "../T-1", "status": "done"}, http.StatusBadRequest},
		{"/api/tickets/status", map[string]any{"key": "T-1;", "status": "done"}, http.StatusBadRequest},
		{"/api/tickets/status", map[string]any{"key": strings.Repeat("x", 65), "status": "done"}, http.StatusBadRequest},
		{"/api/tickets/status", map[string]any{"key": "T-9", "status": "done"}, http.StatusNotFound},
		{"/api/tickets/status", map[string]any{"key": "case-1", "status": "done"}, http.StatusNotFound},
		{"/api/tickets/status", map[string]any{"key": "T-1", "status": "shipped"}, http.StatusBadRequest},
		{"/api/tickets/status", map[string]any{"key": "T-1"}, http.StatusBadRequest},
		{"/api/tickets/clean", map[string]any{"key": "T-1", "dryRun": "maybe"}, http.StatusBadRequest},
		{"/api/tickets/clean", map[string]any{"key": "nope"}, http.StatusNotFound},
		{"/api/tickets/clean", map[string]any{"key": "dev"}, http.StatusNotFound},
		{"/api/tickets/archive", map[string]any{"key": "T-9"}, http.StatusNotFound},
		{"/api/tickets/todo", map[string]any{"key": "T-9"}, http.StatusNotFound},
		{"/api/tickets/todo", map[string]any{"key": "case-1"}, http.StatusNotFound},
		{"/api/tickets/todo", map[string]any{"key": "T-1", "dryRun": "maybe"}, http.StatusBadRequest},
		{"/api/tickets/todo", map[string]any{"key": "T-1"}, http.StatusBadRequest}, // neither a Jira key nor an nt- key
		{"/api/tickets/todo", map[string]any{"key": "CASE-1"}, http.StatusConflict},
	} {
		if rec := call(t, e.mux, "POST", tc.target, tc.body); rec.Code != tc.code {
			t.Errorf("%s %v: %d %s, want %d", tc.target, tc.body, rec.Code, rec.Body, tc.code)
		}
	}
	bad := httptest.NewRequest("POST", "/api/tickets/clean", strings.NewReader("{"))
	bad.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, bad)
	if rec.Code != http.StatusBadRequest {
		t.Errorf("bad JSON: %d", rec.Code)
	}
	for _, target := range []string{"/api/tickets/status?key=T-1&status=done", "/api/tickets/clean?key=T-4", "/api/tickets/archive?key=T-2", "/api/tickets/todo?key=T-1",
		"/api/dashboard/refresh"} {
		if rec := call(t, e.mux, "GET", target, nil); rec.Code != http.StatusNotFound { // the static files' GET /
			t.Errorf("GET %s: %d", target, rec.Code)
		}
	}
	cross := httptest.NewRequest("POST", "/api/tickets/archive?key=T-2", nil)
	cross.Header.Set("Sec-Fetch-Site", "cross-site")
	rec = httptest.NewRecorder()
	e.mux.ServeHTTP(rec, cross)
	if rec.Code != http.StatusForbidden {
		t.Errorf("cross-site archive: %d", rec.Code)
	}
	if calls := invocations(t, e.cliLog); len(calls) != 0 {
		t.Errorf("the CLI ran: %q", joined(calls))
	}
}

func TestTicketsLocal(t *testing.T) {
	e := newTicketEnv(t)
	clock := time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)
	e.o.now = func() time.Time { return clock }
	local := func() map[string]*ticketLocal {
		_, tickets := ticketEnvDashboard(e, t)
		out := map[string]*ticketLocal{}
		for key, tk := range tickets {
			out[key] = tk.Local
		}
		return out
	}
	none := []string{}
	want := map[string]*ticketLocal{
		"T-1": {Space: true, Worktrees: []string{filepath.Join(e.spaces, "T-1", "web")}, Branches: []string{"web:me/T-1"}},
		"T-2": {Worktrees: none, Branches: none},
		"T-3": {Worktrees: none, Branches: none},
		"T-4": {Worktrees: none, Branches: []string{"web:me/T-4"}}, // a main checkout is no worktree to remove
		"T-5": {Worktrees: none, Branches: none},
	}
	if got := local(); !reflect.DeepEqual(got, want) {
		t.Fatalf("local = %s, want %s", localString(got), localString(want))
	}

	web := filepath.Join(e.src, "web")
	git(t, web, "branch", "-q", "-D", "me/T-4") // as `ticket clean` run elsewhere would
	if got := local()["T-4"].Branches; !slices.Equal(got, []string{"web:me/T-4"}) {
		t.Errorf("the branches found are kept for a while, got %v", got)
	}
	clock = clock.Add(localRecheck)
	if got := local()["T-4"].Branches; !slices.Equal(got, none) {
		t.Errorf("after %s the branches are looked up again, got %v", localRecheck, got)
	}

	git(t, web, "branch", "me/T-4")
	if rec := call(t, e.mux, "POST", "/api/tickets/status", map[string]any{"key": "T-3", "status": "parked"}); rec.Code != http.StatusOK {
		t.Fatalf("status: %d %s", rec.Code, rec.Body)
	}
	if got := local()["T-4"].Branches; !slices.Equal(got, []string{"web:me/T-4"}) {
		t.Errorf("a CLI command makes the branches be looked up again, got %v", got)
	}
}

func localString(m map[string]*ticketLocal) string {
	var parts []string
	for _, key := range slices.Sorted(maps.Keys(m)) {
		parts = append(parts, fmt.Sprintf("%s=%+v", key, m[key]))
	}
	return strings.Join(parts, "; ")
}

func TestTicketRoutesNeedTerminals(t *testing.T) {
	for _, tc := range []struct {
		listen string
		remote bool
		want   bool
	}{
		{"127.0.0.1:7878", false, true},
		{"0.0.0.0:7878", false, false},
		{"0.0.0.0:7878", true, true},
	} {
		s := serverWith(&config{Listen: tc.listen, AllowRemoteTerminals: tc.remote, TmuxSocket: "cbt-names-" + randomHex(6), TicketsDir: t.TempDir(),
			TicketCLI: filepath.Join(t.TempDir(), "tix")})
		mux := http.NewServeMux()
		s.routes(mux, http.NotFoundHandler())
		rec := call(t, mux, "POST", "/api/tickets/status", map[string]any{"key": "NOPE-1", "status": "done"})
		registered := rec.Code == http.StatusNotFound
		if got := ticketExtrasOf(s) != nil; got != tc.want || registered != tc.want {
			t.Errorf("listen %s, remote %v: extras %v, POST %d, want registered %v", tc.listen, tc.remote, got, rec.Code, tc.want)
		}
	}
}

// The dashboard points a Claude pane's tag at the conversation its claude is on now, which /clear
// and an in-app /resume change, so Resume continues that one and not the conversation it started.
func TestDashboardRetagsClaudePanes(t *testing.T) {
	const cleared = "c1eaed00-0000-4000-8000-000000000000"
	tc := startTestTmux(t)
	mustTmux(t, tc, "new-session", "-d", "-s", "T-9-claude", "-x", "80", "-y", "24", "--", "/bin/sh", "-c", "exec sleep 300")
	for _, tag := range [][2]string{{"@cb_kind", "claude"}, {"@cb_role", "ticket"}, {"@cb_ticket", "T-9"}, {"@cb_claude_session", testSessionID}} {
		mustTmux(t, tc, "set-option", "-t", targetPane("T-9-claude"), tag[0], tag[1])
	}
	pid, err := strconv.Atoi(mustTmux(t, tc, "list-panes", "-t", targetPane("T-9-claude"), "-F", "#{pane_pid}"))
	if err != nil {
		t.Fatal(err)
	}
	root := realTempDir(t)
	sessions := filepath.Join(root, "claude", "sessions")
	writeProc(t, sessions, pid, claudeProc{PID: pid, SessionID: cleared, Kind: "interactive", Status: claudeIdle})
	s := serverWith(&config{Listen: "127.0.0.1:7878", TmuxSocket: tc.socket, ClaudeSessionsDir: sessions,
		ClaudeProjectsDir: filepath.Join(root, "claude", "projects"), TicketsDir: filepath.Join(root, "tickets"), SpacesDir: filepath.Join(root, "ws")})
	mux := http.NewServeMux()
	s.routes(mux, http.NotFoundHandler())

	rec := call(t, mux, "GET", "/api/dashboard", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("dashboard: %d %s", rec.Code, rec.Body)
	}
	body := decode[struct {
		Sessions []*dashSession `json:"sessions"`
	}](t, rec)
	if len(body.Sessions) != 1 || body.Sessions[0].ID != cleared || body.Sessions[0].Tmux == nil || body.Sessions[0].Tmux.ClaudeSession != cleared {
		t.Errorf("sessions = %s", rec.Body)
	}
	if got := mustTmux(t, tc, "show-options", "-v", "-t", targetPane("T-9-claude"), "@cb_claude_session"); got != cleared {
		t.Errorf("@cb_claude_session = %q, want %q", got, cleared)
	}
}

func TestPRCandidates(t *testing.T) {
	var l ledger
	got := prCandidates(l.read(copyTicketFixtures(t, t.TempDir(), "/src", "/ws")))
	want := []prCandidate{
		{key: "T-1", repo: "api", branch: "me/T-1", started: "2026-10-10"},
		{key: "T-1", repo: "web", branch: "me/T-1", worktree: "/ws/T-1/web", started: "2026-10-10"},
		{key: "T-3", repo: "app", branch: "me/T-3", started: "2026-10-05"},
		{key: "T-3", repo: "docs", branch: "me/T-3", started: "2026-10-05"},
		{key: "T-4", repo: "web", branch: "me/T-4", worktree: "/src/web", started: "2026-10-02"},
		{key: "T-5", repo: "api", branch: "me/T-5", worktree: "/src/api/.claude/worktrees/T-5", started: "2026-09-20"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("candidates = %+v", got)
	}
}

func TestChoosePR(t *testing.T) {
	pr := func(n int, state, mergedAt, updatedAt string) ghPR {
		return ghPR{Number: n, URL: "https://github.com/o/r/pull/" + strings.Repeat("1", n), State: state, MergedAt: mergedAt, UpdatedAt: updatedAt}
	}
	closedOld := pr(1, "CLOSED", "", "2026-10-01T00:00:00Z")
	closedNew := pr(2, "CLOSED", "", "2026-10-05T00:00:00Z")
	mergedOld := pr(3, "MERGED", "2026-10-09T12:00:00Z", "2026-10-16T00:00:00Z")
	mergedNew := pr(4, "MERGED", "2026-10-14T12:00:00Z", "2026-10-14T12:00:00Z")
	openOld := pr(5, "OPEN", "", "2026-10-02T00:00:00Z")
	openNew := pr(6, "OPEN", "", "2026-10-03T00:00:00Z")
	badURL := ghPR{Number: 7, URL: "http://github.com/o/r/pull/7", State: "OPEN", UpdatedAt: "2026-10-20T00:00:00Z"}
	for _, tc := range []struct {
		name    string
		prs     []ghPR
		started string // the ticket's start
		want    int    // the chosen PR's number, 0 for none
	}{
		{"none", nil, "", 0},
		{"merged beats closed", []ghPR{closedNew, mergedOld}, "", 3},
		{"open beats merged", []ghPR{mergedNew, openOld}, "", 5},
		{"the open one updated last", []ghPR{openOld, openNew, mergedNew}, "", 6},
		{"the one merged last, not updated last", []ghPR{mergedOld, mergedNew}, "", 4},
		{"never a closed one: an earlier attempt's, which would stand for the next PR", []ghPR{closedOld, closedNew}, "", 0},
		{"not a pull request link", []ghPR{badURL, mergedOld}, "", 3},
		{"only bad links", []ghPR{badURL}, "", 0},
		{"merged on the day it started counts", []ghPR{mergedOld}, "2026-10-09", 3},
		{"merged before it started, an earlier attempt's, does not", []ghPR{mergedOld, mergedNew}, "2026-10-10", 4},
		{"nor any merged before", []ghPR{mergedOld, mergedNew}, "2026-10-15", 0},
		{"an open one, whenever it was updated", []ghPR{openOld}, "2026-10-15", 5},
	} {
		got, ok := choosePR(tc.prs, tc.started)
		if ok != (tc.want != 0) || ok && got.Number != tc.want {
			t.Errorf("%s: %+v %v, want #%d", tc.name, got, ok, tc.want)
		}
	}
}

func TestRepoSlug(t *testing.T) {
	for remote, want := range map[string]string{
		"git@github.com:acme/web.git":                   "acme/web",
		"git@github.com:acme/jobs":                      "acme/jobs",
		"github.com:o/r":                                "o/r",
		"https://github.com/o/r.git":                    "o/r",
		"https://github.com/o/r/":                       "o/r",
		"https://user:secret@github.com/o/r.git":        "o/r",
		"ssh://git@github.com/o/r.git":                  "o/r",
		"ssh://git@ssh.github.com:443/o/r.git":          "o/r",
		"git://github.com/o/my.repo.git":                "o/my.repo",
		"https://GitHub.com/O/R\n":                      "O/R",
		"git@ghe.example.com:team/app.git":              "ghe.example.com/team/app",
		"https://ghe.example.com:8443/team/app":         "ghe.example.com/team/app",
		"ssh://git@ghe.example.com:2222/team/app.git":   "ghe.example.com/team/app",
		"https://token:x-oauth@ghe.example.com/team/ap": "ghe.example.com/team/ap",
	} {
		if got, err := repoSlug(remote); got != want || err != nil {
			t.Errorf("repoSlug(%q) = %q, %v, want %q", remote, got, err, want)
		}
	}
	for _, remote := range []string{"", "/srv/git/docs.git", "../docs", "file:///srv/git/docs.git", "https://github.com/o",
		"https://github.com/o/r/x", "ftp://github.com/o/r", "git@github.com:", "git@github.com:o/r;id", "https://github.com/../r",
		"https://user:secret@github.com/o"} {
		got, err := repoSlug(remote)
		if err == nil || got != "" || strings.Contains(err.Error(), "secret") {
			t.Errorf("repoSlug(%q) = %q, %v, want an error naming no credentials", remote, got, err)
		}
	}
}

// The ticket routes run programs through the login shell, login_shell, from the home directory, and
// the main clones are clones_dir's.
func TestTicketCommandArgv(t *testing.T) {
	cfg := &config{TicketCLI: "/opt/t/tix", LoginShell: "/bin/sh", ClonesDir: "/c"}
	if o := newTicketOps(serverWith(cfg)); !slices.Equal(o.login, cfg.loginExec()) || o.srcDir != "/c" || envValue(o.env, "SHELL") == "" {
		t.Errorf("the ticket routes run through %q, the clones %q, SHELL %q", o.login, o.srcDir, envValue(o.env, "SHELL"))
	}
	o := &ticketOps{ticketTool: &ticketTool{s: serverWith(cfg), login: cfg.loginExec(), env: []string{"HOME=/h", "PATH=/bin"}}}
	cmd := o.command(context.Background(), o.s.cfg.ticketCLI(), "repo", "K-1", "web", "--pr", "https://github.com/o/r/pull/1")
	want := []string{"/bin/sh", "-lc", `exec "$@"`, "sh", "/opt/t/tix", "repo", "K-1", "web", "--pr", "https://github.com/o/r/pull/1"}
	if !slices.Equal(cmd.Args, want) || cmd.Dir != "/h" || !slices.Equal(cmd.Env, o.env) || !cmd.SysProcAttr.Setpgid {
		t.Errorf("args %q, dir %q, env %q", cmd.Args, cmd.Dir, cmd.Env)
	}
	wantGH := []string{"gh", "pr", "list", "--repo", "o/r", "--head", "me/K-1", "--state", "all", "--json", "number,url,state,mergedAt,updatedAt", "--limit", "20"}
	if got := ghListArgs("o/r", "me/K-1"); !slices.Equal(got, wantGH) {
		t.Errorf("gh args %q", got)
	}
	for args, want := range map[string]string{
		"clean K-1 --dry-run":   "tix clean K-1 --dry-run",
		"set K-1 notes it's ok": `tix set K-1 notes 'it'\''s' ok`,
	} {
		if got := o.display(strings.Split(args, " ")); got != want {
			t.Errorf("display(%s) = %s, want %s", args, got, want)
		}
	}
}

// The login shell receives the values as arguments, never as script text.
func TestLoginExecPassesArgumentsVerbatim(t *testing.T) {
	args := []string{"$(id)", "`id`", "a b", `"q"`, "x;y", "*", "'s'", "$HOME"}
	// -c without -l, which would read the user's shell files.
	login := (&config{LoginShell: "/bin/sh"}).loginExec()
	o := &ticketOps{ticketTool: &ticketTool{login: []string{login[0], "-c", login[2], login[3]}, env: []string{"PATH=/usr/bin:/bin"}}}
	cmd := o.command(context.Background(), append([]string{"/usr/bin/printf", `%s\n`}, args...)...)
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Split(strings.TrimSuffix(string(out), "\n"), "\n"); !slices.Equal(got, args) {
		t.Errorf("got %q, want %q", got, args)
	}
}

func TestCLIEnvironment(t *testing.T) {
	getenv := func(env map[string]string) func(string) string { return func(k string) string { return env[k] } }
	base := map[string]string{"HOME": "/h", "USER": "u", "CLAUDECODE": "1", "GIT_OPTIONAL_LOCKS": "0"}
	cfg := &config{LoginShell: "/bin/sh"}
	for path, want := range map[string]string{
		"/usr/bin:/bin":                   "/h/.local/bin:/usr/bin:/bin:/h/go/bin",
		"/h/go/bin:/opt/homebrew/bin":     "/h/.local/bin:/h/go/bin:/opt/homebrew/bin",
		"/opt/homebrew/bin:/h/.local/bin": "/h/.local/bin:/opt/homebrew/bin:/h/go/bin",
	} {
		base["PATH"] = path
		env := cfg.cliEnvironment(getenv(base))
		if got := envValue(env, "PATH"); got != want {
			t.Errorf("PATH %s became %s, want %s", path, got, want)
		}
		if envValue(env, "CLAUDECODE") != "" || envValue(env, "GIT_OPTIONAL_LOCKS") != "" || envValue(env, "HOME") != "/h" {
			t.Errorf("env %q", env)
		}
	}
	// the login shell stands in for a SHELL the environment does not name
	if got := envValue(cfg.cliEnvironment(getenv(base)), "SHELL"); got != "/bin/sh" {
		t.Errorf("SHELL %q, want the login shell", got)
	}
	base["SHELL"], base["PATH"] = "/usr/local/bin/fish", "/usr/bin:/bin"
	if env := cfg.cliEnvironment(getenv(base)); envValue(env, "SHELL") != "/usr/local/bin/fish" || envValue(env, "PATH") != "/h/.local/bin:/usr/bin:/bin:/h/go/bin" {
		t.Errorf("env %q", env)
	}
}

func TestStatusChanges(t *testing.T) {
	before := map[string]string{"A-1": "research", "B-1": "in-review", "C-1": "merged"}
	after := map[string]string{"A-1": "research", "B-1": "merged", "D-1": "done"}
	if got := statusChanges(before, after); !reflect.DeepEqual(got, []statusChange{{Key: "B-1", From: "in-review", To: "merged"}}) {
		t.Errorf("changes = %+v", got)
	}
	if got := statusChanges(nil, nil); got == nil {
		t.Error("no changes should be an empty list, not null")
	}
}

func TestConfigTicketCLI(t *testing.T) {
	home := os.Getenv("HOME")
	if got := (&config{builtin: &settingDefaults{}}).ticketCLI(); got != "" {
		t.Errorf("default %s, want none", got)
	}
	if got := (&config{TicketCLI: "~/bin/t"}).ticketCLI(); got != filepath.Join(home, "bin", "t") {
		t.Errorf("with ~: %s", got)
	}
	c, err := loadConfig(writeConfigFile(t, `{"password":"pw","secret":"s","ticket_cli":"/x/tix"}`))
	if err != nil || c.ticketCLI() != "/x/tix" || c.toolName() != "tix" {
		t.Errorf("loaded %v, %v", c, err)
	}
}

// A no-ticket item's docs hold its brief apart from its plans, and leave out the files of the longer
// keys that start with its own: nt-fix-login's brief and plans are not nt-fix's.
func TestTicketDocsBrief(t *testing.T) {
	e := newTicketEnv(t)
	dir := filepath.Join(e.root, "docs")
	e.srv.cfg.DocsDir = dir
	for name, content := range map[string]string{
		"nt-fix-brief.md": "# Fix\n", "nt-fix-review.md": "# Review\n", "nt-fix-plan.md": "# Plan\n",
		"nt-fix-login-brief.md": "# Fix login\n", "nt-fix-login-plan.md": "# Login plan\n", "nt-fix-login-review.md": "# Login review\n",
		"nt-fix-2-brief.md": "# Fix again\n", "nt-fix-ui-plan.md": "# UI plan\n", "nt-fix-api-notes.md": "# API notes\n",
		"DEMO-11-brief.md": "# A plan named brief\n",
	} {
		writeFile(t, filepath.Join(dir, name), content)
	}
	writeFile(t, filepath.Join(e.tickets, "nt-fix-ui.json"), `{"key": "nt-fix-ui"}`)
	if err := os.MkdirAll(filepath.Join(e.spaces, "nt-fix-api"), 0o755); err != nil {
		t.Fatal(err)
	}
	names := func(docs []ticketDoc) []string {
		out := []string{}
		for _, d := range docs {
			out = append(out, d.Name)
		}
		slices.Sort(out)
		return out
	}
	for _, tc := range []struct {
		key, brief, handoff string
		plans               []string
	}{
		{"nt-fix", "# Fix\n", "nt-fix-review.md", []string{"nt-fix-plan.md"}},
		{"nt-fix-login", "# Fix login\n", "nt-fix-login-review.md", []string{"nt-fix-login-plan.md"}},
		{"nt-fix-ui", "", "", []string{"nt-fix-ui-plan.md"}},
		{"DEMO-11", "", "", []string{"DEMO-11-brief.md"}},
	} {
		got := decode[ticketDocs](t, call(t, e.mux, "GET", "/api/tickets/docs?key="+tc.key, nil))
		switch {
		case tc.brief == "" && got.Brief != nil, tc.brief != "" && (got.Brief == nil || got.Brief.Name != tc.key+"-brief.md" || got.Brief.Markdown != tc.brief):
			t.Errorf("%s: brief %+v", tc.key, got.Brief)
		case tc.handoff == "" && got.Handoff != nil, tc.handoff != "" && (got.Handoff == nil || got.Handoff.Name != tc.handoff):
			t.Errorf("%s: handoff %+v", tc.key, got.Handoff)
		case !slices.Equal(names(got.Plans), tc.plans):
			t.Errorf("%s: plans %v, want %v", tc.key, names(got.Plans), tc.plans)
		}
	}
	rec := call(t, e.mux, "GET", "/api/tickets/docs?key=DEMO-11", nil)
	if !strings.Contains(rec.Body.String(), `"brief":null`) {
		t.Errorf("a Jira ticket's docs: %s", rec.Body)
	}
}

// The ticket routes take nt- keys as the ledger has them, in lower case only.
func TestTicketRoutesTakeNoTicketKeys(t *testing.T) {
	s := newSubmitEnv(t).profiled(t)
	writeFile(t, filepath.Join(s.tickets, "nt-fix-login.json"), `{"key": "nt-fix-login", "status": "awaiting-review"}`)
	writeFile(t, filepath.Join(s.tickets, "nt-old-work.json"), `{"key": "nt-old-work", "status": "merged"}`)
	for _, key := range []string{"NT-FIX-LOGIN", "Nt-fix-login"} {
		if rec := call(t, s.mux, "POST", "/api/tickets/status", map[string]any{"key": key, "status": "parked"}); rec.Code != http.StatusNotFound {
			t.Errorf("%s: %d %s", key, rec.Code, rec.Body)
		}
	}
	if rec := call(t, s.mux, "POST", "/api/tickets/status", map[string]any{"key": "nt-fix-login", "status": "parked"}); rec.Code != http.StatusOK {
		t.Errorf("status: %d %s", rec.Code, rec.Body)
	}
	if code, got := s.submit(t, map[string]any{"key": "nt-fix-login", "fresh": true}); code != http.StatusOK || got["name"] != "nt-fix-login-1" || got["ok"] != true {
		t.Errorf("submit: %d %v", code, got)
	}
	if args := s.claudeArgs(t); !slices.Contains(args, s.approval(t, "nt-fix-login")) || !slices.Contains(args, "nt-fix-login-1") {
		t.Errorf("claude ran with %q", args)
	}
	if got := s.pane(t, "nt-fix-login-1", "#{@cb_ticket} #{@cb_workspace}"); got != "nt-fix-login "+filepath.Join(s.spaces, "nt-fix-login") {
		t.Errorf("tags %q", got)
	}
	rec := call(t, s.mux, "POST", "/api/tickets/clean", map[string]any{"key": "nt-old-work", "killSessions": true})
	if got := decode[cleanResult](t, rec); !got.OK {
		t.Errorf("clean: %+v", got)
	}
	if rec := call(t, s.mux, "POST", "/api/tickets/archive", map[string]any{"key": "nt-old-work"}); rec.Code != http.StatusOK {
		t.Errorf("archive: %d %s", rec.Code, rec.Body)
	}
	want := []string{"set nt-fix-login status parked", "set nt-fix-login status pr-open", "clean nt-old-work", "archive nt-old-work"}
	if calls := joined(invocations(t, s.cliLog)); !slices.Equal(calls, want) {
		t.Errorf("ticket calls %q", calls)
	}
}

// The approval a submit types, as the example profile words it and as the built-in does with no
// settings at all.
func TestSubmitPromptGoldens(t *testing.T) {
	for form, cfg := range map[string]func(*testing.T) *config{"configured": exampleConfig, "default": bareConfig} {
		got, err := cfg(t).submitPrompt("PROJ-1031")
		if err != nil {
			t.Fatal(err)
		}
		checkGolden(t, "prompts/submit."+form+".golden", got+"\n")
	}
}

// dumperSession starts the paste dumper (startDumper) in mode as DEMO-7's Claude session, its claude
// idle in the registry, and answers the dumper's log.
func (s *submitEnv) dumperSession(t *testing.T, mode string) string {
	t.Helper()
	log := startDumper(t, s.o.term, "DEMO-7-claude", mode)
	for _, tag := range [][2]string{{"@cb_ticket", "DEMO-7"}, {"@cb_role", ticketRole}, {"@cb_claude_session", submitPane},
		{"@cb_workspace", filepath.Join(s.spaces, "DEMO-7")}} {
		mustTmux(t, s.tc, "set-option", "-t", targetPane("DEMO-7-claude"), tag[0], tag[1])
	}
	pid := panePID(t, s.tc, "DEMO-7-claude")
	writeProc(t, s.srv.cfg.ClaudeSessionsDir, pid, claudeProc{PID: pid, SessionID: submitPane, ProcStart: procStartOf(t, pid), Kind: "interactive", Status: claudeIdle})
	return log
}

// A prompt of one line reaches claude as typed keys, one of more lines as one bracketed paste, each
// followed by Enter; a pane whose program takes no bracketed paste now gets nothing of it.
func TestTypePromptPastesMoreThanALine(t *testing.T) {
	s := newSubmitEnv(t)
	log := s.dumperSession(t, "bp")
	if err := s.o.typePrompt("DEMO-7-claude", "DEMO-7 has been reviewed and approved."); err != nil {
		t.Fatal(err)
	}
	msg := "DEMO-7 has been reviewed and approved.\n\nCommit the work:\n1. In each worktree,\tcommit."
	if err := s.o.typePrompt("DEMO-7-claude", msg); err != nil {
		t.Fatal(err)
	}
	want := "DEMO-7 has been reviewed and approved.\r\x1b[200~" + msg + "\x1b[201~\rEND"
	if got := typedThen(t, s.o.term, "DEMO-7-claude", log, "END"); got != want {
		t.Errorf("claude read %q, want %q", got, want)
	}
	if left := pasteBuffersLeft(t, s.o.term); left != "" {
		t.Errorf("buffers left behind: %q", left)
	}
	mustTmux(t, s.tc, "kill-session", "-t", targetSession("DEMO-7-claude"))
	plain := s.dumperSession(t, "nobp")
	if err := s.o.typePrompt("DEMO-7-claude", msg); !errors.Is(err, errNoPaste) {
		t.Errorf("a pane without bracketed paste: %v", err)
	}
	if got := typedThen(t, s.o.term, "DEMO-7-claude", plain, "END"); got != "END" {
		t.Errorf("claude read %q, want only the sentinel", got)
	}
}

// A prompt is cleaned as a paste is before it goes: no character of it acts as a key, a carriage
// return pressing Enter mid-message or an escape or ^C reaching claude; one that starts with a dash is
// typed as text, never read as send-keys' flags; one with a tab goes as a paste.
func TestTypePromptTypesOnlyText(t *testing.T) {
	s := newSubmitEnv(t)
	log := s.dumperSession(t, "bp")
	for _, msg := range []string{"Pull origin/main into DEMO-7: api=rebase\rThen report.\x1b[201~ \x03", "- Pull DEMO-7", "-N 3 x"} {
		if err := s.o.typePrompt("DEMO-7-claude", msg); err != nil {
			t.Fatalf("%q: %v", msg, err)
		}
	}
	if err := s.o.typePrompt("DEMO-7-claude", "Pull DEMO-7:\tapi=rebase"); err != nil {
		t.Fatal(err)
	}
	want := "\x1b[200~Pull origin/main into DEMO-7: api=rebase\nThen report.[201~ \x1b[201~\r- Pull DEMO-7\r-N 3 x\r\x1b[200~Pull DEMO-7:\tapi=rebase\x1b[201~\rEND"
	if got := typedThen(t, s.o.term, "DEMO-7-claude", log, "END"); got != want {
		t.Errorf("claude read %q, want %q", got, want)
	}
}

// The built-in approval, of more lines, reaches the ticket's idle claude as one bracketed paste, then
// Enter; while its claude takes no paste, the submit finds it busy, types nothing and moves nothing.
func TestTicketsSubmitPastesTheBuiltInApproval(t *testing.T) {
	s := newSubmitEnv(t)
	s.srv.cfg.Operations = &operationsConfig{}
	prompt := s.approval(t, "DEMO-7")
	if !asPaste(prompt) {
		t.Fatalf("the built-in approval is one line: %q", prompt)
	}
	plain := s.dumperSession(t, "nobp")
	if code, got := s.submit(t, map[string]any{"key": "DEMO-7"}); code != http.StatusConflict || got["error"] != "busy" || got["name"] != "DEMO-7-claude" ||
		got["detail"] != "claude in DEMO-7-claude takes no paste right now" {
		t.Errorf("a claude taking no paste: %d %v", code, got)
	}
	if got := typedThen(t, s.o.term, "DEMO-7-claude", plain, "END"); got != "END" {
		t.Errorf("claude read %q, want only the sentinel", got)
	}
	if calls := invocations(t, s.cliLog); len(calls) != 0 {
		t.Errorf("the status changed although nothing was sent: %q", joined(calls))
	}

	mustTmux(t, s.tc, "kill-session", "-t", targetSession("DEMO-7-claude"))
	log := s.dumperSession(t, "bp")
	if code, got := s.submit(t, map[string]any{"key": "DEMO-7"}); code != http.StatusOK || got["mode"] != submitTyped || got["ok"] != true {
		t.Fatalf("a claude taking pastes: %d %v", code, got)
	}
	if got, want := typedThen(t, s.o.term, "DEMO-7-claude", log, "END"), "\x1b[200~"+sanitizePaste(prompt)+"\x1b[201~\rEND"; got != want {
		t.Errorf("claude read %q, want %q", got, want)
	}
	if calls := joined(invocations(t, s.cliLog)); !slices.Equal(calls, []string{"set DEMO-7 status pr-open"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// With GitHub off a refresh looks for no PR and runs no gh. Without a ticket tool it runs none of the
// tool's commands, and every route that runs the tool answers 503 naming ticket_cli.
func TestTicketsRefreshWithoutGitHubOrATicketTool(t *testing.T) {
	e := newTicketEnv(t)
	e.srv.cfg.tools = &toolsFound{twg: true}
	got := ticketEnvRefresh(e, t)
	if !got.OK || len(got.Discovered) != 0 || !reflect.DeepEqual(got.Changed, []statusChange{{Key: "T-1", From: "implementing", To: "in-review"}}) {
		t.Errorf("refresh without GitHub = %+v", got)
	}
	if calls := invocations(t, e.ghLog); len(calls) != 0 {
		t.Errorf("gh ran: %q", joined(calls))
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"board --refresh"}) {
		t.Errorf("ticket calls: %q", calls)
	}

	e.srv.cfg.builtin, e.srv.cfg.TicketCLI = &settingDefaults{}, ""
	if got := ticketEnvRefresh(e, t); !got.OK || len(got.Changed) != 0 || len(got.Discovered) != 0 {
		t.Errorf("refresh without a ticket tool = %+v", got)
	}
	for path, body := range map[string]map[string]any{
		"/api/tickets/clean": {"key": "T-1"}, "/api/tickets/todo": {"key": "T-1"}, "/api/tickets/track": {"key": "DEMO-1"},
		"/api/tickets/status": {"key": "T-1", "status": "parked"}, "/api/tickets/archive": {"key": "T-1"}, "/api/tickets/submit": {"key": "T-1"},
		"/api/sessions/local": {"title": "Fix the login"}, "/api/sessions/workspace": {"id": "x"},
	} {
		if rec := call(t, e.mux, "POST", path, body); rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "set ticket_cli") {
			t.Errorf("%s: %d %s", path, rec.Code, rec.Body)
		}
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"board --refresh"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// Without a main clones' dir, a ticket's repo has no clone to look its PR up in but the one its
// worktree belongs to: the refresh asks to set clones_dir for the others.
func TestTicketsRefreshWithoutAClonesDir(t *testing.T) {
	e := newTicketEnv(t)
	e.o.srcDir = ""
	got := ticketEnvRefresh(e, t)
	if !got.OK || !slices.Contains(got.Warnings, "T-1 api: no clone of api known: set clones_dir (docs/configuration.md#clones_dir)") ||
		!slices.ContainsFunc(got.Discovered, func(d discoveredPR) bool { return d.Key == "T-1" && d.Repo == "web" }) {
		t.Errorf("refresh = %+v", got)
	}
}

// A message an Agent tab's card sends goes into the ticket's idle claude with Enter, and is refused,
// saying why, for a claude waiting for an answer, a ticket with nothing to send it to (no new
// conversation starts), one whose slot another prompt holds, and a bad request.
func TestTicketsMessage(t *testing.T) {
	s := newSubmitEnv(t).profiled(t)
	typed := filepath.Join(s.root, "typed")
	pid := s.session(t, "DEMO-7-claude", "DEMO-7", submitPane, "/bin/sh", "-c", `IFS= read -r line; printf '%s\n' "$line" > "$0"; exec sleep 300`, typed)
	register := func(status, waitingFor string) {
		writeProc(t, s.srv.cfg.ClaudeSessionsDir, pid, claudeProc{PID: pid, SessionID: submitPane, ProcStart: procStartOf(t, pid),
			Kind: "interactive", Status: status, WaitingFor: waitingFor})
	}
	send := func(body map[string]any) (int, map[string]any) {
		t.Helper()
		rec := call(t, s.mux, "POST", "/api/tickets/message", body)
		return rec.Code, decode[map[string]any](t, rec)
	}

	register(claudeWaiting, "permission prompt")
	if code, got := send(map[string]any{"key": "DEMO-7", "text": "Token refresh fails"}); code != http.StatusConflict || got["error"] != "waiting" || got["name"] != "DEMO-7-claude" {
		t.Errorf("waiting: %d %v", code, got)
	}
	if code, got := send(map[string]any{"key": "DEMO-8", "text": "Token refresh fails"}); code != http.StatusConflict || got["error"] != "no-session" {
		t.Errorf("nothing to send it to: %d %v", code, got)
	}
	s.o.claimSubmit("DEMO-7", "a submit of DEMO-7 is running")
	if code, got := send(map[string]any{"key": "DEMO-7", "text": "Token refresh fails"}); code != http.StatusConflict || got["error"] != "submitting" {
		t.Errorf("while a submit runs: %d %v", code, got)
	}
	s.o.releaseSubmit("DEMO-7")
	nothingTyped(t, typed, "refused")

	register(claudeIdle, "")
	code, got := send(map[string]any{"key": "DEMO-7", "text": "  Token refresh fails with 502: see api/token.go:42  "})
	if code != http.StatusOK || got["ok"] != true || got["name"] != "DEMO-7-claude" || got["mode"] != submitTyped || got["working"] != false {
		t.Fatalf("idle: %d %v", code, got)
	}
	var line []byte
	if !eventually(5*time.Second, func() bool { line, _ = os.ReadFile(typed); return len(line) > 0 }) || string(line) != "Token refresh fails with 502: see api/token.go:42\n" {
		t.Errorf("claude got %q", line)
	}
	if list, err := s.o.term.sessions(); err != nil || len(list) != 1 {
		t.Errorf("sessions: %+v, %v", list, err)
	}

	for _, tc := range []struct {
		body map[string]any
		code int
	}{
		{map[string]any{"key": "DEMO-7", "text": " \n\t "}, http.StatusBadRequest},
		{map[string]any{"key": "DEMO-7", "text": strings.Repeat("x", ticketMessageMax+1)}, http.StatusRequestEntityTooLarge},
		{map[string]any{"key": "DEMO-9", "text": "x"}, http.StatusNotFound},
		{map[string]any{"key": "../DEMO-7", "text": "x"}, http.StatusBadRequest},
	} {
		if rec := call(t, s.mux, "POST", "/api/tickets/message", tc.body); rec.Code != tc.code {
			t.Errorf("%.40v: %d %s, want %d", tc.body, rec.Code, rec.Body, tc.code)
		}
	}
}
