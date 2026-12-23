//go:build darwin || linux

package askspace

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/review"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// addCall is a step an add asked for, held until the test answers it.
type addCall struct {
	kind, arg string
	reply     chan addReply
}

// addReply is a step's answer: a read's rows or failure, a Slack read, a path or a session, an error.
type addReply struct {
	rows    []review.ReviewsPR
	failure string
	slack   review.SlackRead
	out     string
	err     error
}

// addSteps stands in for every step of an add, each call held on calls until answered.
type addSteps struct {
	calls   chan addCall
	settled chan string
	opened  []addStartReq
	guided  []string
}

func newTestAdds(t *testing.T) (*reviewAdds, *addSteps) {
	t.Helper()
	st := &addSteps{calls: make(chan addCall), settled: make(chan string, 16)}
	ra := newReviewAdds(NewAskspaces(nil))
	t.Cleanup(func() { ra.stop(); ra.jobs.Shutdown(time.Now().Add(10 * time.Second)); ra.wg.Wait() })
	ask := func(kind, arg string) addReply {
		c := addCall{kind: kind, arg: arg, reply: make(chan addReply)}
		select {
		case st.calls <- c:
		case <-ra.ctx.Done():
			return addReply{err: ra.ctx.Err()}
		}
		select {
		case r := <-c.reply:
			return r
		case <-ra.ctx.Done():
			return addReply{err: ra.ctx.Err()}
		}
	}
	ra.readPRs = func(_ context.Context, urls []string) ([]review.ReviewsPR, string, bool) {
		r := ask("pr", strings.Join(urls, ","))
		return r.rows, r.failure, r.out != "off"
	}
	ra.readSlack = func(_ context.Context, link string) (review.SlackRead, error) {
		r := ask("slack", link)
		return r.slack, r.err
	}
	ra.react = func(_ context.Context, link string) error { return ask("react", link).err }
	ra.listURLs = func(key, card string) []string {
		if key == "PROJ-41" && card == "ticket" {
			return []string{"https://github.com/acme/api/pull/7", "https://github.com/acme/api/pull/301"}
		}
		return nil
	}
	ra.open = func(_ context.Context, req addStartReq, guidance string) (string, error) {
		st.opened, st.guided = append(st.opened, req), append(st.guided, guidance)
		r := ask("open", req.Key)
		return r.out, r.err
	}
	ra.run = func(path string, _, _ int) (string, error) { r := ask("run", path); return r.out, r.err }
	ra.settled = func(id string) { st.settled <- id }
	return ra, st
}

// next is the step the add asks for now, which must be of kind and arg.
func (st *addSteps) next(t *testing.T, kind, arg string) addCall {
	t.Helper()
	select {
	case c := <-st.calls:
		if c.kind != kind || c.arg != arg {
			t.Fatalf("the add asked %s %q, want %s %q", c.kind, c.arg, kind, arg)
		}
		return c
	case <-time.After(10 * time.Second):
		t.Fatalf("the add never asked %s %q", kind, arg)
	}
	return addCall{}
}

// both are the next two steps, asked for at once, in whichever order they come: first's, then second's.
func (st *addSteps) both(t *testing.T, first, second [2]string) (addCall, addCall) {
	t.Helper()
	got := map[[2]string]addCall{}
	for range 2 {
		select {
		case c := <-st.calls:
			got[[2]string{c.kind, c.arg}] = c
		case <-time.After(10 * time.Second):
			t.Fatalf("the add asked %d steps of %v and %v", len(got), first, second)
		}
	}
	a, ok1 := got[first]
	b, ok2 := got[second]
	if !ok1 || !ok2 {
		t.Fatalf("the add asked %v, want %v and %v", got, first, second)
	}
	return a, b
}

// answer answers the step the add asks for now.
func (st *addSteps) answer(t *testing.T, kind, arg string, r addReply) {
	t.Helper()
	st.next(t, kind, arg).reply <- r
}

// settle waits until the adds' workers have nothing left to do, in whatever order they finish.
func (st *addSteps) settle(t *testing.T, ids ...string) {
	t.Helper()
	want := map[string]bool{}
	for _, id := range ids {
		want[id] = true
	}
	for range ids {
		select {
		case got := <-st.settled:
			if !want[got] {
				t.Fatalf("add %s settled, want one of %v", got, ids)
			}
			delete(want, got)
		case <-time.After(10 * time.Second):
			t.Fatalf("adds %v never settled", want)
		}
	}
}

const (
	addAPI = "https://github.com/acme/api/pull/301"
	addWeb = "https://github.com/acme/web/pull/88"
	addLib = "https://github.com/acme/lib/pull/5"
)

func addRow(url, title string) review.ReviewsPR { return review.ReviewsPR{URL: url, Title: title} }

// addState is an add's cards as a line each: key, state, step and error, then each PR's state.
func addState(t *testing.T, ra *reviewAdds, id string) []string {
	t.Helper()
	for _, j := range ra.list() {
		if j.ID != id {
			continue
		}
		var out []string
		for _, c := range j.Cards {
			line := c.Key + " " + c.State
			if c.Step != "" {
				line += " at " + c.Step + ": " + c.Error
			}
			for _, p := range c.PRs {
				line += " | " + addPRName(p.URL) + " " + p.State
				if p.Row != nil {
					line += " (" + p.Row.Title + ")"
				}
			}
			if c.Path != "" {
				line += " → " + c.Path + " " + c.Terminal
			}
			out = append(out, line)
		}
		return out
	}
	return nil
}

func wantState(t *testing.T, ra *reviewAdds, id string, want ...string) {
	t.Helper()
	if got := addState(t, ra, id); !reflect.DeepEqual(got, want) {
		t.Fatalf("the add's cards:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

// Add & start review: the card fills in a PR at a time, then its review space is made, with the
// PRs the review list holds of its ticket and the guidance, then its reviewer runs.
func TestReviewAddFillsInThenStarts(t *testing.T) {
	ra, st := newTestAdds(t)
	j, err := ra.add(addRequest{Groups: []addAsk{{addGroup: addGroup{Key: "proj-41", Title: "Export the audit log", URLs: []string{addAPI, addWeb}}}},
		Start: true, Run: true, Guidance: "mind the migration", Card: "ticket"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	read := st.next(t, "pr", addAPI)
	wantState(t, ra, j.ID, "PROJ-41 reading | api#301 reading | web#88 reading")
	read.reply <- addReply{rows: []review.ReviewsPR{addRow(addAPI, "Export it")}}
	read = st.next(t, "pr", addWeb)
	wantState(t, ra, j.ID, "PROJ-41 reading | api#301 read (Export it) | web#88 reading")
	read.reply <- addReply{rows: []review.ReviewsPR{addRow(addWeb, "Download it")}}
	open := st.next(t, "open", "PROJ-41")
	wantState(t, ra, j.ID, "PROJ-41 starting | api#301 read (Export it) | web#88 read (Download it)")
	open.reply <- addReply{out: "/ws/review-proj-41"}
	st.answer(t, "run", "/ws/review-proj-41", addReply{out: "review-proj-41-1"})
	st.settle(t, j.ID)
	wantState(t, ra, j.ID, "PROJ-41 started | api#301 read (Export it) | web#88 read (Download it) → /ws/review-proj-41 review-proj-41-1")
	if want := []addStartReq{{Key: "PROJ-41", URLs: []string{addAPI, addWeb, "https://github.com/acme/api/pull/7"}}}; !reflect.DeepEqual(st.opened, want) || st.guided[0] != "mind the migration" {
		t.Errorf("opened %+v with %q, want %+v with the guidance", st.opened, st.guided, want)
	}
}

// Add only reads the cards and starts nothing; the page's own request goes as it asked; a card of
// no ticket is started under its no-ticket key; GitHub off leaves the PRs unread, not failed.
func TestReviewAddRequests(t *testing.T) {
	ra, st := newTestAdds(t)
	j, _ := ra.add(addRequest{Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-41", URLs: []string{addAPI}}}}}, nil)
	st.answer(t, "pr", addAPI, addReply{out: "off"})
	st.settle(t, j.ID)
	wantState(t, ra, j.ID, "PROJ-41 read | api#301 unread")
	if len(st.opened) != 0 {
		t.Errorf("Add only opened %+v", st.opened)
	}

	j, _ = ra.add(addRequest{Start: true, Groups: []addAsk{
		{addGroup: addGroup{Key: "PROJ-9", URLs: []string{addWeb}}, Request: &addStartReq{Key: "PROJ-1", URLs: []string{addWeb, addLib}}},
		{addGroup: addGroup{Title: "Fix the widget", URLs: []string{addLib + "0"}}}}}, nil)
	st.answer(t, "pr", addWeb, addReply{rows: []review.ReviewsPR{addRow(addWeb, "w")}})
	st.answer(t, "open", "PROJ-1", addReply{out: "/ws/review-proj-1"})
	st.answer(t, "pr", addLib+"0", addReply{rows: []review.ReviewsPR{addRow(addLib+"0", "l")}})
	st.answer(t, "open", "nt-fix-the-widget", addReply{out: "/ws/review-nt-fix-the-widget"})
	st.settle(t, j.ID)
	wantState(t, ra, j.ID, "PROJ-9 started | web#88 read (w) → /ws/review-proj-1 ", " started | lib#50 read (l) → /ws/review-nt-fix-the-widget ")
}

// A failure lands on its card with its step and why, and Retry runs that step again: a read again
// only for the PRs not read, a start, and a run alone once the space is made. A PR GitHub has none
// at the link is added as a link: no failure, the start goes on.
func TestReviewAddFailuresRetry(t *testing.T) {
	ra, st := newTestAdds(t)
	j, _ := ra.add(addRequest{Start: true, Run: true, Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-7", URLs: []string{addAPI, addWeb, addLib}}}}}, nil)
	st.answer(t, "pr", addAPI, addReply{rows: []review.ReviewsPR{addRow(addAPI, "a")}})
	st.answer(t, "pr", addWeb, addReply{failure: "GitHub answered 502"})
	st.answer(t, "pr", addLib, addReply{})
	st.settle(t, j.ID)
	wantState(t, ra, j.ID, "PROJ-7 failed at read: GitHub did not answer for web#88: GitHub answered 502 | api#301 read (a) | web#88 failed | lib#5 missing")

	zero := 0
	if _, _, err := ra.retry(j.ID, &zero); err != nil {
		t.Fatal(err)
	}
	st.answer(t, "pr", addWeb, addReply{rows: []review.ReviewsPR{addRow(addWeb, "w")}})
	st.answer(t, "pr", addLib, addReply{})
	st.answer(t, "open", "PROJ-7", addReply{err: errors.New("the origin of ~/src/lib is no GitHub repo")})
	st.settle(t, j.ID)
	wantState(t, ra, j.ID, "PROJ-7 failed at start: the origin of ~/src/lib is no GitHub repo | api#301 read (a) | web#88 read (w) | lib#5 missing")

	if _, _, err := ra.retry(j.ID, &zero); err != nil {
		t.Fatal(err)
	}
	st.answer(t, "open", "PROJ-7", addReply{out: "/ws/review-proj-7"})
	st.answer(t, "run", "/ws/review-proj-7", addReply{err: errors.New("tmux is gone")})
	st.settle(t, j.ID)
	wantState(t, ra, j.ID, "PROJ-7 failed at run: Cannot run the reviewer: tmux is gone | api#301 read (a) | web#88 read (w) | lib#5 missing → /ws/review-proj-7 ")

	if _, _, err := ra.retry(j.ID, &zero); err != nil {
		t.Fatal(err)
	}
	st.answer(t, "run", "/ws/review-proj-7", addReply{out: "review-proj-7-1"})
	st.settle(t, j.ID)
	wantState(t, ra, j.ID, "PROJ-7 started | api#301 read (a) | web#88 read (w) | lib#5 missing → /ws/review-proj-7 review-proj-7-1")
	if len(st.opened) != 2 {
		t.Errorf("the space was made %d times, want 2: a retry of the run alone makes it no more", len(st.opened))
	}
	if _, code, err := ra.retry(j.ID, &zero); code != http.StatusConflict || err == nil {
		t.Errorf("a retry of a card that did not fail answered %d %v", code, err)
	}
}

// A Slack link's add reads the thread, a card per ticket it announces, and puts the looking reaction
// on it; a thread with no PR is an add with no card that says so; a read that failed says why, its
// MCP server named, and Retry reads it again.
func TestReviewAddSlack(t *testing.T) {
	ra, st := newTestAdds(t)
	const link = "https://example-team.slack.com/archives/C0EXAMPLE1/p1797877508410399"
	j, _ := ra.add(addRequest{Slack: link}, nil)
	if j.Slack == nil || j.Slack.State != addReading || len(j.Cards) != 0 {
		t.Fatalf("the add as it starts: %+v", j)
	}
	text := "Two up:\n[PROJ-1]: Handle restores\n• " + addAPI + "\n*PROJ-2* — Docs\n• " + addWeb
	st.answer(t, "slack", link, addReply{slack: review.SlackRead{Text: text, PRs: []string{addAPI, addWeb}, React: true}})
	react, read := st.both(t, [2]string{"react", link}, [2]string{"pr", addAPI})
	wantState(t, ra, j.ID, "PROJ-1 reading | api#301 reading", "PROJ-2 reading | web#88 reading")
	react.reply <- addReply{err: errors.New("cannot add :eyes:")}
	read.reply <- addReply{rows: []review.ReviewsPR{addRow(addAPI, "a")}}
	st.answer(t, "pr", addWeb, addReply{rows: []review.ReviewsPR{addRow(addWeb, "w")}})
	st.settle(t, j.ID) // the reads
	st.settle(t, j.ID) // the reaction
	wantState(t, ra, j.ID, "PROJ-1 read | api#301 read (a)", "PROJ-2 read | web#88 read (w)")
	if got := ra.list()[0].Slack; got.State != addRead || got.React != "cannot add :eyes:" {
		t.Errorf("the Slack read: %+v", got)
	}

	j, _ = ra.add(addRequest{Slack: link + "1"}, nil)
	st.answer(t, "slack", link+"1", addReply{err: &review.SlackFailure{Code: http.StatusUnprocessableEntity, Err: errors.New("the message links no pull request on GitHub")}})
	st.settle(t, j.ID)
	if got := ra.list()[1].Slack; got.State != addEmpty || got.Error != "No PRs in that thread" {
		t.Errorf("a thread with no PR: %+v", got)
	}

	j, _ = ra.add(addRequest{Slack: link + "2"}, nil)
	st.answer(t, "slack", link+"2", addReply{err: &review.SlackFailure{Code: http.StatusFailedDependency, Err: errors.New("signed out"), MCPServer: "claude.ai Slack", MCPStatus: "needs-auth"}})
	st.settle(t, j.ID)
	if got := ra.list()[2].Slack; got.State != addFailed || got.Error != "signed out" || got.MCP["server"] != "claude.ai Slack" {
		t.Errorf("a read that failed: %+v", got)
	}
	if _, _, err := ra.retry(j.ID, nil); err != nil {
		t.Fatal(err)
	}
	st.answer(t, "slack", link+"2", addReply{slack: review.SlackRead{Text: addLib, PRs: []string{addLib}}})
	st.answer(t, "pr", addLib, addReply{rows: []review.ReviewsPR{addRow(addLib, "l")}})
	st.settle(t, j.ID)
	wantState(t, ra, j.ID, " read | lib#5 read (l)")
}

// A thread the page read already comes with its cards, on its board already (folded): nothing is
// read again, and the looking reaction goes on it as the page asked.
func TestReviewAddSlackReadByThePage(t *testing.T) {
	ra, st := newTestAdds(t)
	const link = "https://example-team.slack.com/archives/C0EXAMPLE1/p1797877508410399"
	j, _ := ra.add(addRequest{Slack: link, React: true, Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-1", URLs: []string{addAPI}}}}}, nil)
	react, read := st.both(t, [2]string{"react", link}, [2]string{"pr", addAPI})
	react.reply <- addReply{}
	read.reply <- addReply{rows: []review.ReviewsPR{addRow(addAPI, "a")}}
	st.settle(t, j.ID)
	st.settle(t, j.ID)
	if got := ra.list()[0]; got.Slack.React != "added" || !got.Folded {
		t.Errorf("the reaction %q, folded %v: its cards are on the page's board already", got.Slack.React, got.Folded)
	}
	wantState(t, ra, j.ID, "PROJ-1 read | api#301 read (a)")
}

// A PR an add holds joins it: a second add of it leaves it out (joined), and one of nothing else
// adds nothing and is not kept.
func TestReviewAddJoins(t *testing.T) {
	ra, st := newTestAdds(t)
	first, _ := ra.add(addRequest{Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-1", URLs: []string{addAPI}}}}}, nil)
	read := st.next(t, "pr", addAPI)
	second, err := ra.add(addRequest{Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-2", URLs: []string{"https://github.com/ACME/api/pull/301", addWeb}}}}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(second.Cards) != 1 || len(second.Cards[0].PRs) != 1 || second.Cards[0].PRs[0].URL != addWeb || len(second.Joined) != 1 {
		t.Errorf("the second add: %+v joined %q", second.Cards, second.Joined)
	}
	third, _ := ra.add(addRequest{Groups: []addAsk{{addGroup: addGroup{URLs: []string{addAPI}}}}}, nil)
	if len(third.Cards) != 0 || !reflect.DeepEqual(third.Joined, []string{addAPI}) || len(ra.list()) != 2 {
		t.Errorf("an add of a held PR alone: %+v, %d kept", third, len(ra.list()))
	}
	read.reply <- addReply{rows: []review.ReviewsPR{addRow(addAPI, "a")}}
	st.answer(t, "pr", addWeb, addReply{})
	st.settle(t, first.ID, second.ID)
	again, _ := ra.add(addRequest{Start: true, Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-1", URLs: []string{addAPI}}}}}, nil)
	if len(again.Cards) != 1 || len(again.Joined) != 0 {
		t.Errorf("a PR an add read and left be is added again, to start it: %+v joined %q", again.Cards, again.Joined)
	}
	st.answer(t, "pr", addAPI, addReply{rows: []review.ReviewsPR{addRow(addAPI, "a")}})
	st.next(t, "open", "PROJ-1").reply <- addReply{err: errors.New("no clone")}
	st.settle(t, again.ID)
	if j, _ := ra.add(addRequest{Groups: []addAsk{{addGroup: addGroup{URLs: []string{addAPI}}}}}, nil); len(j.Cards) != 0 || len(j.Joined) != 1 {
		t.Errorf("a PR whose start failed joins its card: %+v joined %q", j.Cards, j.Joined)
	}
}

// Remove forgets a card, even while it is read; forgetting the add drops it; a page marks an add it
// took onto the board folded.
func TestReviewAddForget(t *testing.T) {
	ra, st := newTestAdds(t)
	j, _ := ra.add(addRequest{Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-1", URLs: []string{addAPI}}}, {addGroup: addGroup{Key: "PROJ-2", URLs: []string{addWeb}}}}}, nil)
	read := st.next(t, "pr", addAPI)
	zero, one := 0, 1
	if _, err := ra.forget(addTarget{ID: j.ID, Card: &zero}); err != nil {
		t.Fatal(err)
	}
	read.reply <- addReply{rows: []review.ReviewsPR{addRow(addAPI, "a")}}
	st.answer(t, "pr", addWeb, addReply{rows: []review.ReviewsPR{addRow(addWeb, "w")}})
	st.settle(t, j.ID)
	wantState(t, ra, j.ID, "PROJ-1 gone", "PROJ-2 read | web#88 read (w)")
	if _, err := ra.forget(addTarget{ID: j.ID, Folded: true}); err != nil || !ra.list()[0].Folded {
		t.Errorf("folded: %v %+v", err, ra.list())
	}
	if _, err := ra.forget(addTarget{ID: j.ID, Card: &one}); err != nil || len(ra.list()) != 0 {
		t.Errorf("an add with every card forgotten is dropped: %v %+v", err, ra.list())
	}
}

// The routes: an add starts, lists, retries and forgets through them; nothing to add is refused.
func TestReviewAddRoutes(t *testing.T) {
	ra, st := newTestAdds(t)
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/reviews/adds", ra.handleAdd)
	mux.HandleFunc("GET /api/reviews/adds", ra.handleList)
	mux.HandleFunc("POST /api/reviews/adds/retry", ra.handleRetry)
	mux.HandleFunc("POST /api/reviews/adds/forget", ra.handleForget)
	if rec := testkit.Call(t, mux, "POST", "/api/reviews/adds", map[string]any{"groups": []any{}}); rec.Code != http.StatusBadRequest {
		t.Errorf("nothing to add answered %d", rec.Code)
	}
	if rec := testkit.Call(t, mux, "POST", "/api/reviews/adds", map[string]any{"groups": []any{map[string]any{"urls": []string{"https://example.test/x"}}}}); rec.Code != http.StatusBadRequest {
		t.Errorf("a link of no PR answered %d", rec.Code)
	}
	j := testkit.Decode[addJob](t, testkit.Call(t, mux, "POST", "/api/reviews/adds", map[string]any{"groups": []any{map[string]any{"key": "PROJ-1", "urls": []string{addAPI}}}}))
	st.answer(t, "pr", addAPI, addReply{failure: "rate limited"})
	st.settle(t, j.ID)
	listed := testkit.Decode[map[string][]addJob](t, testkit.Call(t, mux, "GET", "/api/reviews/adds", nil))["adds"]
	if len(listed) != 1 || listed[0].Cards[0].State != addFailed || listed[0].Busy {
		t.Fatalf("listed: %+v", listed)
	}
	if rec := testkit.Call(t, mux, "POST", "/api/reviews/adds/retry", map[string]any{"id": "nope"}); rec.Code != http.StatusNotFound {
		t.Errorf("a retry of no add answered %d", rec.Code)
	}
	if rec := testkit.Call(t, mux, "POST", "/api/reviews/adds/retry", map[string]any{"id": j.ID, "card": 0}); rec.Code != http.StatusOK {
		t.Errorf("a retry answered %d %s", rec.Code, rec.Body)
	}
	st.answer(t, "pr", addAPI, addReply{rows: []review.ReviewsPR{addRow(addAPI, "a")}})
	st.settle(t, j.ID)
	raw := testkit.Call(t, mux, "GET", "/api/reviews/adds", nil).Body.String()
	again := testkit.Decode[map[string][]addJob](t, testkit.Call(t, mux, "GET", "/api/reviews/adds", nil))["adds"]
	if !strings.Contains(raw, `"changed":"`) || !strings.Contains(raw, `"tries":1`) || again[0].Changed.IsZero() || again[0].Changed.Before(listed[0].Changed) {
		t.Errorf("an add's answer says when it last changed and how often it was retried: %s", raw)
	}
	if rec := testkit.Call(t, mux, "POST", "/api/reviews/adds/forget", map[string]any{"id": j.ID}); rec.Code != http.StatusOK || len(ra.list()) != 0 {
		t.Errorf("forget answered %d, %d adds left", rec.Code, len(ra.list()))
	}
}

// Made for real, the space an add starts is the review space POST /api/askspaces makes.
func TestReviewAddOpensTheReviewSpace(t *testing.T) {
	f := NewReviewFixture(t)
	ra := newReviewAdds(f.E.As)
	settled := make(chan string, 1)
	ra.settled = func(id string) { settled <- id }
	ra.readPRs = func(context.Context, []string) ([]review.ReviewsPR, string, bool) { return nil, "", false }
	ra.listURLs = func(string, string) []string { return nil }
	t.Cleanup(func() { ra.stop(); ra.jobs.Shutdown(time.Now().Add(10 * time.Second)); ra.wg.Wait() })
	j, err := ra.add(addRequest{Start: true, Groups: []addAsk{{addGroup: addGroup{Key: "ABC-12", URLs: []string{f.Link7, f.Link12}}}}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-settled:
	case <-time.After(60 * time.Second):
		t.Fatal("the add never settled")
	}
	got := ra.list()[0].Cards[0]
	root := filepath.Join(f.E.Spaces, "review-abc-12")
	if got.State != addStarted || got.Path != root {
		t.Fatalf("the card: %+v", got)
	}
	m, err := spacespkg.AskspaceReadMark(root)
	if err != nil || m.Key != "ABC-12" || len(m.PRs) != 2 {
		t.Errorf("the space's marker: %+v %v", m, err)
	}
	_ = j
}
