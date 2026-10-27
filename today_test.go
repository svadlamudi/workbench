//go:build darwin || linux

package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// todaySecret is in every prompt text of testdata/today/history.jsonl, which no answer may hold.
const todaySecret = "PRIVATE-PROMPT-TEXT-7f3a"

// todayNow is when the digest of testdata/today is made: Monday, October 19, 09:12:04 in New York.
var todayNow = time.Date(2026, 10, 19, 13, 12, 4, 0, time.UTC)

// todayLoc is the zone of the day tests, the user's.
func todayLoc(t *testing.T) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Skip(err)
	}
	return loc
}

// todayLocal is a wall-clock time in loc, "2006-01-02 15:04".
func todayLocal(t *testing.T, loc *time.Location, s string) time.Time {
	t.Helper()
	at, err := time.ParseInLocation("2006-01-02 15:04", s, loc)
	if err != nil {
		t.Fatal(err)
	}
	return at
}

// The windows of §6.2's table, its days beginning at 04:00 in New York.
func TestTodayWindows(t *testing.T) {
	loc := todayLoc(t)
	const start = 4 * time.Hour
	for _, tc := range []struct {
		name, now, today, day, from, to string
		active, extra, skipped          []string
		basis                           string
		hours                           float64
	}{
		{name: "a Tuesday", now: "2026-10-20 10:00", active: []string{"2026-10-19"}, today: "2026-10-20", day: "2026-10-19",
			from: "2026-10-19 04:00", to: "2026-10-20 04:00", basis: todayBasisActivity, hours: 24},
		{name: "a Monday after a weekend worked", now: "2026-10-19 09:00", active: []string{"2026-10-16", "2026-10-17", "2026-10-18"}, today: "2026-10-19",
			day: "2026-10-16", from: "2026-10-16 04:00", to: "2026-10-19 04:00", extra: []string{"Sat", "Sun"}, basis: todayBasisActivity, hours: 72},
		{name: "before the day starts", now: "2026-10-19 02:30", active: []string{"2026-10-16", "2026-10-17", "2026-10-18"}, today: "2026-10-18",
			day: "2026-10-16", from: "2026-10-16 04:00", to: "2026-10-18 04:00", extra: []string{"Sat"}, basis: todayBasisActivity, hours: 48},
		{name: "a Saturday", now: "2026-10-17 11:00", active: []string{"2026-10-16"}, today: "2026-10-17", day: "2026-10-16",
			from: "2026-10-16 04:00", to: "2026-10-17 04:00", basis: todayBasisActivity, hours: 24},
		{name: "a quiet Monday skipped", now: "2026-10-13 09:00", active: []string{"2026-10-09"}, today: "2026-10-13", day: "2026-10-09",
			from: "2026-10-09 04:00", to: "2026-10-13 04:00", skipped: []string{"2026-10-12"}, basis: todayBasisActivity, hours: 96},
		{name: "the end of daylight saving time", now: "2026-11-02 09:00", active: []string{"2026-10-30"}, today: "2026-11-02", day: "2026-10-30",
			from: "2026-10-30 04:00", to: "2026-11-02 04:00", basis: todayBasisActivity, hours: 73},
		{name: "nothing active in 14 days", now: "2026-10-19 09:00", active: []string{"2026-10-01"}, today: "2026-10-19", day: "2026-10-16",
			from: "2026-10-16 04:00", to: "2026-10-19 04:00", basis: todayBasisCalendar, hours: 72},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := todayWindows(todayLocal(t, loc, tc.now), start, func(day string) bool { return slices.Contains(tc.active, day) })
			from, to := todayLocal(t, loc, tc.from), todayLocal(t, loc, tc.to)
			if w.today != tc.today || w.yesterday != tc.day || !w.yesterdayFrom.Equal(from) || !w.todayFrom.Equal(to) || w.basis != tc.basis {
				t.Errorf("windows %+v, want today %s, yesterday %s from %s to %s, basis %s", w, tc.today, tc.day, from, to, tc.basis)
			}
			if !slices.Equal(w.extra, orEmpty(tc.extra)) || !slices.Equal(w.skipped, orEmpty(tc.skipped)) {
				t.Errorf("extra %q, skipped %q, want %q, %q", w.extra, w.skipped, tc.extra, tc.skipped)
			}
			if got := w.todayFrom.Sub(w.yesterdayFrom).Hours(); got != tc.hours {
				t.Errorf("yesterday lasts %vh, want %vh", got, tc.hours)
			}
		})
	}
	// the next day starts at day_start on the wall clock, 25 hours later across the change
	w := todayWindows(todayLocal(t, loc, "2026-10-31 09:00"), start, func(string) bool { return true })
	if want := todayLocal(t, loc, "2026-11-01 04:00"); !w.next.Equal(want) || w.next.Sub(w.todayFrom) != 25*time.Hour {
		t.Errorf("the next day starts %s, want %s", w.next, want)
	}
}

// A time belongs to the day before until day_start; the default is 08:00.
func TestDayKeyOf(t *testing.T) {
	loc := todayLoc(t)
	eight := (&config{}).dayStart()
	for now, want := range map[string]string{"2026-10-19 07:59": "2026-10-18", "2026-10-19 08:00": "2026-10-19", "2026-10-19 23:59": "2026-10-19",
		"2026-10-20 00:00": "2026-10-19", "2026-11-01 07:59": "2026-10-31", "2026-03-01 07:00": "2026-02-28"} {
		if got := dayKeyOf(todayLocal(t, loc, now), eight); got != want {
			t.Errorf("dayKeyOf(%s) = %s, want %s", now, got, want)
		}
	}
	if got := dayKeyOf(todayLocal(t, loc, "2026-10-19 03:59"), 4*time.Hour); got != "2026-10-18" {
		t.Errorf("03:59 with day_start 04:00 is %s", got)
	}
	if got := dayKeyOf(todayLocal(t, loc, "2026-10-19 00:00"), 0); got != "2026-10-19" {
		t.Errorf("midnight with day_start 00:00 is %s", got)
	}
	// the spring-forward day starts at its day_start all the same
	if got := dayStartOf("2026-03-08", 8*time.Hour, loc); !got.Equal(todayLocal(t, loc, "2026-03-08 08:00")) || got.Sub(dayStartOf("2026-03-07", 8*time.Hour, loc)) != 23*time.Hour {
		t.Errorf("dayStartOf the spring-forward day = %s", got)
	}
	if dayAdd("2026-12-31", 1) != "2027-01-01" || dayAdd("2026-03-01", -1) != "2026-02-28" || !dayWorkday("2026-10-16") || dayWorkday("2026-10-17") {
		t.Error("calendar sums")
	}
}

// todayEnv lays out testdata/today in a temporary directory: the ledger and its archive, the
// journal, the reviews (filed by their workspace, in it), the task lists, Claude's history, the
// inbox and the plans, whose mtimes it sets, for a server of the example profile and the ticket tool
// tix: its dev env dev, its To Do lane To Do.
type todayEnv struct {
	dir, spaces string
	cfg         *config
	d           *todayDigester
}

func newTodayEnv(t *testing.T) *todayEnv {
	t.Helper()
	loc := todayLoc(t)
	dir := realTempDir(t)
	e := &todayEnv{dir: dir, spaces: filepath.Join(dir, "ws")}
	e.cfg = &config{Listen: "127.0.0.1:7878", path: filepath.Join(dir, "cfg", "config.json"), TicketsDir: filepath.Join(dir, "tickets"),
		DocsDir: filepath.Join(dir, "notes"), SpacesDir: e.spaces, ClaudeProjectsDir: filepath.Join(dir, "claude", "projects"),
		TicketCLI: filepath.Join(dir, "bin", "tix")}
	withExampleProfile(t, e.cfg)
	src := filepath.Join("testdata", "today")
	fill := func(name string) string {
		return strings.ReplaceAll(readText(t, filepath.Join(src, name)), "@SPACES@", e.spaces)
	}
	copyDir := func(from, to string) {
		ents, err := os.ReadDir(filepath.Join(src, from))
		if err != nil {
			t.Fatal(err)
		}
		for _, ent := range ents {
			if !ent.IsDir() {
				writeFile(t, filepath.Join(to, ent.Name()), fill(filepath.Join(from, ent.Name())))
			}
		}
	}
	cfgDir := filepath.Join(dir, "cfg")
	copyDir("tickets", e.cfg.TicketsDir)
	copyDir(filepath.Join("tickets", "archive"), filepath.Join(e.cfg.TicketsDir, "archive"))
	copyDir("journal", filepath.Join(cfgDir, "journal"))
	copyDir("lists", filepath.Join(cfgDir, "today"))
	for _, name := range []string{"ticket.json", "other.json"} {
		text := fill(filepath.Join("reviews", name))
		var r review
		if err := json.Unmarshal([]byte(text), &r); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256([]byte(r.Workspace))
		writeFile(t, filepath.Join(cfgDir, "reviews", hex.EncodeToString(sum[:])+".json"), text)
	}
	writeFile(t, filepath.Join(dir, "claude", "history.jsonl"), fill("history.jsonl"))
	writeFile(t, filepath.Join(dir, "cache", "inbox.json"), fill("inbox.json"))
	for name, at := range map[string]string{"PROJ-1003-export-plan.md": "2026-10-19T02:31:00Z", "PROJ-1003-review.md": "2026-10-19T12:10:00Z",
		"PROJ-1003-old-plan.md": "2026-10-10T12:00:00Z", "nt-flaky-test-brief.md": "2026-10-19T12:58:00Z", "PROJ-24-other.md": "2026-10-17T12:00:00Z",
		"notes.md": "2026-10-17T12:00:00Z", "PROJ-1017-plan.txt": "2026-10-17T12:00:00Z"} {
		path := filepath.Join(e.cfg.DocsDir, name)
		writeFile(t, path, "# "+name+"\n")
		if err := os.Chtimes(path, parseRFC3339(at), parseRFC3339(at)); err != nil {
			t.Fatal(err)
		}
	}
	e.d = newTodayDigester(serverWith(e.cfg))
	e.d.inbox, e.d.loc = filepath.Join(dir, "cache", "inbox.json"), loc
	e.d.github.cachePath = filepath.Join(dir, "cache", historyCacheName)
	e.d.now = func() time.Time { return todayNow }
	return e
}

// The digest of testdata/today, against its golden copy: yesterday is Friday with the weekend
// worked; the journal begins on Monday at 02:40, so Friday's close-out and merge are rebuilt from
// the ledger, as is a ticket's start; a review round, a plan written, the task lists and the prompts
// of each ticket and directory; today's journal events, a close-out among them; status ages; stats
// with the archive and a span below zero left out. No prompt's text reaches the answer.
func TestTodayDigest(t *testing.T) {
	e := newTodayEnv(t)
	got, err := json.MarshalIndent(e.d.view(), "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(got), todaySecret) || strings.Contains(string(got), "fix the thing") {
		t.Fatal("a prompt's text reached the digest")
	}
	want := readText(t, filepath.Join("testdata", "today", "digest.json"))
	if string(got) != strings.TrimSuffix(want, "\n") {
		t.Errorf("the digest differs from testdata/today/digest.json; got:\n%s", got)
	}
}

// The answer has §11.1's keys, at every level, each group the keys of its kind.
func TestTodayRoute(t *testing.T) {
	e := newTodayEnv(t)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/today", e.d.handle)
	rec := call(t, mux, "GET", "/api/today", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("code %d: %s", rec.Code, rec.Body)
	}
	var v map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Fatal(err)
	}
	keysOf := func(x any) []string {
		m, ok := x.(map[string]any)
		if !ok {
			t.Fatalf("%v is no object", x)
		}
		return slices.Sorted(maps.Keys(m))
	}
	same := func(what string, x any, want ...string) {
		t.Helper()
		if got := keysOf(x); !slices.Equal(got, slices.Sorted(slices.Values(want))) {
			t.Errorf("%s has keys %q, want %q", what, got, want)
		}
	}
	same("the answer", v, "day", "now", "dayStart", "zone", "utcOffset", "label", "nextDayAt", "windows", "recap", "statusSince", "startedAt",
		"lockDay", "stats", "journal", "sources", "generatedAt")
	windows := v["windows"].(map[string]any)
	same("windows", windows, "today", "yesterday")
	same("today's window", windows["today"], "from", "to", "label")
	same("yesterday's window", windows["yesterday"], "from", "to", "day", "label", "extra", "skipped", "basis")
	recap := v["recap"].(map[string]any)
	same("recap", recap, "yesterday", "today")
	kinds := map[string]bool{}
	for _, which := range []string{"yesterday", "today"} {
		r := recap[which].(map[string]any)
		same("a recap", r, "groups", "totals")
		same("totals", r["totals"], "tickets", "statusMoves", "prsMerged", "rounds", "closedOut", "tasksDone", "tasksTotal", "prompts", "sessions")
		for _, g := range r["groups"].([]any) {
			kind := g.(map[string]any)["kind"].(string)
			kinds[kind] = true
			switch kind {
			case todayGroupTicket:
				same("a ticket group", g, "kind", "key", "title", "onBoard", "events", "prompts", "sessions")
			case todayGroupCloseout:
				same("the close-outs", g, "kind", "events")
			case todayGroupTasks:
				same("the task lists", g, "kind", "days")
				same("a task day", g.(map[string]any)["days"].([]any)[0], "day", "done", "total")
			case todayGroupNoTicket:
				same("a no-ticket group", g, "kind", "project", "prompts", "sessions")
			default:
				t.Errorf("a group of kind %q", kind)
			}
			for _, ev := range orEmpty(asSlice(g.(map[string]any)["events"])) {
				same("an event", ev, "at", "kind", "key", "text", "url", "approx", "source")
			}
		}
	}
	if len(kinds) != 4 {
		t.Errorf("the recaps hold groups of kinds %v, want all four", kinds)
	}
	same("a status age", v["statusSince"].(map[string]any)["PROJ-1003"], "status", "since", "approx")
	if got := v["startedAt"].(map[string]any)["nt-flaky-test"]; got != "2026-10-19T12:58:41Z" {
		t.Errorf("nt-flaky-test started %v", got)
	}
	lockDay := v["lockDay"].(map[string]any)
	same("the lock's day", lockDay, "holds", "waits")
	if holds := asSlice(lockDay["holds"]); len(holds) != 1 || asSlice(lockDay["waits"]) == nil {
		t.Errorf("the lock's day %v, want PROJ-1003's hold and no waits", lockDay)
	} else {
		same("a hold", holds[0], "key", "from", "to", "end")
	}
	stats := v["stats"].(map[string]any)
	same("stats", stats, "days", "prompts", "shipped", "cycleDays")
	same("shipped", stats["shipped"], "n", "prev", "keys")
	same("cycle days", stats["cycleDays"], "median", "n", "windowDays")
	same("journal", v["journal"], "since")
	same("sources", v["sources"], "ledger", "journal", "reviews", "tasks", "history", "docs", "inbox")

	// the answer is kept 10 s: a source changing within them is not read again
	first := rec.Body.String()
	writeFile(t, filepath.Join(e.cfg.TicketsDir, "PROJ-1048.json"), `{"key": "PROJ-1048", "status": "research", "started": "2026-10-19"}`)
	if rec := call(t, mux, "GET", "/api/today", nil); rec.Body.String() != first {
		t.Error("the answer changed within todayCacheFor")
	}
	e.d.now = func() time.Time { return todayNow.Add(todayCacheFor) }
	if rec := call(t, mux, "GET", "/api/today", nil); !strings.Contains(rec.Body.String(), `"key":"PROJ-1048"`) {
		t.Errorf("the answer after todayCacheFor lacks the new ticket: %s", rec.Body)
	}

	// only where the terminals are
	open := http.NewServeMux()
	registerToday(serverWith(&config{Listen: "0.0.0.0:7878"}), open)
	if rec := call(t, open, "GET", "/api/today", nil); rec.Code != http.StatusNotFound {
		t.Errorf("GET /api/today on a server without terminals: code %d", rec.Code)
	}
}

// todaySettingsMux serves a today env's GET /api/today and POST /api/today/settings.
func todaySettingsMux(e *todayEnv) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/today", e.d.handle)
	mux.HandleFunc("POST /api/today/settings", e.d.handleSettings)
	return mux
}

// POST /api/today/settings takes day_start as loading the config does and saves it in the config
// file, its other keys as they are there, and GET /api/today answers the day that starts then at
// once, though its answer is kept for todayCacheFor; "" brings the default back. No other site may
// change it. This server keeps no task lists; TestTodaySettingsKeepsTodaysList has them.
func TestTodaySettings(t *testing.T) {
	e := newTodayEnv(t)
	mux := todaySettingsMux(e)
	post := func(body any) *httptest.ResponseRecorder { return call(t, mux, "POST", "/api/today/settings", body) }
	day := func() (string, string) {
		t.Helper()
		v := decode[todayView](t, call(t, mux, "GET", "/api/today", nil))
		return v.Day, v.DayStart
	}
	saved := func() map[string]any {
		t.Helper()
		var m map[string]any
		if err := json.Unmarshal([]byte(readText(t, e.cfg.path)), &m); err != nil {
			t.Fatal(err)
		}
		return m
	}
	if d, start := day(); d != "2026-10-19" || start != "08:00" {
		t.Fatalf("before: %s, starting %s", d, start)
	}

	for _, value := range []string{"12:00", "13:30", "20:00", "23:59", "24:00", "8:00", "08:60", "08:00:00", "8am", "-01:00", " 08:00", "0800"} {
		if rec := post(map[string]string{"day_start": value}); rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "day_start") {
			t.Errorf("day_start %q: code %d, %q", value, rec.Code, rec.Body)
		}
	}
	for _, value := range []string{"12:00", "13:30", "20:00", "23:59"} {
		if rec := post(map[string]string{"day_start": value}); !strings.Contains(rec.Body.String(), "before noon") {
			t.Errorf("day_start %s does not say why: %q", value, rec.Body)
		}
	}
	for _, body := range []any{map[string]string{}, map[string]any{"day_start": 8}, "08:00"} {
		if rec := post(body); rec.Code != http.StatusBadRequest {
			t.Errorf("%v: code %d, %q", body, rec.Code, rec.Body)
		}
	}
	if _, err := os.Stat(e.cfg.path); !os.IsNotExist(err) {
		t.Errorf("a value refused wrote the config: %v", err)
	}
	if d, start := day(); d != "2026-10-19" || start != "08:00" {
		t.Errorf("after the values refused: %s, starting %s", d, start)
	}

	// at 09:12 a day starting at 10:00 is still Sunday's
	rec := post(map[string]string{"day_start": "10:00"})
	if rec.Code != http.StatusOK || decode[todaySettingsView](t, rec).DayStart != "10:00" {
		t.Fatalf("day_start 10:00: code %d, %q", rec.Code, rec.Body)
	}
	if m := saved(); m["day_start"] != "10:00" || m["tickets_dir"] != e.cfg.TicketsDir {
		t.Errorf("the config saved: %v", m)
	}
	if d, start := day(); d != "2026-10-18" || start != "10:00" {
		t.Errorf("after day_start 10:00: %s, starting %s", d, start)
	}

	// edited by hand since: the edit stays
	edited := saved()
	edited["my_note"] = "kept"
	data, err := json.Marshal(edited)
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, e.cfg.path, string(data))
	rec = post(map[string]string{"day_start": ""})
	if rec.Code != http.StatusOK || decode[todaySettingsView](t, rec).DayStart != "08:00" {
		t.Fatalf("day_start \"\": code %d, %q", rec.Code, rec.Body)
	}
	if m := saved(); m["my_note"] != "kept" {
		t.Errorf("the hand edit is gone: %v", m)
	} else if _, ok := m["day_start"]; ok {
		t.Error("the default is written out")
	}
	if d, start := day(); d != "2026-10-19" || start != "08:00" {
		t.Errorf("after the default: %s, starting %s", d, start)
	}

	req := httptest.NewRequest("POST", "/api/today/settings", strings.NewReader(`{"day_start": "07:00"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden || e.cfg.dayStartText() != "08:00" {
		t.Errorf("a cross-site POST: code %d, day_start %s", rec.Code, e.cfg.dayStartText())
	}

	// a save that fails leaves day_start as it was
	if os.Geteuid() != 0 {
		dir := filepath.Dir(e.cfg.path)
		if err := os.Chmod(dir, 0o500); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
		if rec := post(map[string]string{"day_start": "06:00"}); rec.Code != http.StatusInternalServerError {
			t.Errorf("a save that fails: code %d, %q", rec.Code, rec.Body)
		}
		if got := e.cfg.dayStartText(); got != "08:00" {
			t.Errorf("after a save that failed day_start is %s", got)
		}
	}

	// only where the terminals are, and in memory without a config file
	bare := http.NewServeMux()
	cfg := &config{Listen: "127.0.0.1:7878"}
	registerToday(serverWith(cfg), bare)
	if rec := call(t, bare, "POST", "/api/today/settings", map[string]string{"day_start": "07:30"}); rec.Code != http.StatusOK || cfg.dayStartText() != "07:30" {
		t.Errorf("without a config file: code %d, %q, day_start %s", rec.Code, rec.Body, cfg.dayStartText())
	}
	open := http.NewServeMux()
	registerToday(serverWith(&config{Listen: "0.0.0.0:7878"}), open)
	if rec := call(t, open, "POST", "/api/today/settings", map[string]string{"day_start": "07:30"}); rec.Code != http.StatusNotFound {
		t.Errorf("POST /api/today/settings on a server without terminals: code %d", rec.Code)
	}
}

// A start later than the time now takes today back to the day before. Once today has a task list,
// the day before's can no longer change (tasks.go's creatable), so such a start is refused until it
// comes, naming the latest start that keeps today, and today's list stays as it was. Without a list
// of today's the start is taken, and the day before's list may change again.
func TestTodaySettingsKeepsTodaysList(t *testing.T) {
	e := newTodayEnv(t)
	clock := &inboxClock{t: todayNow}
	e.d.now = clock.now
	mux := todaySettingsMux(e)
	registerTasks(e.d.s, mux)
	ts := taskStoreOf(e.d.s)
	ts.now, ts.loc = clock.now, e.d.loc
	post := func(value string) *httptest.ResponseRecorder {
		return call(t, mux, "POST", "/api/today/settings", map[string]string{"day_start": value})
	}
	today := func() string { return decode[todayView](t, call(t, mux, "GET", "/api/today", nil)).Day }
	list := func(day string) taskAnswer {
		return decode[taskAnswer](t, call(t, mux, "GET", "/api/today/tasks?day="+day, nil))
	}
	add := func(day, text string) int {
		return call(t, mux, "POST", "/api/today/tasks", map[string]any{"day": day, "op": taskOpAdd, "text": text}).Code
	}

	// Monday 09:12, Monday's list there
	for _, value := range []string{"09:13", "10:00", "11:59"} {
		rec := post(value)
		if body := rec.Body.String(); rec.Code != http.StatusConflict || !strings.Contains(body, "would make today Sunday again until "+value) ||
			!strings.Contains(body, "as Monday has one: choose 09:12 or earlier") {
			t.Errorf("day_start %s: code %d, %q", value, rec.Code, body)
		}
	}
	if _, err := os.Stat(e.cfg.path); !os.IsNotExist(err) || e.cfg.dayStartText() != "08:00" || today() != "2026-10-19" {
		t.Errorf("a start refused took: the config %v, day_start %s", err, e.cfg.dayStartText())
	}
	if l := list("2026-10-19"); l.ReadOnly || add("2026-10-19", "after a start refused") != http.StatusOK {
		t.Errorf("Monday's list after a start refused: %+v", l)
	}

	if rec := post("09:12"); rec.Code != http.StatusOK || today() != "2026-10-19" {
		t.Errorf("day_start 09:12 at 09:12: code %d, %q", rec.Code, rec.Body)
	}
	clock.advance(48 * time.Minute)
	if rec := post("10:00"); rec.Code != http.StatusOK || today() != "2026-10-19" {
		t.Errorf("day_start 10:00 at 10:00: code %d, %q", rec.Code, rec.Body)
	}

	if err := os.Remove(filepath.Join(filepath.Dir(e.cfg.path), "today", "2026-10-19.tasks.json")); err != nil {
		t.Fatal(err)
	}
	if rec := post("11:59"); rec.Code != http.StatusOK || today() != "2026-10-18" {
		t.Errorf("day_start 11:59 without Monday's list: code %d, %q", rec.Code, rec.Body)
	}
	if l := list("2026-10-18"); l.ReadOnly || add("2026-10-18", "on Sunday's list") != http.StatusOK {
		t.Errorf("Sunday's list: %+v", l)
	}
}

// The agent reads day_start anew on each use: once Today settings change it, the briefing's day
// when none is asked for, the days a briefing may be started for and today's spend follow at once.
func TestTodaySettingsMoveTheAgentsDay(t *testing.T) {
	e := newAgentsEnv(t)
	friday := time.Date(2026, 10, 16, 7, 30, 0, 0, time.UTC) // Thursday's until 08:00
	e.a.now, e.a.loc = func() time.Time { return friday }, time.UTC
	d := newTodayDigester(e.a.s)
	d.now, d.loc = e.a.now, e.a.loc
	e.mux.HandleFunc("POST /api/today/settings", d.handleSettings)
	c := e.create()
	e.a.mu.Lock()
	conv := e.a.conversations()[c.ID]
	conv.Messages = append(conv.Messages, agentMessage{ID: "0000000a", Role: agentAnswer, At: friday.Add(-time.Hour), CostUSD: 0.5},
		agentMessage{ID: "0000000b", Role: agentAnswer, At: friday.Add(-15 * time.Minute), CostUSD: 0.25})
	e.a.mu.Unlock()
	if v := e.briefing(""); v.Day != "2026-10-15" || v.Spend != (agentSpend{TodayUSD: 0.75, WeekUSD: 0.75, TurnsToday: 2, TurnsWeek: 2}) {
		t.Fatalf("before: %+v", v)
	}

	if rec := call(t, e.mux, "POST", "/api/today/settings", map[string]string{"day_start": "07:00"}); rec.Code != http.StatusOK {
		t.Fatalf("day_start 07:00: code %d, %q", rec.Code, rec.Body)
	}
	if v := e.briefing(""); v.Day != "2026-10-16" || v.Spend != (agentSpend{TodayUSD: 0.25, WeekUSD: 0.75, TurnsToday: 1, TurnsWeek: 2}) {
		t.Errorf("after day_start 07:00: %+v", v)
	}
	if rec := e.post("briefing", map[string]any{"day": "2026-10-14"}); rec.Code != http.StatusBadRequest {
		t.Errorf("a briefing two days before the new today: code %d, %q", rec.Code, rec.Body)
	}
}

// day_start changes while the digest and the agent read it, which the race detector checks.
func TestTodaySettingsWhileRead(t *testing.T) {
	e := newTodayEnv(t)
	mux := todaySettingsMux(e)
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			for range 20 {
				_ = e.cfg.dayStartText()
				call(t, mux, "GET", "/api/today", nil)
			}
		})
	}
	for _, value := range []string{"07:00", "09:30", "", "04:15"} {
		if rec := call(t, mux, "POST", "/api/today/settings", map[string]string{"day_start": value}); rec.Code != http.StatusOK {
			t.Errorf("day_start %q: code %d, %q", value, rec.Code, rec.Body)
		}
	}
	wg.Wait()
	if v := decode[todayView](t, call(t, mux, "GET", "/api/today", nil)); v.DayStart != "04:15" || v.Day != "2026-10-19" {
		t.Errorf("after the changes: %s, starting %s", v.Day, v.DayStart)
	}
}

func asSlice(x any) []any {
	s, _ := x.([]any)
	return s
}

// A source that cannot be read is left out, saying why; the rest of the digest stands.
func TestTodaySources(t *testing.T) {
	e := newTodayEnv(t)
	history := filepath.Join(e.dir, "claude", "history.jsonl")
	if err := os.Chmod(history, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(history, 0o600) })
	if err := os.Remove(e.d.inbox); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(e.dir, "cfg", "journal", "2026-09.jsonl"), []byte("x"), 0); err != nil {
		t.Fatal(err)
	}
	v := e.d.view()
	if os.Geteuid() != 0 && (v.Sources.History != "history.jsonl: permission denied" || v.Recap.Yesterday.Totals.Prompts != 0) {
		t.Errorf("an unreadable history: %q, %d prompts", v.Sources.History, v.Recap.Yesterday.Totals.Prompts)
	}
	if v.Sources.Inbox != "inbox.json: not fetched yet" {
		t.Errorf("no inbox: %q", v.Sources.Inbox)
	}
	if os.Geteuid() != 0 && v.Sources.Journal != "journal/2026-09.jsonl: permission denied" {
		t.Errorf("an unreadable journal month: %q", v.Sources.Journal)
	}
	if v.Sources.Ledger != "" || v.StatusSince["PROJ-1003"].Since == "" || len(v.Recap.Today.Groups) == 0 {
		t.Errorf("the other sources were lost: %+v", v)
	}
	if err := os.Remove(history); err != nil {
		t.Fatal(err)
	}
	e.d.now = func() time.Time { return todayNow.Add(time.Minute) }
	if v := e.d.view(); v.Sources.History != "history.jsonl: not found" {
		t.Errorf("no history: %q", v.Sources.History)
	}

	// a server without a config file reads no journal, reviews, task lists or inbox
	bare := newTodayDigester(serverWith(&config{TicketsDir: e.cfg.TicketsDir, DocsDir: e.cfg.DocsDir, SpacesDir: e.spaces,
		ClaudeProjectsDir: filepath.Join(e.dir, "none", "projects")}))
	bare.loc, bare.now = e.d.loc, e.d.now
	if v := bare.view(); v.Journal.Since != "" || v.Sources.Inbox != "" || len(v.StatusSince) != 0 || v.Sources.History != "history.jsonl: not found" {
		t.Errorf("a server without a config file: %+v", v)
	}
}

// The recap tells of the docs of the ticket spaces' docs folders as of docs_dir's, a name of both as
// the space has it; nothing else of a space, and no ask space's, counts.
func TestTodaySpaceDocs(t *testing.T) {
	e := newTodayEnv(t)
	recent := time.Date(2026, 10, 19, 12, 30, 0, 0, time.UTC)
	if err := os.MkdirAll(filepath.Join(e.spaces, "PROJ-1003"), 0o755); err != nil {
		t.Fatal(err)
	}
	captures, _ := spaceCapturesDir(e.cfg, "PROJ-1003")
	docs := filepath.Dir(captures)
	writeStamped(t, filepath.Join(docs, "PROJ-1003-qa-1.md"), "# PROJ-1003 QA 1\n", recent)
	writeStamped(t, filepath.Join(docs, "PROJ-1003-export-plan.md"), "# Export plan\n", recent.Add(time.Minute))
	writeStamped(t, filepath.Join(e.spaces, "PROJ-1003", "PROJ-1003-notes.md"), "beside the docs\n", recent)
	writeStamped(t, filepath.Join(e.spaces, "main", filepath.Base(docs), "PROJ-1003-asked.md"), "an ask space's\n", recent)
	var today, yesterday []string
	for which, recap := range map[*[]string]todayRecap{&today: e.d.view().Recap.Today, &yesterday: e.d.view().Recap.Yesterday} {
		for _, g := range recap.Groups {
			for _, ev := range g.Events {
				if ev.Kind == todayEventDoc && g.Key == "PROJ-1003" {
					*which = append(*which, ev.Text)
				}
			}
		}
	}
	slices.Sort(today)
	if want := []string{"PROJ-1003-export-plan.md updated", "PROJ-1003-qa-1.md updated", "PROJ-1003-review.md updated"}; !slices.Equal(today, want) {
		t.Errorf("today's docs %q, want %q", today, want)
	}
	if slices.Contains(yesterday, "PROJ-1003-export-plan.md updated") {
		t.Errorf("docs_dir's plan of the same name still counts: %q", yesterday)
	}
}

// history.jsonl is read back from its end a chunk at a time to the first prompt older than since,
// whatever the chunks cut, lines longer than a chunk included; a torn line is skipped.
func TestTodayReadPrompts(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "history.jsonl")
	base := time.Date(2026, 10, 1, 12, 0, 0, 0, time.UTC)
	var b strings.Builder
	var want []todayPrompt
	for i := range 60 {
		at := base.Add(time.Duration(i) * time.Hour)
		text := strings.Repeat("x", i*37%300)
		if i == 41 {
			text = strings.Repeat("long ", 400)
		}
		fmt.Fprintf(&b, `{"display":%q,"pastedContents":{},"timestamp":%d,"project":"/p/%d","sessionId":"s%d"}`+"\n", todaySecret+text, at.UnixMilli(), i%3, i%5)
		if i >= 20 {
			want = append(want, todayPrompt{at: at, project: fmt.Sprintf("/p/%d", i%3), session: fmt.Sprintf("s%d", i%5)})
		}
	}
	b.WriteString(`{"display":"torn","timestamp":`)
	writeFile(t, path, b.String())
	since := base.Add(20 * time.Hour)
	for _, chunk := range []int{1, 7, 64, 333, 1 << 10, todayHistoryChunk} {
		got, err := todayReadPrompts(path, since, chunk)
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("chunks of %d bytes: %d prompts, %v; want %d", chunk, len(got), err, len(want))
		}
	}
	if got, err := todayReadPrompts(path, base.Add(-time.Hour), 128); err != nil || len(got) != 60 {
		t.Errorf("the whole file: %d prompts, %v", len(got), err)
	}
	if got, err := todayReadPrompts(path, base.Add(100*time.Hour), 128); err != nil || len(got) != 0 {
		t.Errorf("nothing since: %d prompts, %v", len(got), err)
	}
	writeFile(t, path, "")
	if got, err := todayReadPrompts(path, base, 128); err != nil || len(got) != 0 {
		t.Errorf("an empty file: %d prompts, %v", len(got), err)
	}
	if _, err := todayReadPrompts(filepath.Join(dir, "missing"), base, 128); err == nil {
		t.Error("a missing file read")
	}
}

// The journal's lines in words, as the page and the agent show them.
func TestTodayLineEvents(t *testing.T) {
	pr := "https://github.com/acme/api/pull/189"
	for _, tc := range []struct {
		line       todayLine
		kind, text string
	}{
		{todayLine{Kind: "status", From: "implementing", To: "awaiting-review"}, todayEventStatus, "implementing → awaiting review"},
		{todayLine{Kind: "status", From: "in-review", To: "pr-open"}, todayEventStatus, "in review → PR open"},
		{todayLine{Kind: "status", From: "merged", To: "done"}, todayEventCloseout, "Closed out"},
		{todayLine{Kind: "next", To: "review round 1\n(api)"}, todayEventNext, "Next: review round 1 (api)"},
		{todayLine{Kind: "next"}, todayEventNext, "Next step cleared"},
		{todayLine{Kind: "pr", URL: pr, To: "OPEN"}, todayEventPROpened, "Opened api#189"},
		{todayLine{Kind: "pr", URL: pr, From: "CLOSED", To: "OPEN"}, todayEventPROpened, "Reopened api#189"},
		{todayLine{Kind: "pr", URL: pr, From: "OPEN", To: "MERGED"}, todayEventPRMerged, "Merged api#189"},
		{todayLine{Kind: "pr", URL: pr, From: "OPEN", To: "CLOSED"}, todayEventPRClosed, "Closed api#189"},
		{todayLine{Kind: "ci", URL: pr, From: "green", To: "red"}, todayEventCI, "CI green → red on api#189"},
		{todayLine{Kind: "ci", Repo: "api", To: "running"}, todayEventCI, "CI running on api PR"},
		{todayLine{Kind: "deploy", Apps: []string{"api", "worker"}}, todayEventDeploy, "Deployed api, worker to dev"},
		{todayLine{Kind: "deploy"}, todayEventDeploy, "Deployed to dev"},
		{todayLine{Kind: "lock", To: "expired"}, todayEventLock, "dev lock expired"},
		{todayLine{Kind: "jira", From: "In Progress", To: "Ready to Ship"}, todayEventJira, "Jira: In Progress → Ready to Ship"},
		{todayLine{Kind: "ticket", To: "added"}, todayEventAdded, "Added to the board"},
		{todayLine{Kind: "ticket", To: "archived"}, todayEventArchived, "Archived"},
		{todayLine{Kind: "ticket", To: "removed"}, todayEventArchived, "Removed from the ledger"},
		{todayLine{Kind: "ticket", To: "todo"}, todayEventArchived, "Back to To Do"},
	} {
		e, ok := todayLineEvent(tc.line, "dev", "To Do")
		if !ok || e.Kind != tc.kind || e.Text != tc.text || e.Source != todaySourceJournal {
			t.Errorf("%+v became %+v, %v; want %s %q", tc.line, e, ok, tc.kind, tc.text)
		}
	}
	for _, kind := range []string{"baseline", "task", "review", "session", "briefing", "taskspace", "pr"} {
		if e, ok := todayLineEvent(todayLine{Kind: kind, To: "elsewhere"}, "dev", "To Do"); ok {
			t.Errorf("a %s line became %+v", kind, e)
		}
	}
	// named after the dev env and the To Do lane as the settings name them; no dev env, no events of it
	if e, _ := todayLineEvent(todayLine{Kind: "lock", To: "taken"}, "qa", "Backlog"); e.Text != "qa lock taken" {
		t.Errorf("a lock line of the dev env qa: %q", e.Text)
	}
	if e, _ := todayLineEvent(todayLine{Kind: "ticket", To: "todo"}, "qa", "Backlog"); e.Text != "Back to Backlog" {
		t.Errorf("a ticket back to the lane Backlog: %q", e.Text)
	}
	for _, kind := range []string{"deploy", "lock"} {
		if e, ok := todayLineEvent(todayLine{Kind: kind, To: "taken"}, "", "To Do"); ok {
			t.Errorf("without a dev env, a %s line became %+v", kind, e)
		}
	}
}

// A review round's delivery is told with its sending when it came with it, else on its own; a
// round queued says so.
func TestTodayRoundEvents(t *testing.T) {
	sent := time.Date(2026, 10, 19, 0, 52, 19, 0, time.UTC)
	texts := func(rd reviewRound) []string {
		var out []string
		for _, e := range todayRoundEvents(todayRound{key: "PROJ-1003", round: rd}) {
			out = append(out, e.Kind+": "+e.Text)
		}
		return out
	}
	if got := texts(reviewRound{N: 1, Verdict: verdictChanges, Submitted: sent, Comments: []string{"c1"}, Delivered: "resumed", DeliveredAt: sent.Add(time.Second)}); !slices.Equal(got,
		[]string{"round-sent: Review round 1 sent (changes, 1 comment); its session resumed"}) {
		t.Errorf("delivered at once: %q", got)
	}
	if got := texts(reviewRound{N: 2, Verdict: verdictChanges, Submitted: sent, QueuedAt: sent}); !slices.Equal(got,
		[]string{"round-sent: Review round 2 sent (changes, 0 comments); queued"}) {
		t.Errorf("queued: %q", got)
	}
	if got := texts(reviewRound{N: 3, Verdict: verdictChanges, Submitted: sent, QueuedAt: sent, Delivered: "typed", DeliveredAt: sent.Add(time.Hour)}); !slices.Equal(got,
		[]string{"round-sent: Review round 3 sent (changes, 0 comments)", "round-delivered: Review round 3 delivered: typed into its session"}) {
		t.Errorf("delivered later: %q", got)
	}
	if got := texts(reviewRound{N: 4, Verdict: verdictApproved, Submitted: sent, Delivered: "typed", DeliveredAt: sent}); !slices.Equal(got,
		[]string{"round-sent: Review round 4 sent (approved); typed into its session"}) {
		t.Errorf("an approval: %q", got)
	}
}

// The median of an even count is the mean of the middle two, of an odd count the middle one.
func TestTodayCycleDays(t *testing.T) {
	loc := todayLoc(t)
	f := todayFacts{now: todayNow.In(loc), start: 8 * time.Hour}
	done := "2026-10-15"
	for _, started := range []string{"2026-10-14", "2026-10-12", "2026-10-05", "2026-10-16"} {
		f.tickets = append(f.tickets, ledgerTicket{Key: "K-" + started[8:], Status: todayDone, Started: started, Completed: &done})
	}
	if c := todayStatsOf(f, "2026-10-19").CycleDays; c.N != 3 || c.Median != 3 || c.WindowDays != 28 {
		t.Errorf("odd: %+v", c)
	}
	f.tickets = f.tickets[:2]
	if c := todayStatsOf(f, "2026-10-19").CycleDays; c.N != 2 || c.Median != 2 {
		t.Errorf("even: %+v", c)
	}
}

// Shipped counts a ticket merged or done on the ledger, and one only the archive holds when it merged
// a PR: a ticket archived after research never shipped, in the count or the cycle time, as the
// history counts it.
func TestTodayShippedLeavesOutTheResearchArchived(t *testing.T) {
	loc := todayLoc(t)
	day := "2026-10-19"
	merged := map[string]ledgerRepo{"app": {PR: "https://github.com/example/app/pull/7", State: todayPRMerged}}
	f := todayFacts{now: todayNow.In(loc), start: 8 * time.Hour,
		tickets: []ledgerTicket{{Key: "nt-notes", Status: todayDone, Started: "2026-10-18", Completed: &day}},
		archived: []ledgerTicket{{Key: "DEMO-1020", Status: todayDone, Started: "2026-10-19", Completed: &day},
			{Key: "DEMO-1017", Status: todayDone, Started: "2026-10-15", Completed: &day, Repos: merged}}}
	s := todayStatsOf(f, day)
	if !slices.Equal(s.Shipped.Keys, []string{"DEMO-1017", "nt-notes"}) || s.Shipped.N != 2 || s.CycleDays.N != 2 || s.CycleDays.Median != 2.5 {
		t.Errorf("shipped %+v, cycle %+v; want DEMO-1017 and nt-notes, two spans", s.Shipped, s.CycleDays)
	}
	if got := slices.Sorted(maps.Keys(todayShippedOf(f))); !slices.Equal(got, []string{"DEMO-1017", "nt-notes"}) {
		t.Errorf("todayShippedOf %v", got)
	}
}

// A key archived twice, back to To Do first and finished after it started again, counts as its last
// record says, whatever order the archive's files list in: <KEY>.<stamp>.json sorts before <KEY>.json.
func TestTodayArchivedTwice(t *testing.T) {
	loc := todayLoc(t)
	done := "2026-10-17"
	finished := ledgerTicket{Key: "DEMO-1", Status: todayDone, Started: "2026-10-14", Completed: &done, Updated: "2026-10-17T15:00:00Z",
		Repos: map[string]ledgerRepo{"app": {PR: "https://github.com/example/app/pull/7", State: todayPRMerged}}}
	backToDo := ledgerTicket{Key: "DEMO-1", Status: statusImplementing, Started: "2026-10-01", Updated: "2026-10-09T12:00:00Z"}
	for _, archived := range [][]ledgerTicket{{finished, backToDo}, {backToDo, finished}} {
		f := todayFacts{now: todayNow.In(loc), start: 8 * time.Hour, archived: archived}
		if got := todayTicketsByKey(f)["DEMO-1"]; got.Status != todayDone {
			t.Errorf("the %s record read first: DEMO-1 counts as %s", archived[0].Status, got.Status)
		}
		if s := todayStatsOf(f, "2026-10-19"); s.Shipped.N != 1 || s.CycleDays.N != 1 || s.CycleDays.Median != 3 {
			t.Errorf("the %s record read first: shipped %+v, cycle %+v", archived[0].Status, s.Shipped, s.CycleDays)
		}
	}
}

// Back to To Do's line of a ticket is its event; the watcher's archived line of the archive it made,
// near it, is not another, while an archive on its own is one.
func TestTodayBackToDo(t *testing.T) {
	at := time.Date(2026, 10, 19, 14, 0, 0, 0, time.UTC)
	line := func(key, to string, after time.Duration) todayLine {
		return todayLine{At: at.Add(after), Kind: todayLineTicket, Key: key, To: to}
	}
	lines := []todayLine{line("DEMO-1", todayTicketArchived, -time.Second), line("DEMO-1", todayTicketToDo, 0), line("DEMO-2", todayTicketToDo, 0),
		line("DEMO-2", todayTicketArchived, 30*time.Second), line("DEMO-3", todayTicketArchived, 0), line("DEMO-2", todayTicketArchived, 3*time.Hour)}
	paired := todayBackToDo(lines)
	var got []bool
	for _, l := range lines {
		got = append(got, paired(l))
	}
	if want := []bool{true, false, false, true, false, false}; !slices.Equal(got, want) {
		t.Errorf("paired %v, want %v: an archived line just before or after its ticket's, not one of another ticket or hours later", got, want)
	}
}

// The recap tells of a ticket taken back to To Do once, by Back to To Do's own line, and not again
// by the archived line the watcher wrote of its archive; an archive on its own stays an event.
func TestTodayRecapBackToDo(t *testing.T) {
	loc := todayLoc(t)
	at := todayNow.Add(-time.Hour)
	line := func(key, to string, after time.Duration) todayLine {
		return todayLine{At: at.Add(after), Kind: todayLineTicket, Key: key, To: to}
	}
	f := todayFacts{now: todayNow.In(loc), start: 8 * time.Hour, env: "dev", todo: "To Do", lines: []todayLine{line("DEMO-1", todayTicketToDo, 0),
		line("DEMO-1", todayTicketArchived, 30*time.Second), line("DEMO-2", todayTicketArchived, time.Minute)}}
	today := dayKeyOf(f.now, f.start)
	recap := todayRecapOf(f, dayStartOf(today, f.start, loc), f.now, []string{today}, today, at)
	got := map[string][]string{}
	for _, g := range recap.Groups {
		for _, e := range g.Events {
			got[g.Key] = append(got[g.Key], e.Text)
		}
	}
	if want := map[string][]string{"DEMO-1": {"Back to To Do"}, "DEMO-2": {"Archived"}}; !reflect.DeepEqual(got, want) {
		t.Errorf("recap events %q, want %q", got, want)
	}
}

// The recap tells of a dev lock the user revoked once, by the revoke's own line, and not again by the
// released line the watcher wrote on seeing the lock go; a release on its own, or one of another lock
// later, stays an event, and so does the holder the lock went to.
func TestTodayRecapRevoke(t *testing.T) {
	loc := todayLoc(t)
	at := todayNow.Add(-time.Hour)
	line := func(key, to string, after time.Duration) todayLine {
		return todayLine{At: at.Add(after), Kind: todayLineLock, Key: key, To: to}
	}
	f := todayFacts{now: todayNow.In(loc), start: 8 * time.Hour, env: "dev", todo: "To Do", lines: []todayLine{line("DEMO-1", todayLockRevoked, 0),
		line("DEMO-1", todayLockReleased, 20*time.Second), line("DEMO-2", "granted", 20*time.Second), line("DEMO-3", todayLockReleased, 21*time.Second),
		line("DEMO-1", todayLockReleased, 30*time.Minute)}}
	today := dayKeyOf(f.now, f.start)
	recap := todayRecapOf(f, dayStartOf(today, f.start, loc), f.now, []string{today}, today, at)
	got := map[string][]string{}
	for _, g := range recap.Groups {
		for _, e := range g.Events {
			got[g.Key] = append(got[g.Key], e.Text)
		}
	}
	want := map[string][]string{"DEMO-1": {"dev lock revoked", "dev lock released"}, "DEMO-2": {"dev lock granted"}, "DEMO-3": {"dev lock released"}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("recap events %q, want %q", got, want)
	}
}

// todayLockClock is a journal line of the dev lock (lock) or its queue (queue) at a wall-clock time,
// "2006-01-02 15:04", in loc.
func todayLockClock(t *testing.T, loc *time.Location) func(at, kind, key, to string) todayLine {
	return func(at, kind, key, to string) todayLine {
		t.Helper()
		return todayLine{At: todayLocal(t, loc, at), Kind: kind, Key: key, To: to}
	}
}

// todaySpanAt is a span of the dev lock's day, its times wall-clock times in loc.
func todaySpanAt(t *testing.T, loc *time.Location, key, from, to, end string) todayLockSpan {
	t.Helper()
	return todayLockSpan{Key: key, From: rfc3339(todayLocal(t, loc, from)), To: rfc3339(todayLocal(t, loc, to)), End: end}
}

// The holds of the dev lock in today's window, from its lock lines: a take or a grant opens one,
// another key's take hands it over, its release, expiry or revoke ends it, and one still open runs
// to now. A release the watcher wrote of a revoke ends it as revoked. One open at the window's start
// begins there; one ended before it, or taken more than a day before it and never let go, is none.
func TestTodayLockDayHolds(t *testing.T) {
	loc := todayLoc(t)
	line, span := todayLockClock(t, loc), func(key, from, to, end string) todayLockSpan {
		return todaySpanAt(t, loc, key, "2026-10-20 "+from, "2026-10-20 "+to, end)
	}
	lock := func(at, key, to string) todayLine { return line("2026-10-20 "+at, todayLineLock, key, to) }
	// after a gap: the watcher's baseline of its first look, a lock line it wrote then, a line of
	// another kind written as it happened, and a hold that ended while it did not watch
	gap := func(at string) todayLine {
		return todayLine{At: todayLocal(t, loc, at), Kind: todayLineBaseline, Approx: true}
	}
	late := func(at, key, to string) todayLine { l := line(at, todayLineLock, key, to); l.Approx = true; return l }
	seen := func(at string) todayLine { return line(at, todayLineStatus, "X-9", todayTicketAdded) }
	cut := func(s todayLockSpan) todayLockSpan { s.Approx = true; return s }
	from, now := todayLocal(t, loc, "2026-10-20 08:00"), todayLocal(t, loc, "2026-10-20 18:00")
	for _, tc := range []struct {
		name  string
		lines []todayLine
		want  []todayLockSpan
	}{
		{"a release", []todayLine{lock("10:00", "A-1", "taken"), lock("10:30", "A-1", "released")},
			[]todayLockSpan{span("A-1", "10:00", "10:30", "released")}},
		{"an expiry", []todayLine{lock("10:00", "A-1", "taken"), lock("12:00", "A-1", "expired")},
			[]todayLockSpan{span("A-1", "10:00", "12:00", "expired")}},
		{"a handover", []todayLine{lock("10:00", "A-1", "taken"), lock("10:40", "B-2", "taken"), lock("11:00", "B-2", "released")},
			[]todayLockSpan{span("A-1", "10:00", "10:40", todayHoldHandover), span("B-2", "10:40", "11:00", "released")}},
		{"granted, then taken up", []todayLine{lock("10:00", "B-2", "granted"), lock("10:02", "B-2", "taken"), lock("10:30", "B-2", "released")},
			[]todayLockSpan{span("B-2", "10:00", "10:30", "released")}},
		{"granted, not taken up in time, passed on", []todayLine{lock("10:00", "B-2", "granted"), lock("10:15", "B-2", "expired"),
			lock("10:16", "B-2", "lapsed"), lock("10:16", "C-3", "granted"), lock("10:17", "C-3", "taken"), lock("10:40", "C-3", "released")},
			[]todayLockSpan{span("B-2", "10:00", "10:15", todayLockLapsed), span("C-3", "10:16", "10:40", "released")}},
		{"granted, lapsed and let go free before it was read as run out", []todayLine{lock("10:00", "B-2", "granted"), lock("10:20", "B-2", "lapsed")},
			[]todayLockSpan{span("B-2", "10:00", "10:20", todayLockLapsed)}},
		{"taken up, then run out: a lapse after it ends nothing taken up", []todayLine{lock("10:00", "B-2", "granted"), lock("10:01", "B-2", "taken"),
			lock("10:30", "B-2", "expired"), lock("10:31", "B-2", "lapsed")},
			[]todayLockSpan{span("B-2", "10:00", "10:30", "expired")}},
		{"revoked", []todayLine{lock("10:00", "A-1", "taken"), lock("10:20", "A-1", "revoked"), lock("10:21", "A-1", "released")},
			[]todayLockSpan{span("A-1", "10:00", "10:20", "revoked")}},
		{"revoked to a waiter, the watcher's release first", []todayLine{lock("10:00", "A-1", "taken"), lock("10:20", "A-1", "released"),
			lock("10:20", "B-2", "granted"), lock("10:21", "A-1", "revoked")},
			[]todayLockSpan{span("A-1", "10:00", "10:20", "revoked"), span("B-2", "10:20", "18:00", todayHoldHeld)}},
		{"open at the window's start", []todayLine{lock("06:00", "A-1", "taken"), lock("09:00", "A-1", "released")},
			[]todayLockSpan{span("A-1", "08:00", "09:00", "released")}},
		{"open now", []todayLine{lock("17:00", "A-1", "taken"), lock("17:10", "B-2", "released")},
			[]todayLockSpan{span("A-1", "17:00", "18:00", todayHoldHeld)}},
		{"ended before the window", []todayLine{lock("06:00", "A-1", "taken"), lock("07:00", "A-1", "released")}, []todayLockSpan{}},
		{"taken over a day before the window", []todayLine{line("2026-10-19 07:00", todayLineLock, "A-1", "taken")}, []todayLockSpan{}},
		{"released while Workbench was off overnight", []todayLine{line("2026-10-19 16:00", todayLineLock, "A-1", "taken"), seen("2026-10-19 16:20"),
			gap("2026-10-20 09:00"), late("2026-10-20 09:00", "A-1", "released")}, []todayLockSpan{}},
		{"released while Workbench was off this morning", []todayLine{lock("07:00", "A-1", "taken"), seen("2026-10-20 08:15"), gap("2026-10-20 09:00"),
			late("2026-10-20 09:00", "A-1", "released")}, []todayLockSpan{cut(span("A-1", "08:00", "08:15", "released"))}},
		{"an expiry after a gap keeps the ledger's time", []todayLine{lock("10:00", "A-1", "taken"), seen("2026-10-20 10:05"), gap("2026-10-20 12:00"),
			late("2026-10-20 11:00", "A-1", "expired")}, []todayLockSpan{span("A-1", "10:00", "11:00", "expired")}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := todayLockDayOf(tc.lines, from, now)
			if !reflect.DeepEqual(got.Holds, tc.want) || len(got.Waits) != 0 {
				t.Errorf("holds %+v, waits %+v; want %+v", got.Holds, got.Waits, tc.want)
			}
		})
	}
}

// The waits for the dev lock in today's window, from its queue lines: a join opens one, its ticket
// taking the lock (or being handed it) ends it as got, a removal as removed, and one still open runs
// to now, waiting; oldest first, one open at the window's start beginning there.
func TestTodayLockDayWaits(t *testing.T) {
	loc := todayLoc(t)
	line := todayLockClock(t, loc)
	at := func(clock, kind, key, to string) todayLine { return line("2026-10-20 "+clock, kind, key, to) }
	span := func(key, from, to, end string) todayLockSpan {
		return todaySpanAt(t, loc, key, "2026-10-20 "+from, "2026-10-20 "+to, end)
	}
	lines := []todayLine{
		at("07:00", todayLineQueue, "E-5", "joined"), at("08:30", todayLineLock, "E-5", "taken"), at("08:50", todayLineLock, "E-5", "released"),
		at("09:00", todayLineQueue, "B-2", "joined"), at("09:30", todayLineQueue, "C-3", "joined"), at("09:40", todayLineQueue, "C-3", "moved"),
		at("09:45", todayLineQueue, "C-3", "removed"), at("10:00", todayLineLock, "B-2", "granted"), at("10:05", todayLineLock, "B-2", "taken"),
		at("10:30", todayLineLock, "B-2", "released"), at("17:30", todayLineQueue, "D-4", "joined"),
	}
	got := todayLockDayOf(lines, todayLocal(t, loc, "2026-10-20 08:00"), todayLocal(t, loc, "2026-10-20 18:00"))
	wantWaits := []todayLockSpan{span("E-5", "08:00", "08:30", todayWaitGot), span("B-2", "09:00", "10:00", todayWaitGot),
		span("C-3", "09:30", "09:45", todayWaitRemoved), span("D-4", "17:30", "18:00", todayWaitWaiting)}
	if !reflect.DeepEqual(got.Waits, wantWaits) {
		t.Errorf("waits %+v\nwant %+v", got.Waits, wantWaits)
	}
	wantHolds := []todayLockSpan{span("E-5", "08:30", "08:50", "released"), span("B-2", "10:00", "10:30", "released")}
	if !reflect.DeepEqual(got.Holds, wantHolds) {
		t.Errorf("holds %+v\nwant %+v", got.Holds, wantHolds)
	}

	// a wait the watcher saw end only after a gap lasted at least until the last line before it
	removed := at("13:00", todayLineQueue, "F-6", "removed")
	removed.Approx = true
	lines = []todayLine{at("11:00", todayLineQueue, "F-6", "joined"), at("11:40", todayLineStatus, "X-9", "research"), {At: removed.At, Kind: todayLineBaseline, Approx: true}, removed}
	cut := span("F-6", "11:00", "11:40", todayWaitRemoved)
	cut.Approx = true
	if got := todayLockDayOf(lines, todayLocal(t, loc, "2026-10-20 08:00"), todayLocal(t, loc, "2026-10-20 18:00")); !reflect.DeepEqual(got.Waits, []todayLockSpan{cut}) {
		t.Errorf("a wait ended in a gap: %+v", got.Waits)
	}
}

// A ticket started when the journal first saw it come: its line adding it to the ledger, or its
// first status line from none, whichever came first, as the watcher dates the status by the ledger's
// own stamp; a ticket started again later keeps its first start, and one started before the journal
// began has none.
func TestTodayStartedAt(t *testing.T) {
	at := time.Date(2026, 10, 20, 14, 0, 0, 0, time.UTC)
	line := func(after time.Duration, kind, key, from, to string) todayLine {
		return todayLine{At: at.Add(after), Kind: kind, Key: key, From: from, To: to}
	}
	got := todayStartedAt([]todayLine{
		line(0, todayLineStatus, "OLD-1", "research", "implementing"),
		line(time.Minute, todayLineTicket, "ADD-1", "", todayTicketAdded),
		line(2*time.Minute, todayLineStatus, "FIRST-2", "", "research"),
		line(3*time.Minute, todayLineTicket, "BOTH-3", "", todayTicketAdded),
		line(3*time.Minute-24*time.Second, todayLineStatus, "BOTH-3", "", "research"),
		line(time.Hour, todayLineTicket, "ADD-1", "", todayTicketAdded),
		line(time.Hour, todayLineTicket, "TRK-4", "", "tracked"),
		line(time.Hour, todayLineNext, "NXT-5", "", "read the docs"),
	})
	want := map[string]string{"ADD-1": "2026-10-20T14:01:00Z", "FIRST-2": "2026-10-20T14:02:00Z", "BOTH-3": "2026-10-20T14:02:36Z"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("startedAt %v, want %v", got, want)
	}
}

// A ticket the watcher first saw on its look after a gap started at some time while Workbench was not
// watching: the journal gives it no start (the page then reads the ledger's day), whatever exact line
// came after; a first start seen as it happened stays, an approx line after it aside.
func TestTodayStartedAtAfterAGap(t *testing.T) {
	at := time.Date(2026, 10, 19, 13, 0, 0, 0, time.UTC)
	line := func(after time.Duration, kind, key, from, to string, approx bool) todayLine {
		return todayLine{At: at.Add(after), Kind: kind, Key: key, From: from, To: to, Approx: approx}
	}
	got := todayStartedAt([]todayLine{
		line(0, todayLineBaseline, "", "", "", true),
		line(0, todayLineTicket, "GAP-1", "", todayTicketAdded, true),
		line(-14*time.Hour, todayLineStatus, "GAP-1", "", "research", true),
		line(time.Hour, todayLineTicket, "GAP-1", "", todayTicketAdded, false),
		line(2*time.Hour, todayLineStatus, "SEEN-2", "", "research", false),
		line(26*time.Hour, todayLineTicket, "SEEN-2", "", todayTicketAdded, true),
	})
	if want := map[string]string{"SEEN-2": "2026-10-19T15:00:00Z"}; !reflect.DeepEqual(got, want) {
		t.Errorf("startedAt %v, want %v", got, want)
	}
}

// A ticket's status age is its latest move to its status, whatever the status: in progress, merged,
// parked or done; none while the journal saw no move to it.
func TestTodayStatusSinceOfEveryStatus(t *testing.T) {
	at := time.Date(2026, 10, 20, 14, 0, 0, 0, time.UTC)
	move := func(after time.Duration, key, from, to string) todayLine {
		return todayLine{At: at.Add(after), Kind: todayLineStatus, Key: key, From: from, To: to}
	}
	f := todayFacts{lines: []todayLine{move(0, "M-1", "in-review", "merged"), move(time.Hour, "P-2", "research", "parked"), move(2*time.Hour, "D-3", "merged", "done"),
		move(-time.Hour, "R-4", "", "research"), move(3*time.Hour, "R-4", "research", "implementing")},
		tickets: []ledgerTicket{{Key: "M-1", Status: todayMerged}, {Key: "P-2", Status: "parked"}, {Key: "D-3", Status: todayDone}, {Key: "R-4", Status: "research"}, {Key: "Q-5", Status: "done"}}}
	want := map[string]todayStatusSince{"M-1": {Status: todayMerged, Since: "2026-10-20T14:00:00Z"}, "P-2": {Status: "parked", Since: "2026-10-20T15:00:00Z"},
		"D-3": {Status: todayDone, Since: "2026-10-20T16:00:00Z"}, "R-4": {Status: "research", Since: "2026-10-20T13:00:00Z"}}
	if got := todayStatusSinceOf(f); !reflect.DeepEqual(got, want) {
		t.Errorf("statusSince %+v\nwant %+v", got, want)
	}
}

// A line goes to the journal file of its UTC month, appended.
func TestTodayAppendJournal(t *testing.T) {
	dir := t.TempDir()
	at := time.Date(2026, 10, 31, 23, 30, 0, 0, time.UTC)
	for _, when := range []time.Time{at, at.Add(time.Hour), at.Add(2 * time.Hour)} {
		if err := todayAppendJournal(dir, when, map[string]string{"at": rfc3339(when), "kind": "briefing"}); err != nil {
			t.Fatal(err)
		}
	}
	if got := readText(t, filepath.Join(dir, "journal", "2026-10.jsonl")); got != `{"at":"2026-10-31T23:30:00Z","kind":"briefing"}`+"\n" {
		t.Errorf("October: %q", got)
	}
	if got := todayParseJournal([]byte(readText(t, filepath.Join(dir, "journal", "2026-11.jsonl")))); len(got) != 2 || got[1].At != at.Add(2*time.Hour) {
		t.Errorf("November: %+v", got)
	}
}

// The journal is read month by month: a ticket's status age may come from a month long gone, and
// the journal began with its first line. Of a month before the windows only the status moves and
// its first line's time are kept.
func TestTodayJournalMonths(t *testing.T) {
	e := newTodayEnv(t)
	journal := filepath.Join(e.dir, "cfg", "journal")
	old := filepath.Join(journal, "2026-08.jsonl")
	writeFile(t, old, `{"at":"2026-08-01T12:00:00Z","kind":"baseline"}
{"at":"2026-08-09T12:00:00Z","kind":"ticket","key":"PROJ-1016","to":"added"}
{"at":"2026-08-10T12:00:00Z","kind":"status","key":"PROJ-1021","from":"parked","to":"research","approx":true}
{"at":"2026-08-10T12:00:00Z","kind":"next","key":"PROJ-1021","to":"read the docs"}
not json
`)
	v := e.d.view()
	if v.Journal.Since != "2026-08-01T12:00:00Z" {
		t.Errorf("the journal began %s", v.Journal.Since)
	}
	if got := v.StatusSince["PROJ-1021"]; got != (todayStatusSince{Status: "research", Since: "2026-08-10T12:00:00Z", Approx: true}) {
		t.Errorf("PROJ-1021's status age %+v", got)
	}
	if got := e.d.journal[old]; got.whole || len(got.lines) != 2 || got.lines[0].At != parseRFC3339("2026-08-01T12:00:00Z") || got.lines[1].Kind != todayLineStatus {
		t.Errorf("the old month keeps %+v", got)
	}
	if got := e.d.journal[filepath.Join(journal, "2026-10.jsonl")]; !got.whole || len(got.lines) != 14 {
		t.Errorf("this month keeps %d lines, whole %v", len(got.lines), got.whole)
	}
	// a ledger close-out the journal recorded since is not rebuilt
	if groups := v.Recap.Yesterday.Groups; slices.ContainsFunc(groups, func(g todayGroup) bool { return g.Kind == todayGroupCloseout }) {
		t.Errorf("a close-out from before the journal began was rebuilt: %+v", groups)
	}
	// a file gone is forgotten
	if err := os.Remove(old); err != nil {
		t.Fatal(err)
	}
	e.d.now = func() time.Time { return todayNow.Add(todayCacheFor) }
	if v := e.d.view(); v.Journal.Since != "2026-10-19T06:40:11Z" || len(e.d.journal) != 1 {
		t.Errorf("after the old month went: since %s, %d files kept", v.Journal.Since, len(e.d.journal))
	}
}

// Without a dev env the digest tells of none of its deploys and locks, its lock's day empty; without
// GitHub it reads no inbox.
func TestTodayWithoutADevEnvOrGitHub(t *testing.T) {
	e := newTodayEnv(t)
	e.cfg.DevEnv = &devEnvConfig{}
	e.cfg.tools = &toolsFound{twg: true}
	v := e.d.view()
	if len(v.LockDay.Holds) != 0 || len(v.LockDay.Waits) != 0 || v.LockDay.Holds == nil || v.LockDay.Waits == nil {
		t.Errorf("the lock's day %+v", v.LockDay)
	}
	for _, recap := range []todayRecap{v.Recap.Yesterday, v.Recap.Today} {
		for _, g := range recap.Groups {
			for _, ev := range g.Events {
				if ev.Kind == todayEventDeploy || ev.Kind == todayEventLock {
					t.Errorf("an event of the dev env: %+v", ev)
				}
			}
		}
	}
	if v.Sources.Inbox != "" {
		t.Errorf("the inbox read without GitHub: %q", v.Sources.Inbox)
	}
}
