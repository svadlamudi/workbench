//go:build darwin || linux

package agent

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/walkthrough"
	"github.com/svadlamudi/workbench/internal/writes"
)

// creates counts the creates twg ran.
func creates(calls [][]string) int {
	n := 0
	for _, c := range calls {
		if len(c) >= 3 && slices.Equal(c[:3], []string{"jira", "workitem", "create"}) {
			n++
		}
	}
	return n
}

// A card applies once, whatever the page does: a second apply of it is refused (409) and runs
// nothing, in another tab or after a reload alike, whether the first went through or is still on its
// way. While its write runs, the conversation shows the card being applied, which the agent is told
// of, and refuses the page's outcome for it; once the write ends the route records how it went
// itself, though the page that asked left, as the conversation's last message, which the agent's next
// turn is told.
func TestWriteCardAppliesOnce(t *testing.T) {
	e, log := newJiraWriteEnv(t)
	testkit.WriteFile(t, filepath.Join(e.Root, "space-DEMO"), "")
	body := map[string]any{"project": "DEMO", "type": "Task", "summary": "Export the board"}
	card := ticketEnvNewCard(e, t, agentScopeBoard)
	if rec := e.ApplyCard(t, "/api/jira/create", card, body); rec.Code != http.StatusOK {
		t.Fatalf("the first apply: %d %s", rec.Code, rec.Body)
	}
	testkit.WriteFile(t, filepath.Join(e.Root, "next-key"), "DEMO-22")
	todo := e.Srv.Cfg.EffectiveJiraWorkflow().LaneName(keys.StatusTodo)
	rec := e.ApplyCard(t, "/api/jira/create", card, body)
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusConflict ||
		got["error"] != "this card was applied already: Created DEMO-21, in "+todo+": https://example.atlassian.net/browse/DEMO-21" {
		t.Errorf("applied again: %d %s", rec.Code, rec.Body)
	}
	if n := creates(testkit.ArgsOf(testkit.StandInCalls(t, log))); n != 1 {
		t.Errorf("one card made %d creates", n)
	}

	// a slow create, its page gone midway, applied meanwhile from another tab
	slow := filepath.Join(e.Root, "slow-create")
	testkit.WriteFile(t, slow, "")
	card = ticketEnvNewCard(e, t, agentScopeBoard)
	ctx, leave := context.WithCancel(context.Background())
	req := httptest.NewRequest("POST", "/api/jira/create?"+url.Values{"conv": {card.Conv}, "ref": {card.Ref}}.Encode(), strings.NewReader(`{"project":"DEMO","type":"Task","summary":"Export the board"}`)).WithContext(ctx)
	req.Header.Set("Content-Type", "application/json")
	first := httptest.NewRecorder()
	done := make(chan struct{})
	go func() { defer close(done); e.Mux.ServeHTTP(first, req) }()
	if !testkit.Eventually(10*time.Second, func() bool { return ticketEnvOutcomeOf(e, t, card).Applying }) {
		t.Fatal("the card does not show it is being applied")
	}
	view := testkit.Decode[agentView](t, testkit.Call(t, e.Mux, "GET", "/api/agent/session?id="+card.Conv, nil))
	if m := view.Messages[len(view.Messages)-1]; m.Role != agentApplied || m.Ref != card.Ref || !m.Applying || !strings.Contains(string(m.Action), `"action":"jira_create"`) {
		t.Errorf("another tab sees %+v", m)
	}
	if got := agentOutcomeLine(ticketEnvOutcomeOf(e, t, card)); !strings.HasSuffix(got, ", which Workbench is applying still: a later message says how it went") {
		t.Errorf("the agent is told %q", got)
	}
	rec = e.ApplyCard(t, "/api/jira/create", card, body)
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusConflict || got["error"] != "this card is being applied already" {
		t.Errorf("applied from another tab meanwhile: %d %s", rec.Code, rec.Body)
	}
	for _, o := range []map[string]any{{"ok": false, "result": "Workbench did not answer: Failed to fetch"}, {"dismissed": true}} {
		o["id"], o["ref"], o["action"] = card.Conv, card.Ref, map[string]any{"action": "jira_create", "project": "DEMO", "type": "Task", "summary": "Export the board"}
		if rec := testkit.Call(t, e.Mux, "POST", "/api/agent/applied", o); rec.Code != http.StatusConflict {
			t.Errorf("the page's outcome %v while it is applied: %d %s", o, rec.Code, rec.Body)
		}
	}
	later := agentrun.AgentMessage{ID: textx.RandomHex(4), Role: walkthrough.AgentAnswer, Text: "Meanwhile, PROJ-1040 is in review.", At: time.Now()}
	a := agentsOf(e.Srv)
	a.mu.Lock()
	a.conversations()[card.Conv].Messages = append(a.conversations()[card.Conv].Messages, later)
	a.mu.Unlock()
	leave()
	if err := os.Remove(slow); err != nil {
		t.Fatal(err)
	}
	<-done
	if first.Code != http.StatusOK {
		t.Errorf("the create whose page left: %d %s", first.Code, first.Body)
	}
	a.mu.Lock()
	c := a.conversations()[card.Conv]
	last, pending := c.Messages[len(c.Messages)-1], c.pending()
	a.mu.Unlock()
	if last.Ref != card.Ref || last.Applying || last.OK == nil || !*last.OK || last.Text != "Created DEMO-22, in "+todo+": https://example.atlassian.net/browse/DEMO-22" {
		t.Errorf("the outcome recorded %+v", last)
	}
	if len(pending) != 1 || pending[0].Ref != card.Ref || !strings.HasSuffix(agentOutcomeLine(pending[0]), ": Created DEMO-22, in "+todo+": https://example.atlassian.net/browse/DEMO-22") {
		t.Errorf("the agent's next turn is told %+v", pending)
	}
	if n := creates(testkit.ArgsOf(testkit.StandInCalls(t, log))); n != 2 {
		t.Errorf("two cards made %d creates", n)
	}
}

// A write applies a card the query names, of a conversation whose scope offers it, else it is refused
// before anything runs: no card named (400), a conversation not kept (404), a ref naming no answer of
// it (400), a task space's (400), or a card dismissed (409); a question's card applies. Where the
// Agent tab is off, no card can name one (503).
func TestWriteCardRefusals(t *testing.T) {
	e, log := newJiraWriteEnv(t)
	body := map[string]any{"key": "DEMO-11", "body": "Looks good"}
	taskRoot := filepath.Join(e.Spaces, "task-invoice-csv")
	testkit.WriteFile(t, filepath.Join(taskRoot, agentTaskFile), "# Get the CSV spec for invoices\n")
	task := ticketEnvNewCardIn(e, t, "task-invoice-csv", taskRoot, "")
	question := ticketEnvNewCardIn(e, t, "t-1", filepath.Join(e.Spaces, "T-1"), agentKindQuestion)
	dismissed := ticketEnvNewCard(e, t, agentScopeBoard)
	if rec := testkit.Call(t, e.Mux, "POST", "/api/agent/applied", map[string]any{"id": dismissed.Conv, "ref": dismissed.Ref, "dismissed": true,
		"action": map[string]any{"action": "jira_comment", "key": "DEMO-11", "body": "Looks good"}}); rec.Code != http.StatusOK {
		t.Fatalf("a dismissal: %d %s", rec.Code, rec.Body)
	}
	board := ticketEnvNewCard(e, t, agentScopeBoard)
	for _, c := range []struct {
		route string
		code  int
		error string
	}{
		{"/api/jira/comment", http.StatusBadRequest, "name the card the write applies"},
		{"/api/jira/comment?conv=" + board.Conv, http.StatusBadRequest, "name the card the write applies"},
		{"/api/jira/comment?conv=" + textx.NewUUID() + "&ref=" + board.Ref, http.StatusNotFound, "unknown conversation"},
		{"/api/jira/comment?conv=" + board.Conv + "&ref=abc", http.StatusBadRequest, "bad ref"},
		{"/api/jira/comment?conv=" + board.Conv + "&ref=0123abcd.0", http.StatusBadRequest, "no proposal of this conversation"},
		{"/api/jira/comment?conv=" + task.Conv + "&ref=" + task.Ref, http.StatusBadRequest, "proposes no jira_comment"},
		{"/api/jira/comment?conv=" + dismissed.Conv + "&ref=" + dismissed.Ref, http.StatusConflict, "this card was dismissed"},
	} {
		rec := testkit.Call(t, e.Mux, "POST", c.route, body)
		if got := testkit.Decode[map[string]string](t, rec); rec.Code != c.code || !strings.Contains(got["error"], c.error) {
			t.Errorf("%s: %d %s, want %d naming %q", c.route, rec.Code, rec.Body, c.code, c.error)
		}
	}
	if calls := testkit.StandInCalls(t, log); len(calls) != 0 {
		t.Errorf("twg ran: %q", testkit.ArgsOf(calls))
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/jira/comment?conv="+question.Conv+"&ref="+question.Ref, body); rec.Code != http.StatusOK {
		t.Errorf("a question's card: %d %s", rec.Code, rec.Body)
	}
	a := agentsOf(e.Srv)
	agentrun.AgentsBySrv.Delete(e.Srv)
	defer agentrun.AgentsBySrv.Store(e.Srv, a)
	if rec := e.ApplyCard(t, "/api/jira/comment", board, body); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("with the Agent tab off: %d %s", rec.Code, rec.Body)
	}
}

// A workspace's Jira card applies as the board's does, once, its outcome recorded in its conversation.
func TestWorkspaceJiraCard(t *testing.T) {
	e, log := newJiraWriteEnv(t)
	card := ticketEnvNewCardIn(e, t, "t-1", filepath.Join(e.Spaces, "T-1"), "")
	body := map[string]any{"key": "DEMO-11", "body": "Looks good"}
	rec := e.ApplyCard(t, "/api/jira/comment", card, body)
	if said := ticketEnvOutcomeOf(e, t, card); rec.Code != http.StatusOK || said.OK == nil || !*said.OK || said.Text != "Commented on DEMO-11" {
		t.Errorf("a workspace's Jira card: %d %s, outcome %+v", rec.Code, rec.Body, said)
	}
	if rec := e.ApplyCard(t, "/api/jira/comment", card, body); rec.Code != http.StatusConflict {
		t.Errorf("applied again: %d %s", rec.Code, rec.Body)
	}
	comments := 0
	for _, c := range testkit.ArgsOf(testkit.StandInCalls(t, log)) {
		if slices.Equal(c[:min(4, len(c))], []string{"jira", "workitem", "comment", "create"}) {
			comments++
		}
	}
	if comments != 1 {
		t.Errorf("one card made %d comments", comments)
	}
}

// The page tells no outcome of a write, which its route records itself: POST /api/agent/applied
// refuses one (409), and any outcome of a card a write claimed, but takes a dismissal of a write's
// card no apply claimed; a question's outcomes that it refuses are left out, the question asked all
// the same.
func TestAppliedTakesNoWriteOutcome(t *testing.T) {
	e := newAgentsEnv(t)
	c := e.create()
	create := map[string]any{"action": "jira_create", "project": "PROJ", "type": "Task", "summary": "Export the board"}
	if rec := e.post("applied", map[string]any{"id": c.ID, "ref": "0123abcd.0", "action": create, "ok": true, "result": "Created PROJ-1045"}); rec.Code != http.StatusConflict ||
		!strings.Contains(rec.Body.String(), "Workbench records how a write to Jira or GitHub went itself") {
		t.Errorf("a write's outcome from the page: %d %s", rec.Code, rec.Body)
	}
	if rec := e.post("applied", map[string]any{"id": c.ID, "ref": "0123abcd.1", "action": create, "dismissed": true}); rec.Code != http.StatusOK {
		t.Errorf("a dismissal: %d %s", rec.Code, rec.Body)
	}
	if rec := e.post("applied", map[string]any{"id": c.ID, "ref": "0123abcd.2", "action": map[string]any{"action": "refresh"}, "ok": true, "result": "Refreshed"}); rec.Code != http.StatusOK {
		t.Errorf("another action's outcome: %d %s", rec.Code, rec.Body)
	}
	e.makeGate()
	v := e.view(e.post("ask", map[string]any{"id": c.ID, "text": "And now?", "applied": []map[string]any{
		{"ref": "0123abcd.3", "action": create, "ok": true, "result": "Created PROJ-1046"},
		{"ref": "0123abcd.4", "action": map[string]any{"action": "open_ticket", "key": "PROJ-1"}, "ok": true, "result": "Showed PROJ-1's details"},
	}}), http.StatusAccepted)
	shut := e.openGate(1)
	e.stream(c.ID, v.Turn)
	shut()
	var refs []string
	for _, m := range e.session(c.ID).Messages {
		if m.Role == agentApplied {
			refs = append(refs, m.Ref)
		}
	}
	if !slices.Equal(refs, []string{"0123abcd.1", "0123abcd.2", "0123abcd.4"}) {
		t.Errorf("the outcomes kept: %q", refs)
	}

	// a card that offered no Apply, dismissed, tells the agent why
	review := map[string]any{"action": "gh_pr_review", "repo": "acme/web", "number": 256, "event": "approve"}
	rec := e.post("applied", map[string]any{"id": c.ID, "ref": "0123abcd.5", "action": review, "dismissed": true, "result": "GitHub does not let you approve your own pull request"})
	if v := testkit.Decode[agentView](t, rec); rec.Code != http.StatusOK || agentOutcomeLine(v.Messages[len(v.Messages)-1]) !=
		`dismissed {"action":"gh_pr_review","event":"approve","number":256,"repo":"acme/web"}, whose card offered no Apply: GitHub does not let you approve your own pull request` {
		t.Errorf("a card refused before Apply, dismissed: %d %s", rec.Code, rec.Body)
	}
}

// A card Workbench was applying when it stopped is read back with its outcome unknown, and that it may
// have gone through, where to look named, as the conversation's last message, which the agent is told.
func TestSettleApplying(t *testing.T) {
	e := newAgentsEnv(t)
	dir := filepath.Join(e.dir, "cfg", "agent")
	no := false
	c := agentConv{ID: textx.NewUUID(), Scope: agentScopeBoard, Agent: walkthrough.AgentClaude, Messages: []agentrun.AgentMessage{
		{ID: "aaaa0001", Role: walkthrough.AgentAnswer, Text: "Two cards."},
		{ID: "bbbb0001", Role: agentApplied, Ref: "aaaa0001.1", Action: json.RawMessage(`{"action":"gh_pr_comment","repo":"acme/api","number":175,"body":"x"}`), OK: &no, Applying: true},
		{ID: "bbbb0002", Role: agentApplied, Ref: "aaaa0001.0", Action: json.RawMessage(`{"action":"jira_comment","key":"PROJ-1040","body":"x"}`), OK: &no, Applying: true},
		{ID: "aaaa0002", Role: walkthrough.AgentAnswer, Text: "Later."},
	}}
	data, err := json.Marshal(c)
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(dir, c.ID+".json"), string(data))
	a := e.agents()
	a.mu.Lock()
	got := a.conversations()[c.ID].Messages
	a.mu.Unlock()
	if len(got) != 4 || got[2].Ref != "aaaa0001.1" || got[3].Ref != "aaaa0001.0" || got[2].Applying || got[3].Applying || *got[2].OK || *got[3].OK ||
		got[2].Text != "Workbench stopped while applying it, so how it went is unknown: it may have gone through. Look in GitHub before asking for it again" ||
		got[3].Text != "Workbench stopped while applying it, so how it went is unknown: it may have gone through. Look in Jira before asking for it again" {
		t.Errorf("settled %+v", got)
	}
}

// What a card's write records of its action is its body, the action the route's, the agent's whole
// up to agentOutcomeMax, its long texts cut past that; a body that is no object records the action
// alone.
func TestAgentCardAction(t *testing.T) {
	for _, c := range []struct {
		action, body, want string
	}{
		{"jira_comment", `{"key":"PROJ-1040","body":"<b>ok</b> & done"}`, `{"action":"jira_comment","body":"<b>ok</b> & done","key":"PROJ-1040"}`},
		{"jira_comment", `{"action":"jira_update","key":"PROJ-1040"}`, `{"action":"jira_comment","key":"PROJ-1040"}`},
		{"gh_pr_ready", `not json`, `{"action":"gh_pr_ready"}`},
		{"jira_comment", `{"key":"PROJ-1040","body":"` + strings.Repeat("x", 2000) + `"}`, `{"action":"jira_comment","body":"` + strings.Repeat("x", 119) + `…","key":"PROJ-1040"}`},
	} {
		if got := string(agentCardAction(c.action, []byte(c.body))); got != c.want {
			t.Errorf("agentCardAction(%s, %.40s) = %.200s\nwant %.200s", c.action, c.body, got, c.want)
		}
	}
}

// How a write went is worded for its card and the agent from its route's answer: a create's key,
// whether the to-do lane, named as the workflow names it, lists it, what went wrong once it was made
// and its address last; a transition's statuses; a link as Jira words it, else as its type reads.
func TestWriteOutcomes(t *testing.T) {
	yes, no := true, false
	const browse = "https://example.atlassian.net/browse/DEMO-21"
	for _, c := range []struct{ got, want string }{
		{jira.JiraCreated{Key: "DEMO-21", URL: browse, Todo: &yes, Lane: "To Do"}.Outcome(), "Created DEMO-21, in To Do: " + browse},
		{jira.JiraCreated{Key: "DEMO-21", URL: browse, Todo: &no, Lane: "To Do"}.Outcome(), "Created DEMO-21, which To Do does not list: " + browse},
		{jira.JiraCreated{Key: "DEMO-21"}.Outcome(), "Created DEMO-21"},
		{jira.JiraCreated{Key: "DEMO-21", URL: browse, Todo: &no, Lane: "To Do", Warning: "created DEMO-21, but could not set its team: twg jira workitem update: The team does not exist"}.Outcome(),
			"Created DEMO-21, which To Do does not list; could not set its team: twg jira workitem update: The team does not exist: " + browse},
		{jira.JiraTransitioned{Key: "DEMO-11", From: "Open", To: "In Review", Moved: true}.Outcome(), "Moved DEMO-11 from Open to In Review in Jira"},
		{jira.JiraTransitioned{Key: "DEMO-11", To: "In Review", Moved: true, Warning: "moved by Review, but reading DEMO-11's status again failed: x"}.Outcome(),
			"Moved DEMO-11 to In Review in Jira; moved by Review, but reading DEMO-11's status again failed: x"},
		{jira.JiraTransitioned{Key: "DEMO-11", From: "Done", To: "Done"}.Outcome(), "DEMO-11 is Done already, so it was not moved"},
		{jira.JiraLinked{Key: "DEMO-11", Target: "DEMO-12", Type: "Blocks", Relation: "is blocked by"}.Outcome(), "Linked DEMO-11: is blocked by DEMO-12"},
		{jira.JiraLinked{Key: "DEMO-11", Target: "DEMO-12", Type: "Duplicate"}.Outcome(), "Linked DEMO-11: duplicates DEMO-12"},
		{jira.JiraLinked{Key: "DEMO-11", Target: "DEMO-12", Type: "Cloners"}.Outcome(), "Linked DEMO-11: clones DEMO-12"},
		{jira.JiraLinked{Key: "DEMO-11", Target: "DEMO-12", Type: "Relates"}.Outcome(), "Linked DEMO-11: relates to DEMO-12"},
		{writes.LabelsWords("+", []string{"ui"}) + " " + writes.LabelsWords("−", []string{"wip", "old"}), "+ label ui − labels wip, old"},
		{textx.UpperFirst("éclair") + textx.UpperFirst(""), "Éclair"},
	} {
		if c.got != c.want {
			t.Errorf("%q\nwant %q", c.got, c.want)
		}
	}
}

// A proposal the page refused is told the agent with the page's reason, whatever JSON the agent wrote,
// once, then its dismissal, so that it can propose it again rightly: by POST /api/agent/applied or
// with the next question.
func TestRefusedProposals(t *testing.T) {
	e := newAgentsEnv(t)
	c := e.create()
	refused := map[string]any{"id": c.ID, "ref": "0123abcd.0", "refused": true, "action": map[string]any{"action": "jira_create", "project": "PROJ", "type": "Task", "summary": "x", "labels": []string{"needs review"}},
		"result": `Jira labels are single words: "needs review" has a space`}
	if rec := e.post("applied", refused); rec.Code != http.StatusOK {
		t.Fatalf("a refusal: %d %s", rec.Code, rec.Body)
	}
	if rec := e.post("applied", refused); rec.Code != http.StatusConflict {
		t.Errorf("a refusal told again: %d %s", rec.Code, rec.Body)
	}
	refused["dismissed"] = true
	if rec := e.post("applied", refused); rec.Code != http.StatusOK {
		t.Errorf("its dismissal: %d %s", rec.Code, rec.Body)
	}
	for _, bad := range []map[string]any{
		{"id": c.ID, "ref": "0123abcd.1", "refused": true, "result": "x"},
		{"id": c.ID, "ref": "0123abcd.1", "refused": true, "result": "x", "action": strings.Repeat("x", agentMaxAction)},
		{"id": c.ID, "ref": "nope", "refused": true, "result": "x", "action": "x"},
	} {
		if rec := e.post("applied", bad); rec.Code != http.StatusBadRequest {
			t.Errorf("a refusal %.80v: %d %s", bad, rec.Code, rec.Body)
		}
	}
	e.makeGate()
	v := e.view(e.post("ask", map[string]any{"id": c.ID, "text": "Try again", "applied": []map[string]any{
		{"ref": "0123abcd.2", "refused": true, "action": "{\"action\": \"jira_delete\", \"key\": PROJ-1040}", "result": "The proposal is not one JSON object"},
		{"ref": "0123abcd.3", "refused": true, "action": map[string]any{"action": "jira_delete", "key": "PROJ-1040"}, "result": `Workbench offers no action "jira_delete"`},
		{"ref": "0123abcd.3", "refused": true, "action": map[string]any{"action": "jira_delete", "key": "PROJ-1040"}, "result": `Workbench offers no action "jira_delete"`},
	}}), http.StatusAccepted)
	shut := e.openGate(1)
	e.stream(c.ID, v.Turn)
	shut()
	var lines []string
	for _, m := range e.session(c.ID).Messages {
		if m.Role == agentApplied {
			lines = append(lines, agentOutcomeLine(m))
		}
	}
	want := []string{
		`proposed {"action":"jira_create","labels":["needs review"],"project":"PROJ","summary":"x","type":"Task"}, which the page refused: Jira labels are single words: "needs review" has a space`,
		`proposed {"action":"jira_create","labels":["needs review"],"project":"PROJ","summary":"x","type":"Task"}, which the page refused: Jira labels are single words: "needs review" has a space; the user dismissed it`,
		`proposed "{\"action\": \"jira_delete\", \"key\": PROJ-1040}", which the page refused: The proposal is not one JSON object`,
		`proposed {"action":"jira_delete","key":"PROJ-1040"}, which the page refused: Workbench offers no action "jira_delete"`,
	}
	if !slices.Equal(lines, want) {
		t.Errorf("the agent is told:\n%s\nwant:\n%s", strings.Join(lines, "\n"), strings.Join(want, "\n"))
	}
}
