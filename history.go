//go:build darwin || linux

package main

// history.go: GET /api/today/history, the Today page's history in numbers, a row per logical day:
// the tickets shipped, your PRs merged and the PRs of others you reviewed. Shipped is the ledger's
// and its archive's (a ticket merged or done, on its completed day; an archived one that never merged
// a PR was not shipped), whole from the first day a ticket of either started. Merged counts each PR
// once by its address, from the ledger's merged_at and from GitHub's part; reviews come from GitHub's
// part alone. GitHub's part is the inbox's activity (inbox.json), kept as it rolls forward, and a
// backfill of its own, both kept in <cache dir>/workbench/history.json beside the inbox's: once what
// they read whole spans a day, merged and reviews are whole there (today whole so far); elsewhere,
// and on a past day read only partway, merged is the ledger's floor (partial) and reviews are not
// recorded.
//
// The backfill reads two searches, your PRs merged and the PRs of others you reviewed with your
// reviews of each, with one read-only `gh api graphql` call shape, the searches as typed fields. gh
// runs as the inbox runs it (inboxOps.runner: the login shell, a PR slot of the ticket routes a
// call), each call timed out as the inbox's, and none while GitHub's budget, as the history's last
// call or the inbox's fetch reported it, is below inboxRateFloor. The searches page by cursor, at
// most historyPages pages each in a fetch. The first fetch reads back to the first day asked for; a
// later one from historyOverlap before the last began, then back from where what it read whole
// begins while that is after the first day, so that a fetch cut short reads on next time. A fetch
// starts only for a request, at most once per inboxTTL (inboxErrTTL after a failure), and runs in the
// background: a request answers at once from what is kept, the answer kept todayCacheFor.

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	historyDefaultDays = 179            // an answer begins this many days before today unless asked
	historyMaxDays     = 400            // and never more
	historyPages       = 10             // pages each search reads in a fetch at most
	historyOverlap     = 24 * time.Hour // a later fetch reads from this long before the last one began
	historyCacheName   = "history.json"
)

// What GitHub's part is doing, as an answer's github.backfill says it.
const (
	historyPending = "pending" // it has not read back to the first day, and no fetch runs
	historyRunning = "running" // a fetch is on its way
	historyDone    = "done"    // it read back to the first day
	historyOff     = "off"     // the inbox does not answer here, or GitHub is off, so GitHub is not read
	historyFailed  = "failed"  // the last fetch failed: error says why
)

// historyFloorMerged is a day's partial while merged counts only the ledger's PRs.
const historyFloorMerged = "merged"

// historyQuery is the one read-only query a fetch runs: a page of each search it reads now, your PRs
// merged and the PRs of others you reviewed, each with your latest reviews of it. Which searches it
// reads, their strings and cursors and your login go as typed fields.
const historyQuery = `query($login: String!, $merged: String!, $reviewed: String!, $readMerged: Boolean!, $readReviewed: Boolean!, $mergedAfter: String, $reviewedAfter: String) {
  viewer { login }
  rateLimit { cost remaining resetAt }
  merged: search(type: ISSUE, query: $merged, first: 100, after: $mergedAfter) @include(if: $readMerged) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { url title mergedAt updatedAt } }
  }
  reviewed: search(type: ISSUE, query: $reviewed, first: 50, after: $reviewedAfter) @include(if: $readReviewed) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { url title updatedAt author { __typename login } reviews(author: $login, last: 30) { nodes { submittedAt state } } } }
  }
}`

// ---- the answer

// historyView is GET /api/today/history's answer.
type historyView struct {
	Day         string        `json:"day"`  // today
	From        string        `json:"from"` // the first day
	Days        []historyDay  `json:"days"` // a row a day from the first day to today
	Reach       historyReach  `json:"reach"`
	GitHub      historyGitHub `json:"github"`
	GeneratedAt string        `json:"generatedAt"`
}

// historyDay is a logical day in numbers: each measure null where no source reaches it, and a floor
// where partial names it; keys are what each counts.
type historyDay struct {
	Day     string      `json:"day"`
	Shipped *int        `json:"shipped"`
	Merged  *int        `json:"merged"`
	Reviews *int        `json:"reviews"`
	Keys    historyKeys `json:"keys"`
	Partial []string    `json:"partial"`
}

// historyKeys are a day's tickets shipped, by key, and the PRs merged and reviewed, as repo#N in the
// order of their merge, or of your first review of them that day.
type historyKeys struct {
	Shipped []string `json:"shipped"`
	Merged  []string `json:"merged"`
	Reviews []string `json:"reviews"`
}

// historyReach is the first day each measure is whole, "" for none.
type historyReach struct {
	Shipped string `json:"shipped"`
	Merged  string `json:"merged"`
	Reviews string `json:"reviews"`
}

// historyGitHub is GitHub's part: from when to when what it holds is whole, how its backfill is
// going, and why its last fetch failed.
type historyGitHub struct {
	From      string `json:"from"`
	FetchedAt string `json:"fetchedAt"`
	Backfill  string `json:"backfill"`
	Error     string `json:"error"`
}

// ---- the cache

// historyCache is history.json: whose history it is, from when to when what it holds is whole, when
// the backfill's last fetch began, your PRs merged, once each by address, and your reviews, once
// each by address and time.
type historyCache struct {
	Login     string          `json:"login"`
	From      string          `json:"from"`
	To        string          `json:"to"`
	FetchedAt string          `json:"fetchedAt"`
	Merged    []historyPR     `json:"merged"`
	Reviews   []historyReview `json:"reviews"`
}

// historyPR is a PR of yours merged.
type historyPR struct {
	URL      string `json:"url"`
	Title    string `json:"title"`
	MergedAt string `json:"mergedAt"`
}

// historyReview is a review you gave of another's PR.
type historyReview struct {
	URL         string `json:"url"`
	Title       string `json:"title"`
	Author      string `json:"author"`
	SubmittedAt string `json:"submittedAt"`
	State       string `json:"state"`
}

// add keeps the PRs merged and the reviews not kept yet, each list in time order, and reports
// whether it kept any.
func (c *historyCache) add(merged []historyPR, reviews []historyReview) bool {
	n, m := len(c.Merged), len(c.Reviews)
	kept := map[string]bool{}
	for _, pr := range c.Merged {
		kept[pr.URL] = true
	}
	for _, pr := range merged {
		if !kept[pr.URL] {
			kept[pr.URL] = true
			c.Merged = append(c.Merged, pr)
		}
	}
	for _, rv := range c.Reviews {
		kept[rv.URL+"\x00"+rv.SubmittedAt] = true
	}
	for _, rv := range reviews {
		if key := rv.URL + "\x00" + rv.SubmittedAt; !kept[key] {
			kept[key] = true
			c.Reviews = append(c.Reviews, rv)
		}
	}
	slices.SortStableFunc(c.Merged, func(a, b historyPR) int {
		return cmp.Or(parseRFC3339(a.MergedAt).Compare(parseRFC3339(b.MergedAt)), strings.Compare(a.URL, b.URL))
	})
	slices.SortStableFunc(c.Reviews, func(a, b historyReview) int {
		return cmp.Or(parseRFC3339(a.SubmittedAt).Compare(parseRFC3339(b.SubmittedAt)), strings.Compare(a.URL, b.URL))
	})
	return len(c.Merged) != n || len(c.Reviews) != m
}

// cover adds a span read whole to the one the cache holds whole: the two joined when they meet, else
// the later of them. It reports whether that moved.
func (c *historyCache) cover(from, to time.Time) bool {
	if from.IsZero() || !from.Before(to) {
		return false
	}
	held, until := parseRFC3339(c.From), parseRFC3339(c.To)
	switch {
	case held.IsZero() || from.After(until):
	case to.Before(held):
		return false
	default:
		if held.Before(from) {
			from = held
		}
		to = laterOf(until, to)
	}
	was := c.From + c.To
	c.From, c.To = rfc3339(from), rfc3339(to)
	return c.From+c.To != was
}

// prune forgets what happened before a time no answer reaches, and reports whether it did.
func (c *historyCache) prune(before time.Time) bool {
	n, m := len(c.Merged), len(c.Reviews)
	c.Merged = slices.DeleteFunc(c.Merged, func(pr historyPR) bool { return parseRFC3339(pr.MergedAt).Before(before) })
	c.Reviews = slices.DeleteFunc(c.Reviews, func(rv historyReview) bool { return parseRFC3339(rv.SubmittedAt).Before(before) })
	changed := len(c.Merged) != n || len(c.Reviews) != m
	if from := parseRFC3339(c.From); !from.IsZero() && from.Before(before) {
		c.From, changed = rfc3339(before), true
	}
	return changed
}

// absorb keeps what the inbox's file holds of your PRs merged and your reviews (the latest of each
// PR), and the span its recent search read whole, from its lookback to its fetch, unless that search
// found more than its page. Another login's history goes first. It reports whether anything changed.
func (c *historyCache) absorb(in todayInboxFile) bool {
	if in.Login == "" {
		return false
	}
	changed := false
	if c.Login != in.Login {
		*c = historyCache{Login: in.Login}
		changed = true
	}
	var merged []historyPR
	var reviews []historyReview
	for _, ev := range in.Activity {
		switch {
		case !validPRURL(ev.URL):
		case ev.Kind == inboxMerged:
			merged = append(merged, historyPR{URL: ev.URL, Title: ev.Title, MergedAt: ev.At})
		case ev.Kind == inboxReviewed:
			reviews = append(reviews, historyReview{URL: ev.URL, Title: ev.Title, Author: ev.Author, SubmittedAt: ev.At, State: ev.State})
		}
	}
	changed = c.add(merged, reviews) || changed
	if in.More.Recent == "" {
		changed = c.cover(parseRFC3339(in.Lookback), parseRFC3339(in.FetchedAt)) || changed
	}
	return changed
}

// plan is the spans a fetch reads, each with both searches: from want on when the backfill never
// read; else from historyOverlap before its last fetch began, then back to want from where what is
// held whole begins, when that is later.
func (c historyCache) plan(want time.Time) []historyLeg {
	last := parseRFC3339(c.FetchedAt)
	if last.IsZero() {
		return []historyLeg{{from: want}}
	}
	recent := historyLeg{from: laterOf(last.Add(-historyOverlap), want)}
	back := recent.from
	if held := parseRFC3339(c.From); !held.IsZero() && held.Before(back) {
		back = held
	}
	if want.Before(back) {
		return []historyLeg{recent, {from: want, to: back}}
	}
	return []historyLeg{recent}
}

// ---- the route

// historyKept is the last answer: of which first day, made when, from what GitHub's part held at
// which version.
type historyKept struct {
	view *historyView
	from string
	at   time.Time
	seq  uint64
}

// handleHistory is GET /api/today/history?from=YYYY-MM-DD.
func (d *todayDigester) handleHistory(w http.ResponseWriter, r *http.Request) {
	if err := termCrossOrigin.Check(r); err != nil {
		httpErr(w, http.StatusForbidden, err)
		return
	}
	v, err := d.historyView(r.URL.Query().Get("from"))
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, v)
}

// historyView is the history of now from the first day asked (historyFirstDay), the last answer while
// it is younger than todayCacheFor and GitHub's part has not changed since. It reads the ledger, its
// archive and the inbox's file through the digester's caches, GitHub's part starting a fetch when one
// is due.
func (d *todayDigester) historyView(asked string) (*historyView, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	now := d.now().In(d.loc)
	start := d.s.cfg.dayStart()
	today := dayKeyOf(now, start)
	from, err := historyFirstDay(asked, today)
	if err != nil {
		return nil, err
	}
	if k := d.histKept; k.view != nil && k.from == from && k.seq == d.github.version() && inboxWithin(now, k.at, todayCacheFor) {
		return k.view, nil
	}
	f := todayFacts{now: now, start: start}
	tickets := d.s.cfg.ticketsDir()
	f.tickets = d.tickets.read(tickets)
	d.tickets.sweep()
	f.archived = d.readArchive(filepath.Join(tickets, "archive"))
	in, _ := d.readInbox()
	gh := d.github.look(now, dayStartOf(from, start, d.loc), in, inboxIndex(f.tickets).orgs, historyInboxOf(d.s))
	v := historyOf(f, from, today, gh)
	d.histKept = historyKept{view: &v, from: from, at: now, seq: gh.seq}
	return &v, nil
}

// historyFirstDay is an answer's first day: the day asked, YYYY-MM-DD, else historyDefaultDays before
// today; never more than historyMaxDays before today, nor after it.
func historyFirstDay(asked, today string) (string, error) {
	if asked == "" {
		return dayAdd(today, -historyDefaultDays), nil
	}
	if _, err := time.Parse(time.DateOnly, asked); err != nil {
		return "", fmt.Errorf("bad from %q: a day, YYYY-MM-DD", asked)
	}
	return min(max(asked, dayAdd(today, -historyMaxDays)), today), nil
}

// historyInboxOf is the server's inbox, nil where it does not answer, or while GitHub is off.
func historyInboxOf(s *server) *inboxOps {
	if v, ok := inboxBySrv.Load(s); ok && s.cfg.githubOn() {
		return v.(*inboxOps)
	}
	return nil
}

// historyOf is the history of the days from the first to today, of the ledger and its archive (f)
// and of what GitHub's part holds (gh).
func historyOf(f todayFacts, from, today string, gh historySnapshot) historyView {
	loc := f.now.Location()
	dayOf := func(at time.Time) string { return dayKeyOf(at.In(loc), f.start) }
	ledgerReach, ghReach, ghEnd := historyLedgerReach(f), "", ""
	if !gh.from.IsZero() && gh.from.Before(gh.to) {
		if ghReach, ghEnd = historyWholeFrom(gh.from, f.start, loc), historyWholeTo(gh.to, today, f.start, loc); ghReach > ghEnd {
			ghReach = ""
		}
	}
	v := historyView{Day: today, From: from, Days: []historyDay{}, Reach: historyReach{Shipped: ledgerReach, Merged: ghReach, Reviews: ghReach},
		GitHub: historyGitHub{From: rfc3339(gh.from), FetchedAt: rfc3339(gh.to), Backfill: gh.backfill, Error: gh.err}, GeneratedAt: rfc3339(f.now)}
	for day := from; day <= today; day = dayAdd(day, 1) {
		d := historyDay{Day: day, Keys: historyKeys{Shipped: []string{}, Merged: []string{}, Reviews: []string{}}, Partial: []string{}}
		ledgerReaches := ledgerReach != "" && day >= ledgerReach
		if ledgerReaches {
			d.Shipped = new(int)
		}
		switch {
		case ghReach != "" && day >= ghReach && day <= ghEnd:
			d.Merged, d.Reviews = new(int), new(int)
		case ledgerReaches:
			d.Merged, d.Partial = new(int), []string{historyFloorMerged}
		}
		v.Days = append(v.Days, d)
	}
	byDay := map[string]*historyDay{}
	for i := range v.Days {
		byDay[v.Days[i].Day] = &v.Days[i]
	}
	shipped := todayShippedOf(f)
	for _, key := range slices.Sorted(maps.Keys(shipped)) {
		if d := byDay[todayCompletedDay(*shipped[key].Completed, f)]; d != nil && d.Shipped != nil {
			*d.Shipped++
			d.Keys.Shipped = append(d.Keys.Shipped, key)
		}
	}
	for _, m := range historyMerges(f, gh.merged) {
		if d := byDay[dayOf(m.at)]; d != nil && d.Merged != nil {
			*d.Merged++
			d.Keys.Merged = append(d.Keys.Merged, m.ref)
		}
	}
	slices.SortStableFunc(gh.reviews, func(a, b historyReview) int {
		return parseRFC3339(a.SubmittedAt).Compare(parseRFC3339(b.SubmittedAt))
	})
	reviewed := map[string]bool{}
	for _, rv := range gh.reviews {
		at := parseRFC3339(rv.SubmittedAt)
		d := byDay[dayOf(at)]
		if at.IsZero() || !validPRURL(rv.URL) || d == nil || d.Reviews == nil {
			continue
		}
		if key := d.Day + "\x00" + strings.ToLower(rv.URL); !reviewed[key] {
			reviewed[key] = true
			*d.Reviews++
			d.Keys.Reviews = append(d.Keys.Reviews, todayPRRef(rv.URL, ""))
		}
	}
	return v
}

// historyMerge is a PR merged: as repo#N, and when.
type historyMerge struct {
	ref string
	at  time.Time
}

// historyMerges are your PRs merged, once each by address, in the order of their merge: GitHub's, and
// the ledger's and its archive's where GitHub holds none.
func historyMerges(f todayFacts, github []historyPR) []historyMerge {
	byURL := map[string]historyMerge{}
	for _, pr := range github {
		if at := parseRFC3339(pr.MergedAt); validPRURL(pr.URL) && !at.IsZero() {
			byURL[strings.ToLower(pr.URL)] = historyMerge{ref: todayPRRef(pr.URL, ""), at: at}
		}
	}
	for _, t := range slices.Concat(f.tickets, f.archived) {
		for repo, r := range t.Repos {
			if _, ok := byURL[strings.ToLower(r.PR)]; ok || r.MergedAt == nil || !validPRURL(r.PR) {
				continue
			}
			if at := parseRFC3339(*r.MergedAt); !at.IsZero() {
				byURL[strings.ToLower(r.PR)] = historyMerge{ref: todayPRRef(r.PR, repo), at: at}
			}
		}
	}
	return slices.SortedFunc(maps.Values(byURL), func(a, b historyMerge) int { return cmp.Or(a.at.Compare(b.at), strings.Compare(a.ref, b.ref)) })
}

// historyLedgerReach is the first day the ledger and its archive reach, the earliest a ticket of
// either started; "" for none.
func historyLedgerReach(f todayFacts) string {
	reach := ""
	for _, t := range slices.Concat(f.tickets, f.archived) {
		if day := todayDateOf(t.Started); day != "" && (reach == "" || day < reach) {
			reach = day
		}
	}
	return reach
}

// historyWholeFrom is the first logical day whole from a time on: the day the time falls on when it
// is that day's start, else the next.
func historyWholeFrom(at time.Time, start time.Duration, loc *time.Location) string {
	day := dayKeyOf(at.In(loc), start)
	if dayStartOf(day, start, loc).Before(at) {
		return dayAdd(day, 1)
	}
	return day
}

// historyWholeTo is the last logical day whole up to a time, read until then: today, whole so far,
// when the time falls on it; else the day before the one it falls on, which was read only partway.
func historyWholeTo(at time.Time, today string, start time.Duration, loc *time.Location) string {
	if day := dayKeyOf(at.In(loc), start); day < today {
		return dayAdd(day, -1)
	}
	return today
}

// ---- GitHub's part

// historyOps is GitHub's part of a digester's history: the cache, the fetch running and how the last
// one went.
type historyOps struct {
	now       func() time.Time
	cachePath string // "" keeps it in memory only
	ttl       time.Duration
	errTTL    time.Duration
	timeout   time.Duration
	pages     int

	loadOnce sync.Once
	mu       sync.Mutex
	held     historyCache
	err      string    // why the last fetch failed; "" after one that did not
	started  time.Time // when the last fetch began
	ended    time.Time // when it ended
	rate     inboxRate // GitHub's budget, as the last call reported it
	running  *inboxFetch
	seq      uint64 // moves with each change an answer shows
}

func newHistoryOps(cfg *config, now func() time.Time) *historyOps {
	h := &historyOps{now: now, ttl: inboxTTL, errTTL: inboxErrTTL, timeout: inboxTimeout, pages: historyPages}
	if cfg.path != "" {
		h.cachePath = filepath.Join(filepath.Dir(todoCachePath(os.Getenv)), historyCacheName)
	}
	return h
}

// historySnapshot is what an answer reads of GitHub's part.
type historySnapshot struct {
	merged   []historyPR
	reviews  []historyReview
	from, to time.Time // held whole between; zero for nothing
	backfill string
	err      string
	seq      uint64
}

// look keeps what the inbox's file holds (absorb), starts a fetch when one is due, the login is known
// and GitHub's budget is not low, and says what GitHub's part holds for an answer from want, the
// start of its first day, on. ib is the server's inbox: without one, GitHub is not read.
func (h *historyOps) look(now, want time.Time, in todayInboxFile, orgs []string, ib *inboxOps) historySnapshot {
	h.loadOnce.Do(h.loadCache)
	h.mu.Lock()
	defer h.mu.Unlock()
	if ib != nil {
		if changed := h.held.absorb(in); h.held.prune(now.AddDate(0, 0, -historyMaxDays-1)) || changed {
			h.seq++
			h.saveCache()
		}
		if h.running == nil && h.held.Login != "" && h.due(now) && !historyLow(now, h.rate, ib) {
			h.start(now, want, orgs, ib)
		}
	}
	s := historySnapshot{merged: slices.Clone(h.held.Merged), reviews: slices.Clone(h.held.Reviews), from: parseRFC3339(h.held.From),
		to: parseRFC3339(h.held.To), seq: h.seq}
	switch {
	case ib == nil:
		s.backfill = historyOff
	case h.running != nil:
		s.backfill = historyRunning
	case h.err != "":
		s.backfill, s.err = historyFailed, h.err
	case !s.from.IsZero() && !want.Before(s.from):
		s.backfill = historyDone
	default:
		s.backfill = historyPending
	}
	return s
}

// version is what moves with each change an answer shows.
func (h *historyOps) version() uint64 {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.seq
}

// due reports whether a fetch should begin: inboxErrTTL after one failed, else inboxTTL after the
// last began, here or before a restart. The caller holds h.mu.
func (h *historyOps) due(now time.Time) bool {
	if h.err != "" {
		return !inboxWithin(now, h.ended, h.errTTL)
	}
	return !inboxWithin(now, laterOf(h.started, parseRFC3339(h.held.FetchedAt)), h.ttl)
}

// historyLow reports whether GitHub's budget is below inboxRateFloor until it resets, as the history's
// last call reported it (own) or the inbox's fetch did.
func historyLow(now time.Time, own inboxRate, ib *inboxOps) bool {
	if own.lowAt(now) {
		return true
	}
	ib.mu.Lock()
	defer ib.mu.Unlock()
	return ib.rateLow(now)
}

// historyJob is a fetch: whose history, the orgs searched, the spans it reads, the zone of the
// searches' times, when it began, the inbox whose budget it heeds, and how gh runs.
type historyJob struct {
	login string
	orgs  []string
	legs  []historyLeg
	loc   *time.Location
	at    time.Time
	ib    *inboxOps
	slots chan struct{}
	run   func(ctx context.Context, argv []string) ([]byte, []byte, error)
}

// historyLeg is a span of time a fetch reads both searches over; to is zero for one open to now.
type historyLeg struct {
	from, to time.Time
}

// start begins a fetch in the background. The caller holds h.mu.
func (h *historyOps) start(now, want time.Time, orgs []string, ib *inboxOps) {
	slots, run := ib.runner()
	job := historyJob{login: h.held.Login, orgs: orgs, legs: h.held.plan(want), loc: now.Location(), at: now, ib: ib, slots: slots, run: run}
	f := &inboxFetch{done: make(chan struct{})}
	h.running, h.started = f, now
	h.seq++
	go h.fetch(f, job)
}

// historyFound is what a fetch found: your PRs merged and your reviews, the spans it read whole, and
// why it failed, "" when it did not.
type historyFound struct {
	merged  []historyPR
	reviews []historyReview
	whole   []historyLeg
	failure string
}

// fetch reads what its job asks, then keeps what it found and how it went, writing the cache when
// that changed; it outlives the request that started it. A fetch for a login the history no longer
// has (gh logged in as someone else meanwhile) keeps nothing: what it read is another's, and the
// next request reads the new login's history afresh.
func (h *historyOps) fetch(f *inboxFetch, job historyJob) {
	found := h.read(job)
	h.mu.Lock()
	if h.held.Login == job.login {
		h.ended, h.err = h.now(), found.failure
		changed := h.held.add(found.merged, found.reviews)
		for _, span := range found.whole {
			changed = h.held.cover(span.from, span.to) || changed
		}
		if found.failure == "" {
			h.held.FetchedAt, changed = rfc3339(job.at), true
		}
		if h.held.prune(job.at.AddDate(0, 0, -historyMaxDays-1)) || changed {
			h.saveCache()
		}
	} else {
		h.started, h.err = time.Time{}, ""
	}
	h.running = nil
	h.seq++
	h.mu.Unlock()
	close(f.done)
}

// historyPager is a search a span pages through: its string, the cursor of the page read last,
// whether it read to its end (or GitHub gave no cursor to read on from: stuck), and the oldest update
// it read. Read newest first by update, a search cut short has read whole from that update on.
type historyPager struct {
	search string
	after  string
	done   bool
	stuck  bool
	oldest time.Time
}

// take moves a pager past a page.
func (p *historyPager) take(page *historySearchPage) {
	p.after, p.done = page.PageInfo.EndCursor, !page.PageInfo.HasNextPage
	p.stuck = !p.done && p.after == ""
	for _, n := range page.Nodes {
		if at := parseRFC3339(nodeUpdated(n)); !at.IsZero() && (p.oldest.IsZero() || at.Before(p.oldest)) {
			p.oldest = at
		}
	}
}

// nodeUpdated is when a node of a search was last updated, "" for an empty one.
func nodeUpdated(n *historyNode) string {
	if n == nil {
		return ""
	}
	return n.UpdatedAt
}

// historyReached is where what a span's pagers read whole begins: its start when each read to its
// end, else the later of the oldest updates the cut ones read; end when a cut one read nothing.
func historyReached(from, end time.Time, pagers ...*historyPager) time.Time {
	for _, p := range pagers {
		switch {
		case p.done:
		case p.oldest.IsZero():
			return end
		default:
			from = laterOf(from, p.oldest)
		}
	}
	return from
}

// read runs a job's calls, span by span, each call reading a page of each search not read to its end
// while that search has pages left in the fetch and GitHub's budget is not low. A failure, or the
// budget running low, ends the fetch; what its spans read whole until then counts.
func (h *historyOps) read(job historyJob) historyFound {
	var found historyFound
	left := [2]int{h.pages, h.pages}
	for _, leg := range job.legs {
		end := leg.to
		if end.IsZero() {
			end = job.at
		}
		merged, reviewed := historySearches(job.orgs, leg, job.loc)
		pagers := [2]*historyPager{{search: merged}, {search: reviewed}}
		stop := false
		for !stop {
			var asks [2]historyAsk
			for i, p := range pagers {
				asks[i] = historyAsk{search: p.search, after: p.after, read: !p.done && !p.stuck && left[i] > 0}
			}
			if !asks[0].read && !asks[1].read {
				break
			}
			if h.low(job) {
				stop = true
				break
			}
			data, failure := h.call(job, asks[0], asks[1])
			if failure != "" {
				found.failure, stop = failure, true
				break
			}
			if asks[0].read {
				left[0]--
				pagers[0].take(data.Merged)
				found.merged = append(found.merged, historyPRsOf(data.Merged)...)
			}
			if asks[1].read {
				left[1]--
				pagers[1].take(data.Reviewed)
				found.reviews = append(found.reviews, historyReviewsOf(data.Reviewed)...)
			}
		}
		if from := historyReached(leg.from, end, pagers[:]...); from.Before(end) {
			found.whole = append(found.whole, historyLeg{from: from, to: end})
		}
		if stop {
			break
		}
	}
	return found
}

// low reports whether GitHub's budget is low for a job's next call.
func (h *historyOps) low(job historyJob) bool {
	h.mu.Lock()
	own := h.rate
	h.mu.Unlock()
	return historyLow(h.now(), own, job.ib)
}

// noteRate keeps GitHub's budget as a call reported it.
func (h *historyOps) noteRate(rate inboxRate) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.rate = rate
}

// call runs a gh call of a job in a slot, timed out as the inbox's: the pages it read, or why it read
// none. An answer for someone other than the job's login is none: its searches of @me are another's.
func (h *historyOps) call(job historyJob, merged, reviewed historyAsk) (*historyData, string) {
	job.slots <- struct{}{}
	defer func() { <-job.slots }()
	ctx, cancel := context.WithTimeout(context.Background(), h.timeout)
	defer cancel()
	stdout, stderr, err := job.run(ctx, historyArgs(job.login, merged, reviewed))
	data, rate, gqlErr := historyParse(stdout, merged.read, reviewed.read)
	if rate != nil {
		h.noteRate(*rate)
	}
	switch {
	case ctx.Err() != nil:
		return nil, fmt.Sprintf("gh timed out after %s", h.timeout)
	case data != nil && !strings.EqualFold(data.Viewer.Login, job.login):
		return nil, fmt.Sprintf("gh is logged in as %s, not %s, whose history this is", data.Viewer.Login, job.login)
	case data != nil:
		return data, ""
	}
	return nil, ghFailure(inboxHost, gqlErr, stderr, err)
}

// historySearches are a span's two search strings, in the orgs given (none for a ledger without
// PRs), sorted by update so that a page cut drops the oldest: your PRs merged in it, and the PRs of
// others you reviewed updated in it, which a review of yours in it updated.
func historySearches(orgs []string, leg historyLeg, loc *time.Location) (merged, reviewed string) {
	var in strings.Builder
	for _, o := range orgs {
		in.WriteString(" org:" + o)
	}
	span := ">=" + leg.from.In(loc).Format(inboxTimeShape)
	if !leg.to.IsZero() {
		span = leg.from.In(loc).Format(inboxTimeShape) + ".." + leg.to.In(loc).Format(inboxTimeShape)
	}
	return "is:pr author:@me is:merged" + in.String() + " merged:" + span + " sort:updated-desc",
		"is:pr reviewed-by:@me -author:@me" + in.String() + " updated:" + span + " sort:updated-desc"
}

// historyAsk is what a call asks of a search: its string, the cursor of the page before ("" for its
// first), and whether it reads it at all.
type historyAsk struct {
	search, after string
	read          bool
}

// historyArgs is a gh call of a fetch: the query, your login and both search strings as typed
// fields, whether each is read, and the cursor of each that has one.
func historyArgs(login string, merged, reviewed historyAsk) []string {
	args := []string{"gh", "api", "graphql", "-f", "query=" + historyQuery, "-f", "login=" + login, "-f", "merged=" + merged.search,
		"-f", "reviewed=" + reviewed.search, "-F", "readMerged=" + strconv.FormatBool(merged.read), "-F", "readReviewed=" + strconv.FormatBool(reviewed.read)}
	if merged.after != "" {
		args = append(args, "-f", "mergedAfter="+merged.after)
	}
	if reviewed.after != "" {
		args = append(args, "-f", "reviewedAfter="+reviewed.after)
	}
	return args
}

// ---- what gh printed

// historyResponse is what gh api graphql prints for historyQuery.
type historyResponse struct {
	Data   *historyData `json:"data"`
	Errors []struct {
		Message string `json:"message"`
	} `json:"errors"`
}

type historyData struct {
	Viewer struct {
		Login string `json:"login"`
	} `json:"viewer"`
	RateLimit *struct {
		Cost      int    `json:"cost"`
		Remaining int    `json:"remaining"`
		ResetAt   string `json:"resetAt"`
	} `json:"rateLimit"`
	Merged   *historySearchPage `json:"merged"`
	Reviewed *historySearchPage `json:"reviewed"`
}

// historySearchPage is a page of a search: whether another follows and the cursor of its end, and
// its PRs; a search's other results are empty objects.
type historySearchPage struct {
	PageInfo struct {
		HasNextPage bool   `json:"hasNextPage"`
		EndCursor   string `json:"endCursor"`
	} `json:"pageInfo"`
	Nodes []*historyNode `json:"nodes"`
}

// historyNode is a PR as a search reads it: your reviews of it in the reviewed search.
type historyNode struct {
	URL       string   `json:"url"`
	Title     string   `json:"title"`
	MergedAt  string   `json:"mergedAt"`
	UpdatedAt string   `json:"updatedAt"`
	Author    *ghActor `json:"author"`
	Reviews   struct {
		Nodes []struct {
			SubmittedAt string `json:"submittedAt"`
			State       string `json:"state"`
		} `json:"nodes"`
	} `json:"reviews"`
}

// historyParse finds the pages a call read in gh's output, GitHub's budget, or the error GitHub gave
// instead: an answer counts when it names you and holds a page of each search read. gh prints the
// response also when it exits 1 for errors that came with data.
func historyParse(out []byte, merged, reviewed bool) (*historyData, *inboxRate, error) {
	res, err := decodeLoose[historyResponse](bytes.TrimSpace(out))
	if err != nil {
		return nil, nil, errNoGHAnswer
	}
	d := res.Data
	var rate *inboxRate
	if d != nil && d.RateLimit != nil {
		rate = &inboxRate{Cost: d.RateLimit.Cost, Remaining: d.RateLimit.Remaining, ResetAt: d.RateLimit.ResetAt}
	}
	if d != nil && d.Viewer.Login != "" && (!merged || d.Merged != nil) && (!reviewed || d.Reviewed != nil) {
		return d, rate, nil
	}
	if len(res.Errors) > 0 && res.Errors[0].Message != "" {
		return nil, rate, errors.New(res.Errors[0].Message)
	}
	return nil, rate, errNoGHAnswer
}

// historyPRsOf are the PRs merged a page of the merged search holds.
func historyPRsOf(page *historySearchPage) []historyPR {
	var out []historyPR
	for _, n := range page.Nodes {
		if n != nil && validPRURL(n.URL) && n.MergedAt != "" {
			out = append(out, historyPR{URL: n.URL, Title: n.Title, MergedAt: n.MergedAt})
		}
	}
	return out
}

// historyReviewsOf are your reviews a page of the reviewed search holds, those submitted.
func historyReviewsOf(page *historySearchPage) []historyReview {
	var out []historyReview
	for _, n := range page.Nodes {
		if n == nil || !validPRURL(n.URL) {
			continue
		}
		for _, rv := range n.Reviews.Nodes {
			if rv.SubmittedAt != "" {
				out = append(out, historyReview{URL: n.URL, Title: n.Title, Author: actorOf(n.Author).Login, SubmittedAt: rv.SubmittedAt, State: rv.State})
			}
		}
	}
	return out
}

// ---- the cache on disk

// loadCache reads history.json, once, before the first answer.
func (h *historyOps) loadCache() {
	if h.cachePath == "" {
		return
	}
	data, err := os.ReadFile(h.cachePath)
	if err != nil {
		return
	}
	c, err := decodeLoose[historyCache](data)
	if err != nil {
		slog.Warn("ignoring a broken history cache", "path", h.cachePath, "error", err)
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.held = c
	h.seq++
}

// saveCache writes history.json through a temporary file. The caller holds h.mu, so that one write
// never overtakes another.
func (h *historyOps) saveCache() {
	if h.cachePath == "" {
		return
	}
	c := h.held
	c.Merged, c.Reviews = orEmpty(c.Merged), orEmpty(c.Reviews)
	data, err := json.Marshal(c)
	if err == nil {
		err = writeFileAtomic(h.cachePath, data)
	}
	if err != nil {
		slog.Warn("cannot cache the history", "path", h.cachePath, "error", err)
	}
}

// heldPRURLs are the addresses of the merged PRs and the reviews the history holds, whose repos the
// GitHub writes know (prRepos).
func (h *historyOps) heldPRURLs() []string {
	h.loadOnce.Do(h.loadCache)
	h.mu.Lock()
	defer h.mu.Unlock()
	var urls []string
	for _, pr := range h.held.Merged {
		urls = append(urls, pr.URL)
	}
	for _, rv := range h.held.Reviews {
		urls = append(urls, rv.URL)
	}
	return urls
}
