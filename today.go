//go:build darwin || linux

package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The day digest behind the Today page, GET /api/today: the user's logical day, which begins at
// day_start, 08:00 unless set (a time before it belongs to the day before), its windows (today so
// far, and yesterday: the last workday with activity within todayLookback days, with the
// weekend days worked since named as extras), a recap of each, how long each ticket has had its
// status, and stats over the last todayStatsDays days. It reads what Workbench and the
// ticket ledger keep: the journal (journal.go), the ledger and its archive, the review rounds
// (reviews.go), the task lists (tasks.go), the prompts of Claude's history.jsonl (counted: only each
// line's project, conversation and time are decoded, never its text), the mtimes of the plans in
// the ticket spaces' docs folders and docs_dir (ticketdocs.go), and the days the GitHub inbox saw activity
// on (inbox.go's inbox.json). It never runs gh, twg or a dashboard build, and keeps its answer
// todayCacheFor. Times are the server's zone; the answer gives them as RFC 3339 in UTC, with the
// zone's name and offset.
//   - GET /api/today answers {day, now, dayStart, zone, utcOffset, label, nextDayAt, windows: {today:
//     {from, to, label}, yesterday: {from, to, day, label, extra, skipped, basis}}, recap: {yesterday,
//     today}, statusSince, startedAt, lockDay: {holds, waits}, stats, journal: {since}, sources,
//     generatedAt}. A recap is {groups, totals}: ticket groups {kind, key, title, onBoard, events,
//     prompts, sessions}, a closeout group {kind, events}, a tasks group {kind, days: [{day, done,
//     total}]} and no-ticket groups {kind, project, prompts, sessions}; an event is {at, kind, key,
//     text, url, approx, source}. startedAt is when each ticket started as the journal saw it (not
//     one it saw only after a gap), and lockDay the dev env's lock's holds and the waits for it in
//     today's window, each {key, from, to, end, approx}: approx where the span ended while Workbench
//     was not watching, its end then the last time the journal knew of; none without a dev env. A
//     source that could not be read is left out, sources saying why.
//   - POST /api/today/settings {day_start} changes day_start while Workbench runs: "HH:MM" from
//     00:00 to 11:59, or "" for the default, checked as loading the config checks it (400 saying
//     why for another value). A start later than the time now would take today back to the day
//     before, whose task list can no longer change once a newer day has one (tasks.go): that is
//     refused until the start comes, 409 naming the latest start that keeps today. It writes
//     day_start into the config file, the file's other keys as they are there, and answers
//     {day_start}, the default filled in; the next GET /api/today makes its digest anew, of the day
//     that starts then.
//
// Each day's start is its date at day_start on the wall clock, so a day across a change of daylight
// saving time lasts 23 or 25 hours.

const (
	todayCacheFor      = 10 * time.Second // how long an answer is kept
	todayLookback      = 14               // days back yesterday may lie
	todayStatsDays     = 7                // the days of the stats, today the last
	todayCycleDays     = 28               // the days back the cycle time looks over
	todayDocsPerTicket = 5                // the plans of a ticket a window lists, the newest
	todayHistoryChunk  = 64 << 10         // history.jsonl is read back this much at a time
	todayMaxNext       = 120              // characters of a next step in an event's text
	todayDeliveredWith = time.Minute      // a round delivered within this of its sending is told with it
	todayLockLookback  = 24 * time.Hour   // the lock's lines are walked from this long before today's window
)

// The bases of yesterday's window: the last workday with activity, or with none in todayLookback
// days the last workday.
const (
	todayBasisActivity = "activity"
	todayBasisCalendar = "calendar"
)

// The kinds of a recap's groups.
const (
	todayGroupTicket   = "ticket"
	todayGroupCloseout = "closeout"
	todayGroupTasks    = "tasks"
	todayGroupNoTicket = "no-ticket"
)

// The kinds of a recap's events.
const (
	todayEventStatus         = "status"
	todayEventNext           = "next"
	todayEventPROpened       = "pr-opened"
	todayEventPRMerged       = "pr-merged"
	todayEventPRClosed       = "pr-closed"
	todayEventCI             = "ci"
	todayEventDeploy         = "deploy"
	todayEventLock           = "lock"
	todayEventJira           = "jira"
	todayEventRoundSent      = "round-sent"
	todayEventRoundDelivered = "round-delivered"
	todayEventDoc            = "doc"
	todayEventAdded          = "added"
	todayEventArchived       = "archived"
	todayEventStarted        = "started"
	todayEventCloseout       = "closeout"
)

// Where an event comes from.
const (
	todaySourceJournal = "journal"
	todaySourceLedger  = "ledger"
	todaySourceReviews = "reviews"
	todaySourceDocs    = "docs"
)

// The kinds of the journal's lines (journal.go writes them, the briefing's agent.go) the digest
// tells apart, and the values of their to it reads.
const (
	todayLineBaseline = "baseline"
	todayLineStatus   = "status"
	todayLineNext     = "next"
	todayLinePR       = "pr"
	todayLineCI       = "ci"
	todayLineDeploy   = "deploy"
	todayLineLock     = "lock"
	todayLineQueue    = "queue" // the dev env's lock's
	todayLineJira     = "jira"
	todayLineTicket   = "ticket"
	todayLineTask     = "task"
	todayLineBriefing = "briefing"

	todayTicketAdded    = "added"
	todayTicketArchived = "archived"
	todayTicketRemoved  = "removed"
	todayTicketToDo     = "todo" // taken back to To Do (tickettodo.go)
	todayTaskCarried    = "carried"
	todayLockTaken      = "taken"
	todayLockGranted    = "granted" // handed to the first waiter, whose session has not taken it up yet
	todayLockExpired    = "expired"
	todayLockReleased   = "released"
	todayLockRevoked    = "revoked" // the user took the lock (devenv.go)
	todayLockLapsed     = "lapsed"  // a hand-over its waiter's session did not take up in time, passed on
	todayQueueJoined    = "joined"
	todayQueueRemoved   = "removed" // gone from the queue without the lock
)

// How a hold of the dev env's lock ended, beside the lock lines' released, expired and revoked, and
// how a wait for it did.
const (
	todayHoldHandover = "handover" // another ticket took the lock
	todayHoldHeld     = "held"     // it holds the lock still
	todayWaitGot      = "got"      // its ticket took the lock
	todayWaitRemoved  = "removed"  // it left the queue without the lock
	todayWaitWaiting  = "waiting"  // it waits still
)

// The states of a pull request, as the ledger and the journal name them.
const (
	todayPROpen   = "OPEN"
	todayPRMerged = "MERGED"
	todayPRClosed = "CLOSED"
)

// The ledger statuses of finished tickets.
const (
	todayMerged = "merged"
	todayDone   = "done"
)

// todayToDoPair is how far apart Back to To Do's ticket line and the watcher's archived line of the
// same ticket can be, the watcher writing the latter on its next look at the ledger.
const todayToDoPair = 10 * time.Minute

// todayRevokePair is how far apart the revoke route's lock line and the watcher's released line of
// the same lock can be: the watcher dates a release at the hand-over, or at the look that saw it.
const todayRevokePair = 2 * journalEvery

// todayStatusWords are the ledger statuses an event's text says otherwise than the ledger does.
var todayStatusWords = map[string]string{"awaiting-review": "awaiting review", "pr-open": "PR open", "in-review": "in review"}

// todayDelivery says how a review round's prompt reached the agent, by its delivered mode.
var todayDelivery = map[string]string{"typed": "typed into its session", "resumed": "its session resumed", "started": "a session started"}

func init() {
	routeRegistrars = append(routeRegistrars, registerToday)
}

// registerToday adds GET /api/today, GET /api/today/history (history.go) and POST
// /api/today/settings where terminals are allowed, as the Today page's other routes: the digest tells
// what the terminals' sessions did, and the history reads GitHub through the login shell, as the
// inbox does.
func registerToday(s *server, mux *http.ServeMux) {
	if !s.terminalsAllowed() {
		return
	}
	d := newTodayDigester(s)
	historyBySrv.Store(s, d.github)
	mux.HandleFunc("GET /api/today", d.handle)
	mux.HandleFunc("GET /api/today/history", d.handleHistory)
	mux.HandleFunc("POST /api/today/settings", d.handleSettings)
}

// historyOpsOf is GitHub's part of the server's history, nil where Today does not answer.
func historyOpsOf(s *server) *historyOps {
	if h, ok := historyBySrv.Load(s); ok {
		if h, ok := h.(*historyOps); ok {
			return h
		}
	}
	return nil
}

// ---- the answer

// todayView is GET /api/today's answer.
type todayView struct {
	Day         string                      `json:"day"` // the logical day of now
	Now         string                      `json:"now"`
	DayStart    string                      `json:"dayStart"` // day_start, HH:MM
	Zone        string                      `json:"zone"`
	UTCOffset   string                      `json:"utcOffset"`
	Label       string                      `json:"label"`     // the day as the page heads it: Monday, October 19
	NextDayAt   string                      `json:"nextDayAt"` // when the next logical day begins
	Windows     todayWindowSet              `json:"windows"`
	Recap       todayRecaps                 `json:"recap"`
	StatusSince map[string]todayStatusSince `json:"statusSince"`
	StartedAt   map[string]string           `json:"startedAt"` // when each ticket started, as the journal saw it as it happened
	LockDay     todayLockDay                `json:"lockDay"`   // today's holds of the dev env's lock and the waits for it
	Stats       todayStats                  `json:"stats"`
	Journal     todayJournalStart           `json:"journal"`
	Sources     todaySources                `json:"sources"`
	GeneratedAt string                      `json:"generatedAt"`
}

// todayWindowSet are a day's windows as the answer gives them.
type todayWindowSet struct {
	Today     todayWindowView    `json:"today"`
	Yesterday todayYesterdayView `json:"yesterday"`
}

type todayWindowView struct {
	From  string `json:"from"`
	To    string `json:"to"`
	Label string `json:"label"`
}

// todayYesterdayView is yesterday's window: from the start of the last workday with activity (day,
// named by label) to the start of today, the active days between named as extras, the quiet
// weekdays between as skipped, and basis, which says whether activity found it.
type todayYesterdayView struct {
	From    string   `json:"from"`
	To      string   `json:"to"`
	Day     string   `json:"day"`
	Label   string   `json:"label"`
	Extra   []string `json:"extra"`
	Skipped []string `json:"skipped"`
	Basis   string   `json:"basis"`
}

type todayRecaps struct {
	Yesterday todayRecap `json:"yesterday"`
	Today     todayRecap `json:"today"`
}

// todayRecap is what happened in a window, in groups, and the window's totals.
type todayRecap struct {
	Groups []todayGroup `json:"groups"`
	Totals todayTotals  `json:"totals"`
}

// todayGroup is a group of a recap: a ticket's events, prompts and conversations; the close-outs;
// the task lists of the window's days; or the prompts of a directory of no ticket. MarshalJSON
// gives each kind its own fields.
type todayGroup struct {
	Kind     string
	Key      string
	Title    string
	OnBoard  bool
	Events   []todayEvent
	Prompts  int
	Sessions int
	Days     []todayTaskDay
	Project  string
	latest   time.Time // the newest event, which orders the ticket groups
}

// MarshalJSON writes the fields of the group's kind, each of them always.
func (g todayGroup) MarshalJSON() ([]byte, error) {
	events := orEmpty(g.Events)
	switch g.Kind {
	case todayGroupTicket:
		return json.Marshal(struct {
			Kind     string       `json:"kind"`
			Key      string       `json:"key"`
			Title    string       `json:"title"`
			OnBoard  bool         `json:"onBoard"`
			Events   []todayEvent `json:"events"`
			Prompts  int          `json:"prompts"`
			Sessions int          `json:"sessions"`
		}{g.Kind, g.Key, g.Title, g.OnBoard, events, g.Prompts, g.Sessions})
	case todayGroupCloseout:
		return json.Marshal(struct {
			Kind   string       `json:"kind"`
			Events []todayEvent `json:"events"`
		}{g.Kind, events})
	case todayGroupTasks:
		return json.Marshal(struct {
			Kind string         `json:"kind"`
			Days []todayTaskDay `json:"days"`
		}{g.Kind, orEmpty(g.Days)})
	}
	return json.Marshal(struct {
		Kind     string `json:"kind"`
		Project  string `json:"project"`
		Prompts  int    `json:"prompts"`
		Sessions int    `json:"sessions"`
	}{g.Kind, g.Project, g.Prompts, g.Sessions})
}

// todayEvent is an event of a recap, worded by the server as the page and the agent show it.
// approx marks one rebuilt from what files say now rather than recorded as it happened.
type todayEvent struct {
	At     string `json:"at"`
	Kind   string `json:"kind"`
	Key    string `json:"key"`
	Text   string `json:"text"`
	URL    string `json:"url"`
	Approx bool   `json:"approx"`
	Source string `json:"source"`
	at     time.Time
}

// todayTaskDay is how much of a day's task list got done.
type todayTaskDay struct {
	Day   string `json:"day"`
	Done  int    `json:"done"`
	Total int    `json:"total"`
}

// todayTotals sum a recap up.
type todayTotals struct {
	Tickets     int `json:"tickets"`
	StatusMoves int `json:"statusMoves"`
	PRsMerged   int `json:"prsMerged"`
	Rounds      int `json:"rounds"`
	ClosedOut   int `json:"closedOut"`
	TasksDone   int `json:"tasksDone"`
	TasksTotal  int `json:"tasksTotal"`
	Prompts     int `json:"prompts"`
	Sessions    int `json:"sessions"`
}

// todayStatusSince is since when a ticket has its status, as the journal recorded it.
type todayStatusSince struct {
	Status string `json:"status"`
	Since  string `json:"since"`
	Approx bool   `json:"approx"`
}

// todayLockDay is the dev env's lock's day: its holds and the waits for it in today's window, each list
// oldest first, a span begun before the window beginning at its start.
type todayLockDay struct {
	Holds []todayLockSpan `json:"holds"`
	Waits []todayLockSpan `json:"waits"`
}

// todayLockSpan is a hold of the dev env's lock, or a wait for it: whose, from when to when, and how it
// ended: a hold released, expired, revoked, handed over, lapsed (handed to it and not taken up in
// time) or held still; a wait got, removed or waiting still. Approx is a span that ended while
// Workbench was not watching: it lasted at least until To.
type todayLockSpan struct {
	Key    string `json:"key"`
	From   string `json:"from"`
	To     string `json:"to"`
	End    string `json:"end"`
	Approx bool   `json:"approx,omitempty"`
}

// todayStats are the last todayStatsDays days in numbers: the prompts of each day, the tickets
// shipped (and in the days before), and the median cycle time over todayCycleDays days.
type todayStats struct {
	Days      []string     `json:"days"`
	Prompts   []int        `json:"prompts"`
	Shipped   todayShipped `json:"shipped"`
	CycleDays todayCycle   `json:"cycleDays"`
}

type todayShipped struct {
	N    int      `json:"n"`
	Prev int      `json:"prev"`
	Keys []string `json:"keys"`
}

type todayCycle struct {
	Median     float64 `json:"median"`
	N          int     `json:"n"`
	WindowDays int     `json:"windowDays"`
}

// todayJournalStart is when the journal began recording: its first line's time, "" before one.
type todayJournalStart struct {
	Since string `json:"since"`
}

// todaySources say, for each source, why it was left out; "" for one read.
type todaySources struct {
	Ledger  string `json:"ledger"`
	Journal string `json:"journal"`
	Reviews string `json:"reviews"`
	Tasks   string `json:"tasks"`
	History string `json:"history"`
	Docs    string `json:"docs"`
	Inbox   string `json:"inbox"`
}

// ---- days and windows

// dayKeyOf is the logical day of t, YYYY-MM-DD: the date of t where t is, the day before while the
// wall clock reads earlier than start, the time the user's days begin.
func dayKeyOf(t time.Time, start time.Duration) string {
	y, m, d := t.Date()
	clock := time.Duration(t.Hour())*time.Hour + time.Duration(t.Minute())*time.Minute + time.Duration(t.Second())*time.Second +
		time.Duration(t.Nanosecond())
	if clock < start {
		d--
	}
	return time.Date(y, m, d, 12, 0, 0, 0, time.UTC).Format(time.DateOnly)
}

// dayStartOf is when a logical day begins in loc: start past midnight of its date on the wall clock,
// never 24 hours after the day before, as daylight saving time makes some days 23 or 25 hours long.
func dayStartOf(day string, start time.Duration, loc *time.Location) time.Time {
	d := dayDate(day)
	return time.Date(d.Year(), d.Month(), d.Day(), int(start/time.Hour), int(start%time.Hour/time.Minute), 0, 0, loc)
}

// dayDate is a day key's date at noon UTC, which calendar sums move by whole days; the zero time for
// a key that does not parse.
func dayDate(day string) time.Time {
	d, err := time.Parse(time.DateOnly, day)
	if err != nil {
		return time.Time{}
	}
	return d.Add(12 * time.Hour)
}

// dayAdd is the day key n calendar days after day (before it for a negative n).
func dayAdd(day string, n int) string {
	return dayDate(day).AddDate(0, 0, n).Format(time.DateOnly)
}

// dayWorkday reports whether a day is Monday to Friday.
func dayWorkday(day string) bool {
	wd := dayDate(day).Weekday()
	return wd != time.Saturday && wd != time.Sunday
}

// dayWindows are the windows of the logical day of now: today, from its start to now, and yesterday,
// from the start of the last workday with activity to the start of today.
type dayWindows struct {
	today         string    // the logical day of now
	todayFrom     time.Time // when it began
	next          time.Time // when the next one begins
	yesterday     string    // the last workday with activity, or the last workday
	yesterdayFrom time.Time
	extra         []string // the short names of the active days between yesterday and today
	skipped       []string // the quiet workdays between them, oldest first
	basis         string
}

// todayWindows finds the windows of the logical day of now, in now's location, its days beginning at
// start: yesterday is the first of the todayLookback days back that is a workday the user was active
// on (active), passing quiet workdays as skipped; with none, the last workday, basis calendar.
func todayWindows(now time.Time, start time.Duration, active func(day string) bool) dayWindows {
	loc := now.Location()
	today := dayKeyOf(now, start)
	w := dayWindows{today: today, todayFrom: dayStartOf(today, start, loc), next: dayStartOf(dayAdd(today, 1), start, loc),
		basis: todayBasisActivity, extra: []string{}, skipped: []string{}}
	for i := 1; i <= todayLookback && w.yesterday == ""; i++ {
		day := dayAdd(today, -i)
		switch {
		case !dayWorkday(day):
		case active(day):
			w.yesterday = day
		default:
			w.skipped = append(w.skipped, day)
		}
	}
	if w.yesterday == "" {
		w.basis, w.skipped = todayBasisCalendar, []string{}
		for i := 1; w.yesterday == ""; i++ {
			if day := dayAdd(today, -i); dayWorkday(day) {
				w.yesterday = day
			}
		}
	}
	slices.Reverse(w.skipped)
	w.yesterdayFrom = dayStartOf(w.yesterday, start, loc)
	for day := dayAdd(w.yesterday, 1); day < today; day = dayAdd(day, 1) {
		if active(day) {
			w.extra = append(w.extra, dayDate(day).Weekday().String()[:3])
		}
	}
	return w
}

// ---- the digester

// todayDigester builds a server's digests and histories, keeping the parses of the files it reads
// between builds, and its last answer of each todayCacheFor.
type todayDigester struct {
	s       *server
	dir     string // the config file's directory, which holds the journal, the reviews and the task lists; "" for none
	history string // Claude's history.jsonl
	inbox   string // inbox.go's inbox.json; "" for a server without a config file, as jira.go caches nothing then
	chunk   int    // history.jsonl is read back this much at a time
	now     func() time.Time
	loc     *time.Location
	github  *historyOps // GitHub's part of the history (history.go)

	mu       sync.Mutex
	tickets  ledger
	archive  fileCache[ledgerTicket]
	journal  map[string]todayJournalFile // by path
	reviews  fileCache[review]
	lists    fileCache[todayTaskList]
	inboxes  fileCache[todayInboxFile]
	prompts  todayPromptCache
	cached   *todayView
	cachedAt time.Time
	histKept historyKept
}

func newTodayDigester(s *server) *todayDigester {
	d := &todayDigester{s: s, history: filepath.Join(filepath.Dir(s.cfg.claudeProjectsDir()), "history.jsonl"), chunk: todayHistoryChunk,
		now: time.Now, loc: time.Local, journal: map[string]todayJournalFile{}}
	d.github = newHistoryOps(s.cfg, func() time.Time { return d.now() })
	if s.cfg.path != "" {
		d.dir = filepath.Dir(s.cfg.path)
		d.inbox = filepath.Join(filepath.Dir(todoCachePath(os.Getenv)), "inbox.json")
	}
	return d
}

func (d *todayDigester) handle(w http.ResponseWriter, r *http.Request) {
	if err := termCrossOrigin.Check(r); err != nil {
		httpErr(w, http.StatusForbidden, err)
		return
	}
	writeJSON(w, d.view())
}

// view is the digest of now, the last one while it is younger than todayCacheFor.
func (d *todayDigester) view() *todayView {
	d.mu.Lock()
	defer d.mu.Unlock()
	now := d.now()
	if age := now.Sub(d.cachedAt); d.cached != nil && age >= 0 && age < todayCacheFor {
		return d.cached
	}
	v := todayDigest(d.facts(now.In(d.loc)))
	d.cached, d.cachedAt = &v, now
	return &v
}

// forget drops the digest and the history kept, so that the next answers are made anew.
func (d *todayDigester) forget() {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.cached, d.histKept = nil, historyKept{}
}

// todaySettingsMaxBody is the most a POST /api/today/settings body holds.
const todaySettingsMaxBody = 4 << 10

// todaySettingsView is POST /api/today/settings's answer: the settings as they stand, the defaults
// filled in.
type todaySettingsView struct {
	DayStart string `json:"day_start"`
}

// handleSettings is POST /api/today/settings: day_start, checked as loading the config checks it and
// against today's task list (checkStart), becomes the server's (saveDayStart), and the digest kept,
// whose days it moves, goes.
func (d *todayDigester) handleSettings(w http.ResponseWriter, r *http.Request) {
	if err := termCrossOrigin.Check(r); err != nil {
		httpErr(w, http.StatusForbidden, err)
		return
	}
	var req struct {
		DayStart *string `json:"day_start"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, todaySettingsMaxBody)).Decode(&req); err != nil {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("bad request: %w", err))
		return
	}
	if req.DayStart == nil {
		httpErr(w, http.StatusBadRequest, errors.New(`name day_start: a time such as "08:00", or "" for the default`))
		return
	}
	start, err := parseDayStart(*req.DayStart)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	if err := d.checkStart(start); err != nil {
		httpErr(w, http.StatusConflict, err)
		return
	}
	if err := d.s.saveDayStart(*req.DayStart); err != nil {
		httpErr(w, http.StatusInternalServerError, fmt.Errorf("cannot save the config: %w", err))
		return
	}
	d.forget()
	saved := d.s.cfg.dayStartText()
	slog.Info("day start changed", "day_start", saved)
	writeJSON(w, todaySettingsView{DayStart: saved})
}

// checkStart says why days may not start at start from now on, nil when they may. A start later
// than the time now takes today back to the day before, and once a newer day than that has a task
// list, the day's list can no longer change (tasks.go's creatable): Today would show it read-only,
// refusing every add, until the start comes. The time now is the latest start that keeps today.
func (d *todayDigester) checkStart(start time.Duration) error {
	ts := taskStoreOf(d.s)
	if ts == nil {
		return nil
	}
	now := d.now().In(d.loc)
	day, newest := dayKeyOf(now, start), ts.newestDay()
	if day >= dayKeyOf(now, d.s.cfg.dayStart()) || day >= newest {
		return nil
	}
	at, weekday := dayClock(start), dayDate(day).Weekday()
	return fmt.Errorf("day_start %s would make today %s again until %s, and %s's task list can no longer change, as %s has one: choose %s or earlier, or save it again from %s",
		at, weekday, at, weekday, dayDate(newest).Weekday(), now.Format("15:04"), at)
}

// todayFacts are what a digest is made of, as the readers found them.
type todayFacts struct {
	now      time.Time     // in the server's zone
	start    time.Duration // day_start
	spaces   string        // spaces_dir: a prompt's directory in <spaces_dir>/<KEY> is the ticket's
	tickets  []ledgerTicket
	archived []ledgerTicket // archive/'s
	lines    []todayLine    // the journal's
	rounds   []todayRound
	lists    map[string]todayTaskList // the task lists by day
	prompts  []todayPrompt            // oldest first
	docs     []todayDoc
	activity []time.Time // when the inbox's PRs moved
	sources  todaySources
	env      string // the dev env's name, whose deploys and lock the journal tells of; "" for none
	todo     string // the To Do lane's name
}

// facts reads what the digest of now needs: everything back to the start of the first day yesterday
// may be. The caller holds d.mu.
func (d *todayDigester) facts(now time.Time) todayFacts {
	cfg := d.s.cfg
	start := cfg.dayStart()
	today := dayKeyOf(now, start)
	f := todayFacts{now: now, start: start, spaces: filepath.Clean(cfg.spacesDir()), todo: cfg.jiraWorkflow().laneName(statusTodo)}
	if env := cfg.devEnv(); env != nil {
		f.env = env.Name
	}
	tickets := cfg.ticketsDir()
	if _, err := os.ReadDir(tickets); err != nil {
		f.sources.Ledger = todayWhy("tickets_dir", err)
	}
	f.tickets = d.tickets.read(tickets)
	d.tickets.sweep()
	f.archived = d.readArchive(filepath.Join(tickets, "archive"))
	since := dayStartOf(dayAdd(today, -todayLookback), start, now.Location())
	if d.dir != "" {
		f.lines, f.sources.Journal = d.readJournal(filepath.Join(d.dir, "journal"), since)
		f.rounds, f.sources.Reviews = d.readRounds(filepath.Join(d.dir, "reviews"), f.spaces)
		f.lists, f.sources.Tasks = d.readLists(filepath.Join(d.dir, "today"), dayAdd(today, -todayLookback), today)
	}
	f.prompts, f.sources.History = d.readPrompts(since)
	f.docs, f.sources.Docs = todayTicketDocs(cfg)
	if cfg.githubOn() {
		f.activity, f.sources.Inbox = d.readActivity()
	}
	return f
}

// todayWhy says why a source was left out: its name and the error, without the path the error
// repeats.
func todayWhy(name string, err error) string {
	var pe *fs.PathError
	if errors.As(err, &pe) {
		err = pe.Err
	}
	if errors.Is(err, fs.ErrNotExist) {
		return name + ": not found"
	}
	return name + ": " + err.Error()
}

// readArchive reads the archived tickets, <KEY>.json or <KEY>.<stamp>.json in archive/. The caller
// holds d.mu.
func (d *todayDigester) readArchive(dir string) []ledgerTicket {
	ents, _ := os.ReadDir(dir)
	var out []ledgerTicket
	for _, e := range ents {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".json") || strings.HasPrefix(name, ".") {
			continue
		}
		if t, ok := d.archive.load(filepath.Join(dir, name), decodeLoose[ledgerTicket]); ok && safeKey(t.Key) {
			out = append(out, t)
		}
	}
	d.archive.sweep()
	return out
}

// todayLine is a line of the journal as far as the digest reads it.
type todayLine struct {
	At     time.Time `json:"at"`
	Kind   string    `json:"kind"`
	Key    string    `json:"key"`
	From   string    `json:"from"`
	To     string    `json:"to"`
	Repo   string    `json:"repo"`
	URL    string    `json:"url"`
	Apps   []string  `json:"apps"`
	Approx bool      `json:"approx"`
}

// todayJournalFile is the parse of a month of the journal, kept while its size and mtime hold: all
// its lines, or of a month before the windows only those todayOldLines keeps.
type todayJournalFile struct {
	size  int64
	mtime time.Time
	lines []todayLine
	whole bool
}

// readJournal reads the journal's monthly files, <YYYY-MM>.jsonl, skipping the lines that do not
// parse, such as a torn last one. A file read before is parsed again only once it changed; of a
// month before since, the start of the windows, only what todayOldLines keeps stays. The caller
// holds d.mu.
func (d *todayDigester) readJournal(dir string, since time.Time) ([]todayLine, string) {
	recent := since.UTC().AddDate(0, 0, -1).Format("2006-01") // the files of this month on are kept whole
	files, _ := filepath.Glob(filepath.Join(dir, "*.jsonl"))
	sort.Strings(files)
	why := ""
	seen := map[string]bool{}
	var out []todayLine
	for _, path := range files {
		seen[path] = true
		fi, err := os.Stat(path)
		if err != nil || !fi.Mode().IsRegular() {
			continue
		}
		jf, ok := d.journal[path]
		if !ok || jf.size != fi.Size() || !jf.mtime.Equal(fi.ModTime()) {
			data, err := os.ReadFile(path)
			if err != nil {
				why = todayWhy("journal/"+filepath.Base(path), err)
				continue
			}
			jf = todayJournalFile{size: fi.Size(), mtime: fi.ModTime(), lines: todayParseJournal(data), whole: true}
		}
		if jf.whole && strings.TrimSuffix(filepath.Base(path), ".jsonl") < recent {
			jf.lines, jf.whole = todayOldLines(jf.lines), false
		}
		d.journal[path] = jf
		out = append(out, jf.lines...)
	}
	for path := range d.journal {
		if !seen[path] {
			delete(d.journal, path)
		}
	}
	return out, why
}

// todayOldLines are the lines of a month before the windows the digest still needs: the status
// moves, for the status ages, and the earliest line, for when the journal began.
func todayOldLines(lines []todayLine) []todayLine {
	var out []todayLine
	if first := todayJournalSince(lines); !first.IsZero() {
		out = append(out, todayLine{At: first, Kind: todayLineBaseline})
	}
	for _, l := range lines {
		if l.Kind == todayLineStatus {
			out = append(out, l)
		}
	}
	return out
}

// todayParseJournal reads the lines of a journal file: those with a time and a kind; a field of an
// unexpected type is left empty.
func todayParseJournal(data []byte) []todayLine {
	var out []todayLine
	for raw := range bytes.SplitSeq(data, []byte("\n")) {
		if len(bytes.TrimSpace(raw)) == 0 {
			continue
		}
		l, err := decodeLoose[todayLine](raw)
		if err == nil && !l.At.IsZero() && l.Kind != "" {
			out = append(out, l)
		}
	}
	return out
}

// todayRound is a review round sent in a ticket's workspace.
type todayRound struct {
	key   string
	round reviewRound
}

// readRounds reads the review rounds of the tickets' workspaces, <spaces_dir>/<KEY>, from the review
// store. The caller holds d.mu.
func (d *todayDigester) readRounds(dir, spaces string) ([]todayRound, string) {
	ents, err := os.ReadDir(dir)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, todayWhy("reviews", err)
	}
	var out []todayRound
	for _, e := range ents {
		if !reviewNameRe.MatchString(e.Name()) {
			continue
		}
		r, ok := d.reviews.load(filepath.Join(dir, e.Name()), decodeLoose[review])
		space := stackTicketPath(spaces, r.Workspace)
		key := filepath.Base(space)
		if !ok || filepath.Dir(space) != spaces || !todayIsKey(key) {
			continue
		}
		for _, rd := range r.Rounds {
			out = append(out, todayRound{key: key, round: rd})
		}
	}
	d.reviews.sweep()
	return out, ""
}

// todayIsKey reports whether s is a ticket's key: a Jira key or a no-ticket key.
func todayIsKey(s string) bool { return jiraKeyRe.MatchString(s) || isNoTicketKey(s) }

// todayTaskList is a day's task list (tasks.go's <day>.tasks.json) as far as the digest reads it.
type todayTaskList struct {
	Day   string          `json:"day"`
	Items []todayTaskItem `json:"items"`
}

type todayTaskItem struct {
	Done   bool   `json:"done"`
	DoneAt string `json:"doneAt"`
}

// readLists reads the task lists of the days from first to last. The caller holds d.mu.
func (d *todayDigester) readLists(dir, first, last string) (map[string]todayTaskList, string) {
	out := map[string]todayTaskList{}
	for day := first; day <= last; day = dayAdd(day, 1) {
		if l, ok := d.lists.load(filepath.Join(dir, day+".tasks.json"), decodeLoose[todayTaskList]); ok {
			out[day] = l
		}
	}
	d.lists.sweep()
	return out, ""
}

// todayPrompt is a prompt of Claude's history: when, in which directory and in which conversation.
// Its text is never read.
type todayPrompt struct {
	at      time.Time
	project string
	session string
}

// todayPromptLine is what is decoded of a line of history.jsonl. The prompt's text (display) and
// what was pasted with it are no fields of it, so the decoder steps over them.
type todayPromptLine struct {
	Project   string `json:"project"`
	SessionID string `json:"sessionId"`
	Timestamp int64  `json:"timestamp"` // in milliseconds
}

// todayPromptCache keeps the prompts last read while history.jsonl keeps its size and mtime.
type todayPromptCache struct {
	size    int64
	mtime   time.Time
	since   time.Time
	prompts []todayPrompt
}

// readPrompts reads the prompts since a time, those read last while history.jsonl is unchanged. The
// caller holds d.mu.
func (d *todayDigester) readPrompts(since time.Time) ([]todayPrompt, string) {
	fi, err := os.Stat(d.history)
	if err != nil {
		return nil, todayWhy("history.jsonl", err)
	}
	c := d.prompts
	if c.size == fi.Size() && c.mtime.Equal(fi.ModTime()) && c.since.Equal(since) {
		return c.prompts, ""
	}
	prompts, err := todayReadPrompts(d.history, since, d.chunk)
	if err != nil {
		return nil, todayWhy("history.jsonl", err)
	}
	d.prompts = todayPromptCache{size: fi.Size(), mtime: fi.ModTime(), since: since, prompts: prompts}
	return prompts, ""
}

// todayReadPrompts reads the prompts of Claude's history.jsonl back from its end, chunk bytes at a
// time, until the first older than since, and returns them oldest first. Only each line's project,
// conversation and time are decoded: the prompt's text never leaves the decoder. A line that does
// not parse, such as one being written, is skipped.
func todayReadPrompts(path string, since time.Time, chunk int) ([]todayPrompt, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, err
	}
	var out []todayPrompt
	buf := make([]byte, chunk)
	var rest []byte // the end of a line whose start lies in the chunk before
	for pos := fi.Size(); pos > 0; {
		n := min(int64(chunk), pos)
		pos -= n
		if _, err := f.ReadAt(buf[:n], pos); err != nil && !errors.Is(err, io.EOF) {
			return nil, err
		}
		data := append(buf[:n:n], rest...)
		rest = nil
		if pos > 0 {
			i := bytes.IndexByte(data, '\n')
			if i < 0 {
				rest = bytes.Clone(data)
				continue
			}
			rest, data = bytes.Clone(data[:i]), data[i+1:]
		}
		lines := bytes.Split(data, []byte("\n"))
		for i := len(lines) - 1; i >= 0; i-- {
			p, ok := todayPromptOf(lines[i])
			if !ok {
				continue
			}
			if p.at.Before(since) {
				slices.Reverse(out)
				return out, nil
			}
			out = append(out, p)
		}
	}
	slices.Reverse(out)
	return out, nil
}

// todayPromptOf reads a line of history.jsonl; ok is false for one without a time.
func todayPromptOf(line []byte) (todayPrompt, bool) {
	if len(bytes.TrimSpace(line)) == 0 {
		return todayPrompt{}, false
	}
	l, err := decodeLoose[todayPromptLine](line)
	if err != nil || l.Timestamp <= 0 {
		return todayPrompt{}, false
	}
	return todayPrompt{at: time.UnixMilli(l.Timestamp).UTC(), project: l.Project, session: l.SessionID}, true
}

// todayDoc is a Markdown file of a ticket's docs folders: a plan, a QA report, a hand-off, a brief or
// a round's feedback.
type todayDoc struct {
	name  string
	mtime time.Time
}

// todayTicketDocs lists the Markdown files of the tickets' docs folders with their mtimes: those of
// each ticket space's docs folder (spaceDocsDir), then docs_dir's, a name of both as the space has it,
// and why docs_dir could not be read.
func todayTicketDocs(cfg *config) ([]todayDoc, string) {
	var docs []todayDoc
	seen := map[string]bool{}
	add := func(found []todayDoc) {
		for _, d := range found {
			if !seen[d.name] {
				seen[d.name] = true
				docs = append(docs, d)
			}
		}
	}
	for _, key := range dirNames(cfg.spacesDir()) {
		if dir := spaceDocsDir(cfg, key); dir != "" {
			found, _ := todayReadDocs(dir)
			add(found)
		}
	}
	shared, why := todayReadDocs(cfg.docsDir())
	add(shared)
	return docs, why
}

// todayReadDocs lists the Markdown files of a docs folder with their mtimes.
func todayReadDocs(dir string) ([]todayDoc, string) {
	ents, err := os.ReadDir(dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, ""
		}
		return nil, todayWhy("docs_dir", err)
	}
	var out []todayDoc
	for _, e := range ents {
		if !e.Type().IsRegular() || !strings.HasSuffix(e.Name(), ".md") {
			continue
		}
		if fi, err := e.Info(); err == nil {
			out = append(out, todayDoc{name: e.Name(), mtime: fi.ModTime()})
		}
	}
	return out, ""
}

// todayInboxFile is inbox.go's inbox.json as the digest, the history and the task tidier read it:
// whose it is, the PRs of each list, and the activity of the user's PRs and reviews from the lookback
// to the fetch, more saying whether the recent search found more than its page.
type todayInboxFile struct {
	Login     string            `json:"login"`
	FetchedAt string            `json:"fetchedAt"`
	Lookback  string            `json:"lookback"`
	Mine      []todayInboxRow   `json:"mine"`
	Requested []todayInboxRow   `json:"requested"`
	Replied   []todayInboxRow   `json:"replied"`
	Quiet     []todayInboxRow   `json:"quiet"`
	Activity  []todayInboxEvent `json:"activity"`
	More      struct {
		Recent string `json:"recent"`
	} `json:"more"`
}

// todayInboxRow is a PR of the inbox: its address, repo and number, title, the ticket it is joined
// to and the key its title names.
type todayInboxRow struct {
	URL      string `json:"url"`
	Repo     string `json:"repo"`
	Number   int    `json:"number"`
	Title    string `json:"title"`
	Ticket   string `json:"ticket"`
	TitleKey string `json:"titleKey"`
}

// todayInboxEvent is an event of the inbox's activity, as far as the digest and the history read it:
// when, what (inbox.go's opened, merged, closed or reviewed), and the PR.
type todayInboxEvent struct {
	At     string `json:"at"`
	Kind   string `json:"kind"`
	State  string `json:"state"` // the review's
	URL    string `json:"url"`
	Title  string `json:"title"`
	Author string `json:"author"`
}

// rows are the PRs of every list of the inbox.
func (in todayInboxFile) rows() []todayInboxRow {
	return slices.Concat(in.Mine, in.Requested, in.Replied, in.Quiet)
}

// readActivity reads when the inbox's PRs moved, for the days the user was active. The caller holds
// d.mu.
func (d *todayDigester) readActivity() ([]time.Time, string) {
	if d.inbox == "" {
		return nil, ""
	}
	if _, err := os.Stat(d.inbox); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, "inbox.json: not fetched yet"
		}
		return nil, todayWhy("inbox.json", err)
	}
	in, ok := d.readInbox()
	if !ok {
		return nil, "inbox.json: cannot be read"
	}
	var out []time.Time
	for _, ev := range in.Activity {
		if at := parseRFC3339(ev.At); !at.IsZero() {
			out = append(out, at)
		}
	}
	return out, ""
}

// readInbox is inbox.json as the digest reads it; false while the inbox keeps none. The caller holds
// d.mu.
func (d *todayDigester) readInbox() (todayInboxFile, bool) {
	if d.inbox == "" {
		return todayInboxFile{}, false
	}
	in, ok := d.inboxes.load(d.inbox, decodeLoose[todayInboxFile])
	d.inboxes.sweep()
	return in, ok
}

// ---- the digest

// todayDigest makes the digest of what the readers found.
func todayDigest(f todayFacts) todayView {
	active := todayActiveDays(f)
	w := todayWindows(f.now, f.start, func(day string) bool { return active[day] })
	since := todayJournalSince(f.lines)
	v := todayView{Day: w.today, Now: rfc3339(f.now), DayStart: dayClock(f.start), Zone: f.now.Format("MST"), UTCOffset: f.now.Format("-07:00"),
		Label: dayDate(w.today).Format("Monday, January 2"), NextDayAt: rfc3339(w.next), Sources: f.sources, GeneratedAt: rfc3339(f.now)}
	v.Windows.Today = todayWindowView{From: rfc3339(w.todayFrom), To: rfc3339(f.now), Label: "Today so far"}
	v.Windows.Yesterday = todayYesterdayView{From: rfc3339(w.yesterdayFrom), To: rfc3339(w.todayFrom), Day: w.yesterday,
		Label: dayDate(w.yesterday).Weekday().String(), Extra: w.extra, Skipped: w.skipped, Basis: w.basis}
	var yesterdays []string
	for day := w.yesterday; day < w.today; day = dayAdd(day, 1) {
		yesterdays = append(yesterdays, day)
	}
	v.Recap.Yesterday = todayRecapOf(f, w.yesterdayFrom, w.todayFrom, yesterdays, w.yesterday, since)
	v.Recap.Today = todayRecapOf(f, w.todayFrom, f.now, []string{w.today}, w.today, since)
	v.StatusSince = todayStatusSinceOf(f)
	v.StartedAt = todayStartedAt(f.lines)
	v.LockDay = todayLockDay{Holds: []todayLockSpan{}, Waits: []todayLockSpan{}}
	if f.env != "" {
		v.LockDay = todayLockDayOf(f.lines, w.todayFrom, f.now)
	}
	v.Stats = todayStatsOf(f, w.today)
	v.Journal.Since = rfc3339(since)
	return v
}

// todayActiveDays are the logical days the user was active on: a prompt, a journal line (not the
// journal's start, a briefing or a task carried over, which no work makes), a task done, a review
// round sent, a PR the ledger records merged, or the inbox's activity.
func todayActiveDays(f todayFacts) map[string]bool {
	active := map[string]bool{}
	mark := func(t time.Time) {
		if !t.IsZero() {
			active[dayKeyOf(t.In(f.now.Location()), f.start)] = true
		}
	}
	for _, p := range f.prompts {
		mark(p.at)
	}
	for _, l := range f.lines {
		if l.Kind != todayLineBaseline && l.Kind != todayLineBriefing && (l.Kind != todayLineTask || l.To != todayTaskCarried) {
			mark(l.At)
		}
	}
	for _, list := range f.lists {
		for _, it := range list.Items {
			if it.Done {
				mark(parseRFC3339(it.DoneAt))
			}
		}
	}
	for _, rd := range f.rounds {
		mark(rd.round.Submitted)
	}
	for _, t := range slices.Concat(f.tickets, f.archived) {
		for _, r := range t.Repos {
			if r.MergedAt != nil {
				mark(parseRFC3339(*r.MergedAt))
			}
		}
	}
	for _, at := range f.activity {
		mark(at)
	}
	return active
}

// todayJournalSince is when the journal began: its earliest line's time.
func todayJournalSince(lines []todayLine) time.Time {
	var since time.Time
	for _, l := range lines {
		if since.IsZero() || l.At.Before(since) {
			since = l.At
		}
	}
	return since
}

// todayTicketsByKey are the tickets of the ledger and its archive by key, the ledger's first, and of
// a key archived more than once (taken back to To Do, started again and finished) the record updated
// last.
func todayTicketsByKey(f todayFacts) map[string]ledgerTicket {
	out := map[string]ledgerTicket{}
	for _, t := range f.archived {
		if kept, ok := out[t.Key]; !ok || parseRFC3339(t.Updated).After(parseRFC3339(kept.Updated)) {
			out[t.Key] = t
		}
	}
	for _, t := range f.tickets {
		out[t.Key] = t
	}
	return out
}

// todayRecapOf recaps a window, [from, to), its logical days days, main the one whose task list
// always counts (yesterday's workday, or today), since the journal's start: the journal's events,
// the ledger's where the journal is silent (merges, starts, close-outs before it began), the review
// rounds, the plans written, the task lists and the prompts.
func todayRecapOf(f todayFacts, from, to time.Time, days []string, main string, since time.Time) todayRecap {
	in := func(t time.Time) bool { return !t.IsZero() && !t.Before(from) && t.Before(to) }
	byKey := map[string][]todayEvent{}
	var closeouts []todayEvent
	merged, added, closed := map[string]bool{}, map[string]bool{}, map[string]bool{}
	backToDo, revoked := todayBackToDo(f.lines), todayRevoked(f.lines)
	for _, l := range f.lines {
		if !in(l.At) || l.Key == "" || backToDo(l) || revoked(l) {
			continue
		}
		e, ok := todayLineEvent(l, f.env, f.todo)
		switch {
		case !ok:
		case e.Kind == todayEventCloseout:
			closeouts, closed[e.Key] = append(closeouts, e), true
		default:
			byKey[e.Key] = append(byKey[e.Key], e)
			merged[e.URL] = merged[e.URL] || e.Kind == todayEventPRMerged
			added[e.Key] = added[e.Key] || e.Kind == todayEventAdded
		}
	}
	tickets := todayTicketsByKey(f)
	for _, key := range slices.Sorted(maps.Keys(tickets)) {
		t := tickets[key]
		for _, repo := range slices.Sorted(maps.Keys(t.Repos)) {
			r := t.Repos[repo]
			if r.MergedAt == nil || !validPRURL(r.PR) || merged[r.PR] {
				continue
			}
			if at := parseRFC3339(*r.MergedAt); in(at) {
				merged[r.PR] = true
				byKey[key] = append(byKey[key], todayEvent{at: at, Kind: todayEventPRMerged, Key: key, Text: "Merged " + todayPRRef(r.PR, repo),
					URL: r.PR, Source: todaySourceLedger})
			}
		}
		if started := todayDateOf(t.Started); started != "" && !added[key] {
			if at := dayStartOf(started, f.start, f.now.Location()); in(at) {
				byKey[key] = append(byKey[key], todayEvent{at: at, Kind: todayEventStarted, Key: key, Text: "Started", Approx: true, Source: todaySourceLedger})
			}
		}
		updated := parseRFC3339(t.Updated)
		if t.Status == todayDone && in(updated) && !closed[key] && (since.IsZero() || updated.Before(since)) && todayCompletedBefore(t.Completed, updated) {
			closeouts = append(closeouts, todayEvent{at: updated, Kind: todayEventCloseout, Key: key, Text: "Closed out", Approx: true, Source: todaySourceLedger})
		}
	}
	for _, rd := range f.rounds {
		for _, e := range todayRoundEvents(rd) {
			if in(e.at) {
				byKey[e.Key] = append(byKey[e.Key], e)
			}
		}
	}
	for key, docs := range todayDocsOf(f.docs, tickets, in) {
		byKey[key] = append(byKey[key], docs...)
	}
	return todayGroupsOf(f, byKey, closeouts, tickets, in, days, main)
}

// todayLineEvent is the event a journal line tells of, the dev env named env ("" for none) and the To
// Do lane named todo; ok is false for a line no event shows (the journal's start, what tasks,
// sessions, review rounds and briefings record, and without a dev env its deploys and lock). A ticket
// moved to done was closed out.
func todayLineEvent(l todayLine, env, todo string) (e todayEvent, ok bool) {
	e = todayEvent{at: l.At, Key: l.Key, Approx: l.Approx, Source: todaySourceJournal}
	switch l.Kind {
	case todayLineStatus:
		if l.To == todayDone {
			e.Kind, e.Text = todayEventCloseout, "Closed out"
			break
		}
		e.Kind, e.Text = todayEventStatus, todayMove(todayStatus(l.From), todayStatus(l.To))
	case todayLineNext:
		e.Kind, e.Text = todayEventNext, "Next: "+agentLine(l.To, todayMaxNext)
		if strings.TrimSpace(l.To) == "" {
			e.Text = "Next step cleared"
		}
	case todayLinePR:
		if validPRURL(l.URL) {
			e.URL = l.URL
		}
		ref := todayPRRef(e.URL, l.Repo)
		switch {
		case l.To == todayPRMerged:
			e.Kind, e.Text = todayEventPRMerged, "Merged "+ref
		case l.To == todayPRClosed:
			e.Kind, e.Text = todayEventPRClosed, "Closed "+ref
		case l.To == todayPROpen && l.From == "":
			e.Kind, e.Text = todayEventPROpened, "Opened "+ref
		case l.To == todayPROpen:
			e.Kind, e.Text = todayEventPROpened, "Reopened "+ref
		default:
			return e, false
		}
	case todayLineCI:
		if validPRURL(l.URL) {
			e.URL = l.URL
		}
		e.Kind, e.Text = todayEventCI, "CI "+todayMove(l.From, l.To)+" on "+todayPRRef(e.URL, l.Repo)
	case todayLineDeploy:
		if env == "" {
			return e, false
		}
		e.Kind, e.Text = todayEventDeploy, "Deployed to "+env
		if len(l.Apps) > 0 {
			e.Text = "Deployed " + strings.Join(l.Apps, ", ") + " to " + env
		}
	case todayLineLock:
		if env == "" {
			return e, false
		}
		e.Kind, e.Text = todayEventLock, env+" lock "+l.To
	case todayLineJira:
		e.Kind, e.Text = todayEventJira, "Jira: "+todayMove(l.From, l.To)
	case todayLineTicket:
		switch l.To {
		case todayTicketAdded:
			e.Kind, e.Text = todayEventAdded, "Added to the board"
		case todayTicketArchived:
			e.Kind, e.Text = todayEventArchived, "Archived"
		case todayTicketRemoved:
			e.Kind, e.Text = todayEventArchived, "Removed from the ledger"
		case todayTicketToDo:
			e.Kind, e.Text = todayEventArchived, "Back to "+todo
		default:
			return e, false
		}
	default:
		return e, false
	}
	return e, true
}

// todayBackToDo reports, of the journal's lines, whether one is the archived line of a ticket taken
// back to To Do: the watcher writes it on seeing the archive that Back to To Do's own line, near it,
// tells of already, which is the event.
func todayBackToDo(lines []todayLine) func(todayLine) bool {
	todo := map[string][]time.Time{}
	for _, l := range lines {
		if l.Kind == todayLineTicket && l.To == todayTicketToDo {
			todo[l.Key] = append(todo[l.Key], l.At)
		}
	}
	return func(l todayLine) bool {
		return l.Kind == todayLineTicket && l.To == todayTicketArchived &&
			slices.ContainsFunc(todo[l.Key], func(at time.Time) bool { return l.At.Sub(at).Abs() <= todayToDoPair })
	}
}

// todayRevoked reports, of the journal's lines, whether one is the released line of a lock the user
// revoked: the watcher writes it on seeing the lock go that the revoke's own line, near it,
// tells of already, which is the event.
func todayRevoked(lines []todayLine) func(todayLine) bool {
	revoked := map[string][]time.Time{}
	for _, l := range lines {
		if l.Kind == todayLineLock && l.To == todayLockRevoked {
			revoked[l.Key] = append(revoked[l.Key], l.At)
		}
	}
	return func(l todayLine) bool {
		return l.Kind == todayLineLock && l.To == todayLockReleased &&
			slices.ContainsFunc(revoked[l.Key], func(at time.Time) bool { return l.At.Sub(at).Abs() <= todayRevokePair })
	}
}

// todayMove words a change: "a → b", or "b" when nothing came before.
func todayMove(from, to string) string {
	if from == "" {
		return to
	}
	return from + " → " + to
}

// todayStatus is a ledger status as an event's text says it: awaiting review, PR open.
func todayStatus(s string) string { return cmp.Or(todayStatusWords[s], s) }

// todayPRRef names a PR as repo#N, by its address; by its repo when it has no address.
func todayPRRef(url, repo string) string {
	if !validPRURL(url) {
		return cmp.Or(repo, "a PR") + " PR"
	}
	_, _, name, number := prParts(url)
	return name + "#" + strconv.Itoa(number)
}

// todayDateOf is the date a ledger field holds, YYYY-MM-DD, "" for none: started is a local date.
func todayDateOf(s string) string {
	if len(s) < len(time.DateOnly) {
		return ""
	}
	if _, err := time.Parse(time.DateOnly, s[:len(time.DateOnly)]); err != nil {
		return ""
	}
	return s[:len(time.DateOnly)]
}

// todayCompletedBefore reports whether a ticket's completed date (the day its PRs merged, as the CLI
// writes it, or a time) comes before t: the close-out's ticket set was then its last write.
func todayCompletedBefore(completed *string, t time.Time) bool {
	if completed == nil {
		return false
	}
	if at := parseRFC3339(*completed); !at.IsZero() {
		return at.Before(t)
	}
	day := todayDateOf(*completed)
	return day != "" && dayDate(day).Add(-12*time.Hour).Before(t)
}

// todayRoundEvents are a review round's events: its sending, with how its prompt reached the agent
// when that came with it, else its delivery on its own.
func todayRoundEvents(rd todayRound) []todayEvent {
	r := rd.round
	text := fmt.Sprintf("Review round %d sent (%s", r.N, r.Verdict)
	switch {
	case r.fromGitHub():
		text += ", " + countNoun(len(r.PRFeedback), "comment") + " from GitHub"
	case r.Verdict == verdictChanges:
		text += ", " + countNoun(len(r.Comments), "comment")
	}
	text += ")"
	delivery := cmp.Or(todayDelivery[r.Delivered], r.Delivered)
	with := r.Delivered != "" && (r.DeliveredAt.IsZero() || r.DeliveredAt.Sub(r.Submitted) < todayDeliveredWith)
	switch {
	case with:
		text += "; " + delivery
	case r.queued():
		text += "; queued"
	}
	out := []todayEvent{{at: r.Submitted, Kind: todayEventRoundSent, Key: rd.key, Text: text, Source: todaySourceReviews}}
	if r.Delivered != "" && !with {
		out = append(out, todayEvent{at: r.DeliveredAt, Kind: todayEventRoundDelivered, Key: rd.key,
			Text: fmt.Sprintf("Review round %d delivered: %s", r.N, delivery), Source: todaySourceReviews})
	}
	return out
}

// todayDocsOf are the plans, hand-offs, briefs and feedback written in a window, by ticket: the
// todayDocsPerTicket newest of each, the ticket being the longest key the file's name starts with,
// followed by a dash.
func todayDocsOf(docs []todayDoc, tickets map[string]ledgerTicket, in func(time.Time) bool) map[string][]todayEvent {
	keys := slices.SortedFunc(maps.Keys(tickets), func(a, b string) int { return cmp.Compare(len(b), len(a)) })
	byKey := map[string][]todayDoc{}
	for _, doc := range docs {
		if !in(doc.mtime) {
			continue
		}
		if i := slices.IndexFunc(keys, func(k string) bool { return strings.HasPrefix(doc.name, k+"-") }); i >= 0 {
			byKey[keys[i]] = append(byKey[keys[i]], doc)
		}
	}
	out := map[string][]todayEvent{}
	for key, ds := range byKey {
		slices.SortFunc(ds, func(a, b todayDoc) int { return cmp.Or(b.mtime.Compare(a.mtime), strings.Compare(a.name, b.name)) })
		for _, doc := range ds[:min(len(ds), todayDocsPerTicket)] {
			out[key] = append(out[key], todayEvent{at: doc.mtime, Kind: todayEventDoc, Key: key, Text: doc.name + " updated", Approx: true,
				Source: todaySourceDocs})
		}
	}
	return out
}

// todayPromptKey is the ticket a prompt was for: the ticket workspace its directory is in, a group of
// its stack too (stackTicketPath), a ticket's worktree it is in, or the ticket whose ledger entry holds
// its conversation; "" for none.
func todayPromptKey(p todayPrompt, spaces string, bySession map[string]string) string {
	if rel, err := filepath.Rel(spaces, stackTicketPath(spaces, p.project)); err == nil && rel != "." && !strings.HasPrefix(rel, "..") {
		if first, _, _ := strings.Cut(rel, string(filepath.Separator)); todayIsKey(first) {
			return first
		}
	}
	if m := dashWorktreeRe.FindStringSubmatch(p.project); m != nil {
		return m[1]
	}
	return bySession[p.session]
}

// todayCount counts a group's prompts and conversations.
type todayCount struct {
	prompts  int
	sessions map[string]bool
}

func (c *todayCount) add(p todayPrompt) {
	c.prompts++
	if c.sessions == nil {
		c.sessions = map[string]bool{}
	}
	c.sessions[p.session] = true
}

// todayGroupsOf orders a window's events into groups: a group per ticket with events (the newest
// first), then per ticket with prompts only (the most prompts first), the close-outs, the task lists
// of the window's days (main's, and the others' with a task done), and the prompts of each directory
// of no ticket (the most prompts first); and sums them up.
func todayGroupsOf(f todayFacts, byKey map[string][]todayEvent, closeouts []todayEvent, tickets map[string]ledgerTicket,
	in func(time.Time) bool, days []string, main string) todayRecap {
	bySession := map[string]string{}
	for _, t := range f.tickets {
		for id := range t.Sessions {
			bySession[id] = t.Key
		}
	}
	onBoard := map[string]bool{}
	for _, t := range f.tickets {
		onBoard[t.Key] = true
	}
	counts, projects := map[string]*todayCount{}, map[string]*todayCount{}
	every := map[string]bool{}
	var totals todayTotals
	for _, p := range f.prompts {
		if !in(p.at) {
			continue
		}
		totals.Prompts++
		every[p.session] = true
		into, name := counts, todayPromptKey(p, f.spaces, bySession)
		if name == "" {
			into, name = projects, tildePath(p.project)
		}
		if into[name] == nil {
			into[name] = &todayCount{}
		}
		into[name].add(p)
	}
	totals.Sessions = len(every)
	keys := map[string]bool{}
	for key := range byKey {
		keys[key] = true
	}
	for key := range counts {
		keys[key] = true
	}
	var tgroups []todayGroup
	for _, key := range slices.Sorted(maps.Keys(keys)) {
		t := tickets[key]
		title := t.Title
		if title == "" && t.JiraSync != nil {
			title = t.JiraSync.Summary
		}
		g := todayGroup{Kind: todayGroupTicket, Key: key, Title: title, OnBoard: onBoard[key], Events: todaySorted(byKey[key])}
		if c := counts[key]; c != nil {
			g.Prompts, g.Sessions = c.prompts, len(c.sessions)
		}
		for _, e := range g.Events {
			g.latest = laterOf(g.latest, e.at)
			switch e.Kind {
			case todayEventStatus:
				totals.StatusMoves++
			case todayEventPRMerged:
				totals.PRsMerged++
			case todayEventRoundSent:
				totals.Rounds++
			}
		}
		tgroups = append(tgroups, g)
	}
	slices.SortStableFunc(tgroups, func(a, b todayGroup) int {
		switch hasA, hasB := len(a.Events) > 0, len(b.Events) > 0; {
		case hasA && hasB:
			return b.latest.Compare(a.latest)
		case hasA:
			return -1
		case hasB:
			return 1
		}
		return cmp.Compare(b.Prompts, a.Prompts)
	})
	totals.Tickets = len(tgroups)
	groups := tgroups
	if len(closeouts) > 0 {
		totals.ClosedOut = len(closeouts)
		groups = append(groups, todayGroup{Kind: todayGroupCloseout, Events: todaySorted(closeouts)})
	}
	var taskDays []todayTaskDay
	for _, day := range days {
		list, ok := f.lists[day]
		if !ok || len(list.Items) == 0 {
			continue
		}
		td := todayTaskDay{Day: day, Total: len(list.Items)}
		for _, it := range list.Items {
			if it.Done {
				td.Done++
			}
		}
		if day == main || td.Done > 0 {
			taskDays = append(taskDays, td)
			totals.TasksDone, totals.TasksTotal = totals.TasksDone+td.Done, totals.TasksTotal+td.Total
		}
	}
	if len(taskDays) > 0 {
		groups = append(groups, todayGroup{Kind: todayGroupTasks, Days: taskDays})
	}
	var pgroups []todayGroup
	for _, project := range slices.Sorted(maps.Keys(projects)) {
		c := projects[project]
		pgroups = append(pgroups, todayGroup{Kind: todayGroupNoTicket, Project: project, Prompts: c.prompts, Sessions: len(c.sessions)})
	}
	slices.SortStableFunc(pgroups, func(a, b todayGroup) int { return cmp.Compare(b.Prompts, a.Prompts) })
	return todayRecap{Groups: orEmpty(append(groups, pgroups...)), Totals: totals}
}

// todaySorted is events oldest first, with their times written out.
func todaySorted(events []todayEvent) []todayEvent {
	out := slices.Clone(events)
	for i := range out {
		out[i].At = rfc3339(out[i].at)
	}
	slices.SortStableFunc(out, func(a, b todayEvent) int {
		return cmp.Or(a.at.Compare(b.at), strings.Compare(a.Key, b.Key), strings.Compare(a.Kind, b.Kind))
	})
	return orEmpty(out)
}

// todayStatusSinceOf is since when each ticket of the ledger has its status, in progress, merged,
// parked or done: the latest journal line that moved it to its status, for the tickets the journal
// saw move.
func todayStatusSinceOf(f todayFacts) map[string]todayStatusSince {
	latest := map[string]todayLine{}
	for _, l := range f.lines {
		key := l.Key + "\x00" + l.To
		if l.Kind == todayLineStatus && (latest[key].At.IsZero() || l.At.After(latest[key].At)) {
			latest[key] = l
		}
	}
	out := map[string]todayStatusSince{}
	for _, t := range f.tickets {
		if l, ok := latest[t.Key+"\x00"+t.Status]; ok {
			out[t.Key] = todayStatusSince{Status: t.Status, Since: rfc3339(l.At), Approx: l.Approx}
		}
	}
	return out
}

// todayStartedAt is when each ticket started, as the journal saw it: the first line adding it to the
// ledger, or of a status from none, whichever came first, as the watcher dates a status by the
// ledger's own stamp, before the look that saw it. A ticket started before the journal began has
// none, and so has one whose first such line came after a gap (approx): it started at some time
// while Workbench was not watching, which the ledger's started day tells better.
func todayStartedAt(lines []todayLine) map[string]string {
	first := map[string]todayLine{}
	for _, l := range lines {
		begun := l.Kind == todayLineTicket && l.To == todayTicketAdded || l.Kind == todayLineStatus && l.From == ""
		if was, ok := first[l.Key]; begun && l.Key != "" && (!ok || l.At.Before(was.At)) {
			first[l.Key] = l
		}
	}
	out := make(map[string]string, len(first))
	for key, l := range first {
		if !l.Approx {
			out[key] = rfc3339(l.At)
		}
	}
	return out
}

// todaySpan is a hold of the dev env's lock, or a wait for it, as todayLockDayOf walks them; taken: a hold
// its ticket took, not only one handed to it.
type todaySpan struct {
	key      string
	from, to time.Time
	end      string
	approx   bool
	taken    bool
}

// todayLockDayOf is the dev env's lock's day in today's window, which begins at from: its lock and queue
// lines walked in time order, from todayLockLookback before the window to now. A take or a grant
// opens a hold, which its own ticket's take keeps (taking up the grant) and another ticket's hands
// over; its release, expiry or revoke ends it, a release the watcher wrote of a revoke (todayRevoked)
// as revoked. A hand-over its ticket's session never took up ends as lapsed once the lapse is
// written, at the lapse or at the expiry that came before it. A join opens a wait, which its ticket's
// take or grant ends as got, and its removal as removed. A span still open runs to now; one whose end
// the watcher found only after a gap ends as todayEndedAt says.
func todayLockDayOf(lines []todayLine, from, now time.Time) todayLockDay {
	walk := slices.DeleteFunc(slices.Clone(lines), func(l todayLine) bool {
		return l.Kind != todayLineLock && l.Kind != todayLineQueue || l.Key == "" || l.At.Before(from.Add(-todayLockLookback)) || l.At.After(now)
	})
	slices.SortStableFunc(walk, func(a, b todayLine) int { return a.At.Compare(b.At) })
	revoked, ended := todayRevoked(walk), todayEndedAt(lines)
	var holds, waits []todaySpan
	var held *todaySpan
	waiting := map[string]todaySpan{}
	release := func(l todayLine, end string) {
		to, approx := ended(l, held.from)
		holds = append(holds, todaySpan{key: held.key, from: held.from, to: to, end: end, approx: approx, taken: held.taken})
		held = nil
	}
	// lapse ends a hand-over of key never taken up as lapsed: the one open, else the one its expiry ended.
	lapse := func(l todayLine) {
		switch last := len(holds) - 1; {
		case held != nil:
			if held.key == l.Key && !held.taken {
				release(l, todayLockLapsed)
			}
		case last >= 0 && holds[last].key == l.Key && holds[last].end == todayLockExpired && !holds[last].taken:
			holds[last].end = todayLockLapsed
		}
	}
	leave := func(l todayLine, key, end string) {
		if w, ok := waiting[key]; ok {
			to, approx := ended(l, w.from)
			waits = append(waits, todaySpan{key: key, from: w.from, to: to, end: end, approx: approx})
			delete(waiting, key)
		}
	}
	for _, l := range walk {
		switch {
		case l.Kind == todayLineQueue && l.To == todayQueueJoined:
			if _, ok := waiting[l.Key]; !ok {
				waiting[l.Key] = todaySpan{key: l.Key, from: l.At}
			}
		case l.Kind == todayLineQueue && l.To == todayQueueRemoved:
			leave(l, l.Key, todayWaitRemoved)
		case l.Kind == todayLineQueue:
		case l.To == todayLockTaken || l.To == todayLockGranted:
			leave(l, l.Key, todayWaitGot)
			if held != nil && held.key == l.Key {
				held.taken = held.taken || l.To == todayLockTaken
				continue
			}
			if held != nil {
				release(l, todayHoldHandover)
			}
			held = &todaySpan{key: l.Key, from: l.At, taken: l.To == todayLockTaken}
		case l.To == todayLockLapsed:
			lapse(l)
		case held == nil || held.key != l.Key:
		case revoked(l):
			release(l, todayLockRevoked)
		case l.To == todayLockReleased || l.To == todayLockExpired || l.To == todayLockRevoked:
			release(l, l.To)
		}
	}
	open := todayLine{At: now}
	if held != nil {
		release(open, todayHoldHeld)
	}
	for key := range waiting {
		leave(open, key, todayWaitWaiting)
	}
	return todayLockDay{Holds: todaySpansIn(holds, from), Waits: todaySpansIn(waits, from)}
}

// todayEndedAt says when the span a line ends ended, and whether only roughly (from: when the span
// began): at the line's time; but a line the watcher wrote on its first look after a gap, at that
// look's time (as its baseline, approx), says only that the span ended while it was not watching.
// Such a span lasted at least until the last line the journal wrote as it happened before the gap,
// where it ends, approx, never before it began.
func todayEndedAt(lines []todayLine) func(l todayLine, from time.Time) (time.Time, bool) {
	gaps := map[int64]bool{}
	var known []time.Time
	for _, l := range lines {
		switch {
		case l.Kind == todayLineBaseline && l.Approx:
			gaps[l.At.UnixNano()] = true
		case !l.Approx:
			known = append(known, l.At)
		}
	}
	slices.SortFunc(known, func(a, b time.Time) int { return a.Compare(b) })
	return func(l todayLine, from time.Time) (time.Time, bool) {
		if !l.Approx || !gaps[l.At.UnixNano()] {
			return l.At, false
		}
		last := from
		if i := sort.Search(len(known), func(i int) bool { return !known[i].Before(l.At) }); i > 0 {
			last = laterOf(known[i-1], from)
		}
		return last, true
	}
}

// todaySpansIn are the spans that end after from, oldest first, one begun before from beginning at
// it.
func todaySpansIn(spans []todaySpan, from time.Time) []todayLockSpan {
	slices.SortStableFunc(spans, func(a, b todaySpan) int { return cmp.Or(a.from.Compare(b.from), strings.Compare(a.key, b.key)) })
	out := []todayLockSpan{}
	for _, s := range spans {
		if s.to.After(from) {
			out = append(out, todayLockSpan{Key: s.key, From: rfc3339(laterOf(s.from, from)), To: rfc3339(s.to), End: s.end, Approx: s.approx})
		}
	}
	return out
}

// todayStatsOf sums up the todayStatsDays days ending today: the prompts of each, the tickets
// shipped (todayShippedOf) completed on one of them against the days before, and the median of the
// days from start to completion of the tickets shipped in the last todayCycleDays days, a span below
// zero left out.
func todayStatsOf(f todayFacts, today string) todayStats {
	s := todayStats{Days: make([]string, todayStatsDays), Prompts: make([]int, todayStatsDays), Shipped: todayShipped{Keys: []string{}},
		CycleDays: todayCycle{WindowDays: todayCycleDays}}
	index := map[string]int{}
	for i := range s.Days {
		s.Days[i] = dayAdd(today, i-todayStatsDays+1)
		index[s.Days[i]] = i
	}
	for _, p := range f.prompts {
		if i, ok := index[dayKeyOf(p.at.In(f.now.Location()), f.start)]; ok {
			s.Prompts[i]++
		}
	}
	first, prev, cycleFrom := s.Days[0], dayAdd(s.Days[0], -todayStatsDays), dayAdd(today, 1-todayCycleDays)
	var spans []int
	shipped := todayShippedOf(f)
	for _, key := range slices.Sorted(maps.Keys(shipped)) {
		t := shipped[key]
		done := todayCompletedDay(*t.Completed, f)
		switch {
		case done >= first && done <= today:
			s.Shipped.N++
			s.Shipped.Keys = append(s.Shipped.Keys, key)
		case done >= prev && done < first:
			s.Shipped.Prev++
		}
		started := todayDateOf(t.Started)
		if done < cycleFrom || done > today || started == "" {
			continue
		}
		if span := int(dayDate(done).Sub(dayDate(started)).Round(24*time.Hour) / (24 * time.Hour)); span >= 0 {
			spans = append(spans, span)
		}
	}
	slices.Sort(spans)
	if n := len(spans); n > 0 {
		s.CycleDays.N = n
		s.CycleDays.Median = float64(spans[n/2])
		if n%2 == 0 {
			s.CycleDays.Median = float64(spans[n/2-1]+spans[n/2]) / 2
		}
	}
	return s
}

// todayShippedOf are the tickets of the ledger and its archive that shipped, by key: merged or done
// with a completed date; one only the archive holds when it merged a PR, since a ticket archived
// after research never shipped.
func todayShippedOf(f todayFacts) map[string]ledgerTicket {
	onLedger := map[string]bool{}
	for _, t := range f.tickets {
		onLedger[t.Key] = true
	}
	out := map[string]ledgerTicket{}
	for key, t := range todayTicketsByKey(f) {
		if (t.Status == todayMerged || t.Status == todayDone) && t.Completed != nil && (onLedger[key] || todayMergedPR(t)) {
			out[key] = t
		}
	}
	return out
}

// todayMergedPR reports whether a ticket merged a PR, as its ledger entry records.
func todayMergedPR(t ledgerTicket) bool {
	for _, r := range t.Repos {
		if r.MergedAt != nil || r.State == todayPRMerged {
			return true
		}
	}
	return false
}

// todayCompletedDay is the day a ticket was completed on: the date the CLI writes, or the logical
// day of a time.
func todayCompletedDay(completed string, f todayFacts) string {
	if at := parseRFC3339(completed); !at.IsZero() {
		return dayKeyOf(at.In(f.now.Location()), f.start)
	}
	return todayDateOf(completed)
}

// ---- the journal, written

// todayAppendJournal appends a line to the journal in the config directory dir: to
// <dir>/journal/<YYYY-MM>.jsonl by the line's UTC month, in one write in append mode, as journal.go
// appends its own.
func todayAppendJournal(dir string, at time.Time, line any) error {
	data, err := json.Marshal(line)
	if err != nil {
		return err
	}
	jdir := filepath.Join(dir, "journal")
	if err := os.MkdirAll(jdir, 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.Join(jdir, at.UTC().Format("2006-01")+".jsonl"), os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(append(data, '\n'))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	return err
}

// journalNew is a server's watcher. A ticket it sees leave merged has the merge note of its merge
// forgotten (ticketmerge.go), so that a ticket that leaves merged and comes back between two
// refreshes, through the ticket tool, has its issue taken to the merged status by the next. A ticket
// it sees come to await review has its walkthrough written, unless written already (walkticket.go).
func journalNew(s *server) *journal {
	cfg := s.cfg
	j := &journal{dir: journalDir(cfg), ticketsDir: cfg.ticketsDir(), reviewsDir: filepath.Join(filepath.Dir(cfg.path), "reviews"),
		spacesDir: filepath.Clean(cfg.spacesDir()), clonesDir: cfg.clonesDir(), sessionsDir: cfg.claudeSessionsDir(), socket: cfg.tmuxSocket(),
		every: journalEvery, now: time.Now, panes: listTmuxPanes, stop: make(chan struct{}), done: make(chan struct{})}
	if env := cfg.devEnv(); env != nil {
		j.env = env.Name
	}
	j.procs = j.liveProcs
	j.leftMerged = func(key string, at time.Time) {
		if m := mergeNotesOf(s); m != nil {
			m.leftMerged(key, at)
		}
	}
	j.awaitingReview = func(key string) {
		if a := walkAutoOf(s); a != nil {
			a.arrived(key)
		}
	}
	return j
}

// startJournal starts the watcher where the terminals are, whose sessions it records, when the config
// has a file to keep the journal beside, once every feature registered its routes: its first look
// tells the ticket routes and the walkthroughs of what changed while Workbench was down. It stops
// with Workbench.
func startJournal(s *server) {
	if !s.terminalsAllowed() || s.cfg.path == "" || !journalWatch {
		return
	}
	j := journalNew(s)
	go j.watch()
	s.onStop(j.end)
}

// journal watches a server's ledger, reviews and sessions and records what changes.
type journal struct {
	dir         string // where the journal and its state are kept
	ticketsDir  string
	reviewsDir  string
	spacesDir   string
	clonesDir   string // the main clones, "" for none
	env         string // the dev env's name, "" for none
	sessionsDir string // Claude's session registry
	socket      string // the terminals' tmux server
	every       time.Duration
	now         func() time.Time
	procs       func(ctx context.Context, now time.Time) ([]claudeProc, bool) // the live Claude processes; false when the registry cannot be read
	panes       func(ctx context.Context, socket string) ([]tmuxPane, error)  // the terminals' panes
	leftMerged  func(key string, at time.Time)                                // told of each ticket a look saw leave merged, and when
	// told of each ticket a look saw come to await review
	awaitingReview func(key string)

	ledger   ledger
	registry claudeRegistry
	reviews  fileCache[review]
	suspect  []string // the tickets the last look lost all at once, which the next must lose too
	warned   string   // the last problem logged, which is logged again only once it changed

	stop     chan struct{}
	stopOnce sync.Once
	done     chan struct{}
}

// watch looks now, then every j.every until end.
func (j *journal) watch() {
	defer close(j.done)
	tick := time.NewTicker(j.every)
	defer tick.Stop()
	for {
		ctx, cancel := context.WithTimeout(context.Background(), journalScanTime)
		j.scan(ctx)
		cancel()
		select {
		case <-j.stop:
			return
		case <-tick.C:
		}
	}
}

// end stops the watcher and waits for its look to finish, at most until deadline.
func (j *journal) end(deadline time.Time) {
	j.stopOnce.Do(func() { close(j.stop) })
	select {
	case <-j.done:
	case <-time.After(time.Until(deadline)):
	}
}

// liveProcs reads the live Claude processes off the registry; false when its directory cannot be
// read, which a missing one can (no Claude ran yet).
func (j *journal) liveProcs(ctx context.Context, now time.Time) ([]claudeProc, bool) {
	if _, err := os.ReadDir(j.sessionsDir); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, false
	}
	return j.registry.live(ctx, j.sessionsDir, now), true
}

// scan looks once: it reads the sources, appends a line per change since the state it saved and
// saves the new state. A look that cannot read the tickets dir, or that loses more than half of the
// tickets at once with none of them archived, is ignored, and taken only when the next agrees. A
// tickets dir that does not exist is an empty ledger until the journal has seen a ticket, as on a
// fresh install, whose sessions and reviews it records all the same; once it has, a tickets dir gone
// is one it cannot read. Without a dev env it follows no lock, queue or deploy.
func (j *journal) scan(ctx context.Context) {
	now := j.now()
	if _, err := os.ReadDir(j.ticketsDir); err != nil && (!errors.Is(err, fs.ErrNotExist) || j.sawTickets()) {
		j.warn("journal: cannot read the ticket ledger", err)
		return
	}
	tickets := j.ledger.read(j.ticketsDir)
	registered := j.ledger.registered(j.ticketsDir)
	procs, procsOK := j.procs(ctx, now)
	var live liveTickets
	if procsOK {
		live = liveTicketsOf(procs, registered, tickets, j.spacesDir, j.clonesDir)
	}
	var devEnv *devEnvState
	if j.env != "" {
		devEnv = j.ledger.devEnv(j.ticketsDir, j.env, now, live)
	}
	j.ledger.sweep()
	prev, broken, err := j.loadState()
	if err != nil {
		j.warn("journal: cannot read its state", err)
		return
	}
	cur := journalReduce(tickets, j.env)
	archived := j.archived()
	if prev != nil && j.suspicious(prev.Tickets, cur, archived) {
		return
	}
	next := journalStateFile{Saved: rfc3339(now), Tickets: cur}
	if j.env != "" {
		next.Lock, next.Queue = journalLockOf(devEnv), journalQueueOf(devEnv)
	}
	rounds, roundsOK := j.reviewRounds()
	var lines []journalLine
	if prev == nil {
		lines = append(lines, journalLine{At: rfc3339(now), Kind: journalKindBaseline, Approx: broken})
		next.Reviews = journalSeenRounds(rounds)
		next.Sessions = j.sessions(ctx, tickets, registered, nil, procs, procsOK)
	} else {
		saved := parseRFC3339(prev.Saved)
		gap := now.Sub(saved) > journalGap
		var ledgerLines []journalLine
		ledgerLines = append(ledgerLines, journalTicketLines(prev.Tickets, cur, archived, saved, now)...)
		if j.env != "" {
			ledgerLines = append(ledgerLines, journalLockLines(prev.Lock, next.Lock, saved, now)...)
		}
		if j.env != "" && prev.Queue != nil { // a state from before the queue starts following it now
			ledgerLines = append(ledgerLines, journalQueueLines(prev.Queue, devEnv, next.Lock, saved, now)...)
		}
		if gap {
			lines = append(lines, journalLine{At: rfc3339(now), Kind: journalKindBaseline, Approx: true})
			for i := range ledgerLines {
				ledgerLines[i].Approx = true
			}
		}
		lines = append(lines, ledgerLines...)
		if roundsOK {
			var reviewLines []journalLine
			reviewLines, next.Reviews = journalReviewLines(prev.Reviews, rounds, j.spacesDir)
			lines = append(lines, reviewLines...)
		} else {
			next.Reviews = prev.Reviews
		}
		next.Sessions = j.sessions(ctx, tickets, registered, prev.Sessions, procs, procsOK)
		lines = append(lines, journalSessionLines(prev.Sessions, next.Sessions, now, gap)...)
	}
	if err := journalAppend(j.dir, lines...); err != nil {
		j.warn("journal: cannot append", err)
		return
	}
	j.tellStatuses(lines)
	if err := j.saveState(next); err != nil {
		j.warn("journal: cannot save its state", err)
		return
	}
	j.warned = ""
}

// tellStatuses tells leftMerged of each ticket whose status lines among a look's lines say it left
// merged, at the time of the line, and awaitingReview of each they say came to await review.
func (j *journal) tellStatuses(lines []journalLine) {
	for _, l := range lines {
		if l.Kind != journalKindStatus || l.Key == nil {
			continue
		}
		if l.From != nil && *l.From == statusMerged {
			j.leftMerged(*l.Key, parseRFC3339(l.At))
		}
		if l.To == statusAwaitingReview {
			j.awaitingReview(*l.Key)
		}
	}
}

// warn logs a problem of the watcher's, once until it changes or a look succeeds.
func (j *journal) warn(msg string, err error) {
	if problem := msg + ": " + err.Error(); problem != j.warned {
		slog.Warn(msg, "dir", j.dir, "error", err)
		j.warned = problem
	}
}

// suspicious reports whether a look lost more than half of the tickets at once, none of them
// archived, unless the look before lost the same ones: then it stands.
func (j *journal) suspicious(prev, cur map[string]journalTicket, archived func(string) bool) bool {
	var gone []string
	for key := range prev {
		if _, ok := cur[key]; !ok {
			if archived(key) {
				j.suspect = nil
				return false
			}
			gone = append(gone, key)
		}
	}
	slices.Sort(gone)
	if len(gone) == 0 || len(gone)*2 <= len(prev) || slices.Equal(gone, j.suspect) {
		j.suspect = nil
		return false
	}
	slog.Warn("journal: a look lost most tickets at once; waiting for the next to agree", "lost", len(gone), "of", len(prev))
	j.suspect = gone
	return true
}

// loadState reads state.json: nil when there is none, or when it does not parse (broken), which the
// next save replaces, keeping it as state.json.bad. Either way the journal starts over, but after a
// broken state it may have missed changes.
func (j *journal) loadState() (st *journalStateFile, broken bool, err error) {
	path := filepath.Join(j.dir, journalState)
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	var kept journalStateFile
	if err := json.Unmarshal(data, &kept); err != nil || kept.Tickets == nil {
		slog.Warn("journal: its state does not parse; starting over", "path", path, "error", err)
		_ = os.Rename(path, path+".bad")
		return nil, true, nil
	}
	return &kept, false, nil
}

// sawTickets reports whether the state the journal saved holds a ticket, or cannot be read to tell,
// leaving the state as it is.
func (j *journal) sawTickets() bool {
	data, err := os.ReadFile(filepath.Join(j.dir, journalState))
	if errors.Is(err, fs.ErrNotExist) {
		return false
	}
	var kept journalStateFile
	return err != nil || json.Unmarshal(data, &kept) != nil || len(kept.Tickets) > 0
}

func (j *journal) saveState(st journalStateFile) error {
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(j.dir, journalState), data)
}

// archived reports whether a ticket is in the ledger's archive: <KEY>.json, or <KEY>.<stamp>.json
// when the plain name was taken.
func (j *journal) archived() func(string) bool {
	keys := map[string]bool{}
	for _, name := range dirNames(filepath.Join(j.ticketsDir, "archive")) {
		if m := journalArchiveRe.FindStringSubmatch(name); m != nil {
			keys[m[1]] = true
		} else if key, ok := strings.CutSuffix(name, ".json"); ok {
			keys[key] = true
		}
	}
	return func(key string) bool { return keys[key] }
}

// reviewRounds reads the rounds of the review store; false when its directory cannot be read.
func (j *journal) reviewRounds() ([]journalRound, bool) {
	ents, err := os.ReadDir(j.reviewsDir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, true
	}
	if err != nil {
		return nil, false
	}
	var rounds []journalRound
	for _, e := range ents {
		if !reviewNameRe.MatchString(e.Name()) {
			continue
		}
		r, ok := j.reviews.load(filepath.Join(j.reviewsDir, e.Name()), decodeLoose[review])
		if !ok {
			continue
		}
		for _, rd := range r.Rounds {
			rounds = append(rounds, journalRound{Workspace: r.Workspace, N: rd.N, Verdict: rd.Verdict, Submitted: rd.Submitted})
		}
	}
	j.reviews.sweep()
	return rounds, true
}

// sessions is the sessions alive now: the live Claude processes (procs; procsOK false when the
// registry could not be read), and the terminals running something other than claude. A source that
// cannot be read keeps what the last look saw of it.
func (j *journal) sessions(ctx context.Context, tickets []ledgerTicket, registered map[string]string, prev map[string]journalSession,
	procs []claudeProc, procsOK bool) map[string]journalSession {
	known := map[string]bool{}
	bySession := maps.Clone(registered)
	if bySession == nil {
		bySession = map[string]string{}
	}
	for _, t := range tickets {
		known[t.Key] = true
		for id := range t.Sessions {
			if _, ok := bySession[id]; !ok {
				bySession[id] = t.Key
			}
		}
	}
	cur := map[string]journalSession{}
	panes, panesErr := j.panes(ctx, j.socket)
	for id, s := range prev {
		claude := strings.HasPrefix(id, "claude:")
		if claude && !procsOK || !claude && panesErr != nil {
			cur[id] = s
		}
	}
	if procsOK {
		for _, p := range procs {
			pane := journalPaneOf(p, panes)
			key := bySession[p.SessionID]
			name := p.Name
			if pane != nil {
				key = cmp.Or(key, pane.Ticket)
				name = cmp.Or(name, pane.Session)
			}
			start := ""
			if t, err := time.Parse(lstartLayout, normalizeSpace(p.ProcStart)); err == nil {
				start = rfc3339(t)
			}
			cur[journalProcID(p)] = journalSession{Agent: agentClaude, Key: cmp.Or(key, j.keyInPath(p.CWD, known)), Name: name, CWD: p.CWD,
				ID: p.SessionID, Start: start}
		}
	}
	if panesErr == nil {
		for _, pane := range panesBySession(panes) {
			agent := paneAgent(pane)
			if agent == agentClaude || pane.Dead {
				continue
			}
			cwd := cmp.Or(pane.CWD, pane.Workspace)
			key := cmp.Or(pane.Ticket, j.keyInPath(pane.Workspace, known), j.keyInPath(pane.CWD, known))
			cur[journalPaneID(pane)] = journalSession{Agent: agent, Key: key, Name: pane.Session, CWD: cwd, Start: rfc3339(secTime(pane.Created))}
		}
	}
	return cur
}

// keyInPath finds the ticket a path works for: a ticket workspace, <spaces_dir>/<KEY>, or a
// worktree, .claude/worktrees/<KEY>, of a ticket the ledger knows.
func (j *journal) keyInPath(path string, known map[string]bool) string {
	if path == "" {
		return ""
	}
	if key := journalSpaceKey(path, j.spacesDir); key != "" {
		return key
	}
	if m := dashWorktreeRe.FindStringSubmatch(path); m != nil && known[m[1]] {
		return m[1]
	}
	return ""
}

func init() { featureStarters = append(featureStarters, startJournal) }
