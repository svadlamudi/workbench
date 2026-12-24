//go:build darwin || linux

package askspace

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/review"
)

// jobAdds are test adds whose jobs are kept in a store over file, so a second one over the same
// file plays a restart; ended hears each job's record written at its end.
func jobAdds(t *testing.T, file string) (*reviewAdds, *addSteps, chan string) {
	t.Helper()
	ra, st := newTestAdds(t)
	store := activity.New(activity.Options{File: file})
	ra.jobs = activity.NewJobs(store)
	ra.jobs.Kind(addJobName, ra.addKind())
	ended := make(chan string, 16)
	ra.jobs.Settled(func(id string) { ended <- id })
	if err := store.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ra.jobs.Shutdown(time.Now().Add(10 * time.Second)) })
	return ra, st, ended
}

func addBody(t *testing.T, in addRequest) []byte {
	t.Helper()
	b, err := json.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func record(t *testing.T, ra *reviewAdds, id string) activity.Record {
	t.Helper()
	r, ok, _ := ra.jobs.Get(id)
	if !ok {
		t.Fatalf("no record %s", id)
	}
	return r
}

func waitRecord(t *testing.T, ended chan string, id string) {
	t.Helper()
	select {
	case got := <-ended:
		if got != id {
			t.Fatalf("job %s ended, want %s", got, id)
		}
	case <-time.After(10 * time.Second):
		t.Fatalf("job %s never ended", id)
	}
}

// line is a record's words as the bell and the dialog read them: state, text, step, count, parts.
func line(r activity.Record) string {
	out := r.State + " | " + r.Text
	if r.Job.Step != "" {
		out += " · " + r.Job.Step
	}
	if r.Job.Of > 0 {
		out += " | " + strings.Repeat("#", r.Job.N) + strings.Repeat(".", r.Job.Of-r.Job.N)
	}
	for _, p := range r.Job.Parts {
		out += " | " + p.Key + ": " + p.Text
	}
	return out
}

// An add is a job: its record says what it is at in the board's words, card by card, and ends with
// the review it started, Open going to its space.
func TestReviewAddIsAJob(t *testing.T) {
	ra, st, ended := jobAdds(t, filepath.Join(t.TempDir(), "activity.json"))
	in := addRequest{Start: true, Run: true, Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-7", URLs: []string{addAPI, addWeb}}}, {addGroup: addGroup{Key: "PROJ-8", URLs: []string{addLib}}}}}
	j, err := ra.add(in, addBody(t, in))
	if err != nil || j.Record == "" {
		t.Fatalf("add = %v, record %q", err, j.Record)
	}
	c := st.next(t, "pr", addAPI)
	r := record(t, ra, j.Record)
	if r.Kind != activity.KindJob || r.Key != "PROJ-7" || r.Job.Name != addJobName || !r.Can.Stop || r.Go == nil || r.Go.View != "board" {
		t.Fatalf("the add's record: %+v", r)
	}
	if got, want := line(r), "running | Adding and starting 3 PRs · reading 2 cards from GitHub | .. | PROJ-7: Reading 2 PRs… | PROJ-8: Reading 1 PR…"; got != want {
		t.Fatalf("while it reads:\n%s\nwant\n%s", got, want)
	}
	c.reply <- addReply{rows: []review.ReviewsPR{addRow(addAPI, "a")}}
	st.answer(t, "pr", addWeb, addReply{rows: []review.ReviewsPR{addRow(addWeb, "w")}})
	c = st.next(t, "open", "PROJ-7")
	if got, want := line(record(t, ra, j.Record)), "running | Adding and starting 3 PRs · starting PROJ-7's review | .. | PROJ-7: Starting the review… | PROJ-8: Reading 1 PR…"; got != want {
		t.Fatalf("while it starts:\n%s\nwant\n%s", got, want)
	}
	c.reply <- addReply{out: "/ws/review-proj-7"}
	st.answer(t, "run", "/ws/review-proj-7", addReply{out: "review-proj-7-1"})
	st.answer(t, "pr", addLib, addReply{rows: []review.ReviewsPR{addRow(addLib, "l")}})
	st.answer(t, "open", "PROJ-8", addReply{out: "/ws/review-proj-8"})
	st.answer(t, "run", "/ws/review-proj-8", addReply{out: "review-proj-8-1"})
	st.settle(t, j.ID)
	waitRecord(t, ended, j.Record)
	r = record(t, ra, j.Record)
	if got, want := line(r), "done | Started 2 reviews: PROJ-7, PROJ-8 | ## | PROJ-7: Review started, its reviewer running | PROJ-8: Review started, its reviewer running"; got != want || r.Can.Retry || r.Can.Stop {
		t.Fatalf("its end:\n%s\nwant\n%s (%+v)", got, want, r.Can)
	}

	one := addRequest{Start: true, Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-9", URLs: []string{addWeb + "9"}}}}}
	j, _ = ra.add(one, addBody(t, one))
	st.answer(t, "pr", addWeb+"9", addReply{rows: []review.ReviewsPR{addRow(addWeb+"9", "w")}})
	st.answer(t, "open", "PROJ-9", addReply{out: "/ws/review-proj-9"})
	st.settle(t, j.ID)
	waitRecord(t, ended, j.Record)
	r = record(t, ra, j.Record)
	if r.Text != "Started PROJ-9's review" || r.Go == nil || r.Go.Label != "Open review space" || r.Go.View != "workspace" || string(r.Go.Args) != `{"path":"/ws/review-proj-9"}` {
		t.Fatalf("one review started: %q, go %+v %s", r.Text, r.Go, r.Go.Args)
	}
}

// A card that failed fails the job, Retry from the list runs every failed step again under the same
// record, and a Retry of one card from the board does too.
func TestReviewAddJobFailsThenRetries(t *testing.T) {
	ra, st, ended := jobAdds(t, filepath.Join(t.TempDir(), "activity.json"))
	in := addRequest{Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-1", URLs: []string{addAPI}}}, {addGroup: addGroup{Key: "PROJ-2", URLs: []string{addWeb}}}}}
	j, _ := ra.add(in, addBody(t, in))
	st.answer(t, "pr", addAPI, addReply{failure: "HTTP 502"})
	st.answer(t, "pr", addWeb, addReply{failure: "HTTP 502"})
	st.settle(t, j.ID)
	waitRecord(t, ended, j.Record)
	r := record(t, ra, j.Record)
	if r.State != activity.StateFailed || r.Text != "2 of 2 cards stopped. PROJ-1: GitHub did not answer for api#301: HTTP 502" || !r.Can.Retry {
		t.Fatalf("failed: %s %q retry %v", r.State, r.Text, r.Can.Retry)
	}

	run, err := ra.again(nil, r, &activity.Request{Body: addBody(t, in)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ra.jobs.Again(r.ID, run); err != nil {
		t.Fatal(err)
	}
	st.answer(t, "pr", addAPI, addReply{rows: []review.ReviewsPR{addRow(addAPI, "a")}})
	st.answer(t, "pr", addWeb, addReply{failure: "HTTP 502"})
	st.settle(t, j.ID)
	waitRecord(t, ended, j.Record)
	if r = record(t, ra, j.Record); r.State != activity.StateFailed || r.Text != "PROJ-2: GitHub did not answer for web#88: HTTP 502" {
		t.Fatalf("one card failed again, the same record: %s %q", r.State, r.Text)
	}

	card := 1
	if _, _, err := ra.retry(j.ID, &card); err != nil {
		t.Fatal(err)
	}
	if r = record(t, ra, j.Record); r.State != activity.StateRunning || r.Seen {
		t.Fatalf("a card's Retry from the board runs the same record again: %s seen %v", r.State, r.Seen)
	}
	st.answer(t, "pr", addWeb, addReply{rows: []review.ReviewsPR{addRow(addWeb, "w")}})
	st.settle(t, j.ID)
	waitRecord(t, ended, j.Record)
	if r = record(t, ra, j.Record); r.State != activity.StateDone || r.Text != "Added 2 PRs to the review board" {
		t.Fatalf("after both retries: %s %q", r.State, r.Text)
	}
}

// Stop ends what was left: a card not read fails with Retry, what was read stays, and the job ends
// stopped, saying how far it got.
func TestReviewAddJobStops(t *testing.T) {
	ra, st, ended := jobAdds(t, filepath.Join(t.TempDir(), "activity.json"))
	in := addRequest{Start: true, Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-1", URLs: []string{addAPI}}}, {addGroup: addGroup{Key: "PROJ-2", URLs: []string{addWeb}}}}}
	j, _ := ra.add(in, addBody(t, in))
	st.answer(t, "pr", addAPI, addReply{rows: []review.ReviewsPR{addRow(addAPI, "a")}})
	st.answer(t, "open", "PROJ-1", addReply{out: "/ws/review-proj-1"})
	c := st.next(t, "pr", addWeb)
	if _, err := ra.jobs.Stop(j.Record); err != nil {
		t.Fatal(err)
	}
	c.reply <- addReply{err: errors.New("context canceled")}
	st.settle(t, j.ID)
	waitRecord(t, ended, j.Record)
	r := record(t, ra, j.Record)
	if r.State != activity.StateStopped || !r.Seen || r.Text != "Stopped: added 1 of 2 cards" || r.Can.Stop {
		t.Fatalf("stopped: %s seen %v %q", r.State, r.Seen, r.Text)
	}
	wantState(t, ra, j.ID, "PROJ-1 started | api#301 read (a) → /ws/review-proj-1 ", "PROJ-2 failed at read: Stopped before its PRs were read | web#88 unread")
}

// A restart ends a running add's record failed, "Workbench restarted before it finished", with
// Retry, which makes the add anew from the request that started it, under the same record.
func TestReviewAddJobAfterARestart(t *testing.T) {
	file := filepath.Join(t.TempDir(), "activity.json")
	ra, st, _ := jobAdds(t, file)
	in := addRequest{Start: true, Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-3", URLs: []string{addLib}}}}}
	j, _ := ra.add(in, addBody(t, in))
	st.next(t, "pr", addLib)
	ra.stop()
	ra.jobs.Shutdown(time.Now().Add(10 * time.Second))

	again, st2, ended := jobAdds(t, file)
	r := record(t, again, j.Record)
	if r.State != activity.StateFailed || r.Text != activity.RestartedText || !r.Can.Retry || r.Seen || r.Can.Stop {
		t.Fatalf("after the restart: %+v", r)
	}
	if adds := again.list(); len(adds) != 0 {
		t.Fatalf("the restart kept adds: %v", adds)
	}
	run, err := again.again(nil, r, &activity.Request{Body: addBody(t, in)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := again.jobs.Again(r.ID, run); err != nil {
		t.Fatal(err)
	}
	st2.answer(t, "pr", addLib, addReply{rows: []review.ReviewsPR{addRow(addLib, "l")}})
	st2.answer(t, "open", "PROJ-3", addReply{out: "/ws/review-proj-3"})
	adds := again.list()
	if len(adds) != 1 || adds[0].Record != r.ID {
		t.Fatalf("Retry made the add anew under its record: %+v", adds)
	}
	st2.settle(t, adds[0].ID)
	waitRecord(t, ended, r.ID)
	if got := record(t, again, r.ID); got.State != activity.StateDone || got.Text != "Started PROJ-3's review" {
		t.Fatalf("after its Retry: %s %q", got.State, got.Text)
	}
}

// An add whose every card was removed while it ran leaves no record.
func TestReviewAddJobRemoved(t *testing.T) {
	ra, st, ended := jobAdds(t, filepath.Join(t.TempDir(), "activity.json"))
	in := addRequest{Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-4", URLs: []string{addAPI}}}}}
	j, _ := ra.add(in, addBody(t, in))
	c := st.next(t, "pr", addAPI)
	if _, err := ra.forget(addTarget{ID: j.ID}); err != nil {
		t.Fatal(err)
	}
	c.reply <- addReply{rows: []review.ReviewsPR{addRow(addAPI, "a")}}
	st.settle(t, j.ID)
	waitRecord(t, ended, j.Record)
	if _, ok, _ := ra.jobs.Get(j.Record); ok {
		t.Fatal("a removed add kept its record")
	}
	if !reflect.DeepEqual(addState(t, ra, j.ID), []string(nil)) {
		t.Fatal("a removed add is still listed")
	}
}

// Stop pressed while the last card's space is being made, the make finishing all the same: nothing
// was left undone, so the add lands done, its space to open, not stopped.
func TestReviewAddJobStopAfterTheLastStepLandsDone(t *testing.T) {
	ra, st, ended := jobAdds(t, filepath.Join(t.TempDir(), "activity.json"))
	in := addRequest{Start: true, Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-1", URLs: []string{addAPI}}}}}
	j, _ := ra.add(in, addBody(t, in))
	st.answer(t, "pr", addAPI, addReply{rows: []review.ReviewsPR{addRow(addAPI, "a")}})
	c := st.next(t, "open", "PROJ-1")
	if _, err := ra.jobs.Stop(j.Record); err != nil {
		t.Fatal(err)
	}
	c.reply <- addReply{out: "/ws/review-proj-1"}
	st.settle(t, j.ID)
	waitRecord(t, ended, j.Record)
	r := record(t, ra, j.Record)
	if r.State != activity.StateDone || r.Seen || r.Text != "Started PROJ-1's review" || r.Go == nil || r.Go.Label != "Open review space" {
		t.Fatalf("finished after Stop: %s seen %v %q go %+v", r.State, r.Seen, r.Text, r.Go)
	}
	wantState(t, ra, j.ID, "PROJ-1 started | api#301 read (a) → /ws/review-proj-1 ")
}

// A PR of yours is left out of an add as the board leaves it off: never counted, never in a review
// started, a card of only those no card; the end says what was left out, or that nothing was added.
func TestReviewAddLeavesYoursOut(t *testing.T) {
	yours := func(url string) addReply {
		return addReply{rows: []review.ReviewsPR{{URL: url, Title: "y", Mine: true}}}
	}
	theirs := func(url string) addReply { return addReply{rows: []review.ReviewsPR{addRow(url, "t")}} }
	type step struct {
		kind, arg string
		reply     addReply
	}
	cases := []struct {
		name   string
		in     addRequest
		steps  []step
		cards  []string
		end    string
		opened []addStartReq
	}{
		{
			name:  "Add only, your one PR",
			in:    addRequest{Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-9", URLs: []string{addAPI}}}}},
			steps: []step{{"pr", addAPI, yours(addAPI)}},
			cards: []string{"PROJ-9 yours | api#301 yours (y)"},
			end:   "done | Nothing added: that PR is yours, not for review | PROJ-9: Yours · not for review",
		},
		{
			name:  "Add only, yours beside a teammate's",
			in:    addRequest{Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-41", URLs: []string{addAPI, addWeb}}}}},
			steps: []step{{"pr", addAPI, yours(addAPI)}, {"pr", addWeb, theirs(addWeb)}},
			cards: []string{"PROJ-41 read | api#301 yours (y) | web#88 read (t)"},
			end:   "done | Added 1 PR to the review board · 1 of yours left out | PROJ-41: On the review board",
		},
		{
			name: "Add & start review: the review holds theirs alone, a card of yours starts none",
			in: addRequest{Start: true, Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-2", URLs: []string{addAPI, addWeb}}},
				{addGroup: addGroup{Key: "PROJ-3", URLs: []string{addLib}}}}},
			steps: []step{{"pr", addAPI, yours(addAPI)}, {"pr", addWeb, theirs(addWeb)}, {"open", "PROJ-2", addReply{out: "/ws/review-proj-2"}},
				{"pr", addLib, yours(addLib)}},
			cards:  []string{"PROJ-2 started | api#301 yours (y) | web#88 read (t) → /ws/review-proj-2 ", "PROJ-3 yours | lib#5 yours (y)"},
			end:    "done | Started PROJ-2's review · 2 of yours left out | ## | PROJ-2: Review started | PROJ-3: Yours · not for review",
			opened: []addStartReq{{Key: "PROJ-2", URLs: []string{addWeb}}},
		},
		{
			name:  "Add & start review, every PR yours",
			in:    addRequest{Start: true, Groups: []addAsk{{addGroup: addGroup{Key: "PROJ-4", URLs: []string{addAPI, addWeb}}}}},
			steps: []step{{"pr", addAPI, yours(addAPI)}, {"pr", addWeb, yours(addWeb)}},
			cards: []string{"PROJ-4 yours | api#301 yours (y) | web#88 yours (y)"},
			end:   "done | Nothing added: those PRs are yours, not for review | PROJ-4: Yours · not for review",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			ra, st, ended := jobAdds(t, filepath.Join(t.TempDir(), "activity.json"))
			j, err := ra.add(c.in, addBody(t, c.in))
			if err != nil {
				t.Fatal(err)
			}
			for _, s := range c.steps {
				st.answer(t, s.kind, s.arg, s.reply)
			}
			st.settle(t, j.ID)
			waitRecord(t, ended, j.Record)
			wantState(t, ra, j.ID, c.cards...)
			if got := line(record(t, ra, j.Record)); got != c.end {
				t.Errorf("the end:\n%s\nwant:\n%s", got, c.end)
			}
			if !reflect.DeepEqual(st.opened, c.opened) {
				t.Errorf("opened %+v, want %+v", st.opened, c.opened)
			}
		})
	}
}
