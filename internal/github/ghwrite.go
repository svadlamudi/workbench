//go:build darwin || linux

package github

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/writes"
)

// The GitHub writes of the agent's cards (agent.go's gh_* actions), which the user applies with a
// click on the Agent tab beside the board, the Today page or a workspace, never the agent itself,
// registered with the ticket routes beside GET /api/prs: a route per action, named after it as the
// Jira writes are (jirawrite.go), ?conv=<conversation>&ref=<proposal> naming the card it applies, once
// (applyWrite, agentapply.go), each taking the card's action as a JSON object of its fields alone and
// recording how it went as the card's outcome, in words. A route checks every field before gh runs,
// refusing the request whole (400 {error}): the repo is OWNER/NAME on github.com, in GitHub's shapes,
// and one Workbench knows (knownRepo), or for a workspace's card one of that workspace's
// (workspaceRepos), else the refusal says so in the user's words; a number or a run is a
// positive integer; logins, teams and labels have GitHub's shapes; a text is UTF-8 of at most 64 KiB;
// and a review that approves the user's own pull request, or requests changes on it, which GitHub
// refuses, is refused first. gh runs as Workbench runs it (PROps.command's login shell), with exec
// arguments, never a shell's words, a text on its stdin (--body-file -) rather than in an argument,
// and no prompt; gh refusing answers 502 {error} in gh's own words (GHFailure), and while GitHub is
// off, no gh on the login PATH, every route answers 503 {error} (ErrGitHubOff) before gh would run.
// After a change Workbench forgets what it kept of the PR, its row (GET /api/prs: the drawer, the
// session panel, the PRs tab) and its feedback (GET /api/prs/feedback), so that their next read asks
// GitHub again, and the inbox reads GitHub again at once (inboxAfterChange). Each answers {url, repo,
// number|run, …}, url what it changed on GitHub.
//   - POST /api/github/pr/comment {repo, number, body}: gh pr comment N -R OWNER/NAME --body-file -;
//     {url, repo, number, pr}, url the comment's as gh printed it, else the PR's.
//   - POST /api/github/pr/ready {repo, number}: gh pr ready N -R …, a draft made ready for review
//     (markReady, which the PRs tab's Ready for review runs too, prready.go); {…, already?, ticket?},
//     already when gh found it ready for review already and changed nothing, ticket what became of
//     the PR's ticket (ReadyTicket, ticketreview.go).
//   - POST /api/github/pr/reviewers {repo, number, add?, remove?}: gh pr edit N -R … --add-reviewer a,b
//     --remove-reviewer c; {…, added?, removed?}.
//   - POST /api/github/pr/edit {repo, number, title?, body?, add_labels?, remove_labels?}: gh pr edit N
//     -R … --title T --body-file - --add-label a,b --remove-label c; {…, changed}.
//   - POST /api/github/run/rerun {repo, run}: gh run rerun RUN -R … --failed, the failed jobs alone;
//     {url, repo, run}, url the run's.
//   - POST /api/github/pr/review {repo, number, event, body?}: gh pr review N -R … --approve,
//     --request-changes or --comment, the body (needed but to approve) by --body-file -; {…, event}.
//   - GET /api/github/target?repo=OWNER/NAME&number=N&conv=: what a card of a write tells before
//     Apply: {repo, known, pr?}, known whether Workbench writes to the repo from that card, one it
//     knows, or of the workspace for a card of a workspace's conversation (conv, which the board's
//     cards need not name; 404 for one not kept), and for one it writes to, pr the pull request's row
//     as GET /api/prs reads it, viewerDidAuthor saying it is the user's own.

const (
	MaxGitHubText   = 64 << 10 // bytes of a body
	MaxGitHubTitle  = 256      // characters of a pull request's title
	MaxGitHubLabel  = 50       // characters of a label, as GitHub takes it
	maxGitHubLabels = 10       // labels an edit adds, or removes
	MaxGitHubPeople = 10       // reviewers a card asks, or drops
	maxRunID        = 1<<53 - 1
	ghWriteTimeout  = time.Minute
	// ghNoPrompt keeps gh from asking anything: Workbench runs it with no terminal.
	ghNoPrompt = "GH_PROMPT_DISABLED=1"
)

// ghReviewFlags are the events of a review, as gh_pr_review names them, and gh pr review's flag for
// each.
var ghReviewFlags = map[string]string{"approve": "--approve", "request_changes": "--request-changes", "comment": "--comment"}

// ErrGitHubOff refuses what would run gh while GitHub is off: the start probe found no gh on the login
// PATH (config.GithubOn).
var ErrGitHubOff = errors.New("GitHub is off: put gh on the login PATH")

var (
	// ghTeamRe is a team a review is asked of, ORG/SLUG.
	ghTeamRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$`)
)

func (p *PROps) writeRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/github/pr/comment", p.o.Handle(p.handlePRComment))
	mux.HandleFunc("POST /api/github/pr/ready", p.o.Handle(p.handlePRReady))
	mux.HandleFunc("POST /api/github/pr/reviewers", p.o.Handle(p.handlePRReviewers))
	mux.HandleFunc("POST /api/github/pr/edit", p.o.Handle(p.handlePREdit))
	mux.HandleFunc("POST /api/github/run/rerun", p.o.Handle(p.handleRunRerun))
	mux.HandleFunc("POST /api/github/pr/review", p.o.Handle(p.handlePRReview))
	mux.HandleFunc("GET /api/github/target", p.o.Handle(p.handleTarget))
	mux.HandleFunc("POST /api/github/pr/thread/reply", p.o.Handle(p.handleThreadReply))
	mux.HandleFunc("POST /api/github/pr/thread/resolve", p.o.Handle(p.handleThreadResolve))
}

// ---- requests

// ghPRRequest is the pull request a write names.
type ghPRRequest struct {
	writes.WriteAction
	Repo   string `json:"repo"`
	Number int64  `json:"number"`
}

// GHTarget is a pull request a write names, checked.
type GHTarget struct {
	Repo   string `json:"-"`
	Number int64  `json:"-"`
}

func (req ghPRRequest) check() (GHTarget, error) {
	repo, err := keys.GHRepo(req.Repo)
	if err != nil {
		return GHTarget{}, err
	}
	if req.Number <= 0 || req.Number > math.MaxInt32 {
		return GHTarget{}, fmt.Errorf("number %d is not a pull request's number", req.Number)
	}
	return GHTarget{Repo: repo, Number: req.Number}, nil
}

// url is the pull request's page.
func (pr GHTarget) url() string {
	return "https://github.com/" + pr.Repo + "/pull/" + strconv.FormatInt(pr.Number, 10)
}

// Name names the pull request as a card does: OWNER/NAME#N.
func (pr GHTarget) Name() string { return pr.Repo + "#" + strconv.FormatInt(pr.Number, 10) }

// args are gh's arguments of a command about the pull request: the command's words, its number and
// -R its repo.
func (pr GHTarget) args(words ...string) []string {
	return append(words, strconv.FormatInt(pr.Number, 10), "-R", pr.Repo)
}

// written is a write's answer about the pull request, before what the write adds.
func (pr GHTarget) written() ghWritten {
	return ghWritten{URL: pr.url(), Repo: pr.Repo, Number: pr.Number}
}

// ghLabels checks labels, name naming them: at most maxGitHubLabels, each of 1 to MaxGitHubLabel
// characters with no comma, quote or control character, as gh takes them in a comma-separated list,
// and no hyphen first, as the page takes them; answered without the spaces around them.
func ghLabels(name string, labels []string) ([]string, error) {
	if len(labels) > maxGitHubLabels {
		return nil, fmt.Errorf("%s: %d labels, at most %d", name, len(labels), maxGitHubLabels)
	}
	var out []string
	for _, l := range labels {
		l = strings.TrimSpace(l)
		n := utf8.RuneCountInString(l)
		switch {
		case l == "" || !utf8.ValidString(l) || strings.ContainsFunc(l, func(r rune) bool { return unicode.IsControl(r) || r == ',' || r == '"' }):
			return nil, fmt.Errorf("%s: label %q must be text without commas or quotes", name, l)
		case strings.HasPrefix(l, "-"):
			return nil, fmt.Errorf("%s: label %q must not start with a hyphen", name, l)
		case n > MaxGitHubLabel:
			return nil, fmt.Errorf("%s: label %q is %d characters, at most %d", name, l, n, MaxGitHubLabel)
		case !slices.Contains(out, l):
			out = append(out, l)
		}
	}
	return out, nil
}

// ghReviewers checks reviewers, name naming them: at most MaxGitHubPeople, each a login or a team,
// ORG/SLUG.
func ghReviewers(name string, people []string) ([]string, error) {
	if len(people) > MaxGitHubPeople {
		return nil, fmt.Errorf("%s: %d reviewers, at most %d", name, len(people), MaxGitHubPeople)
	}
	var out []string
	for _, who := range people {
		if !keys.GHLoginRe.MatchString(who) && !ghTeamRe.MatchString(who) {
			return nil, fmt.Errorf("%s: reviewer %q is not a GitHub login or a team, ORG/SLUG", name, who)
		}
		if !slices.ContainsFunc(out, func(s string) bool { return strings.EqualFold(s, who) }) {
			out = append(out, who)
		}
	}
	return out, nil
}

// bothWays is the first of add found in remove, ignoring case: one change cannot do both.
func bothWays(add, remove []string) (string, bool) {
	for _, a := range add {
		if slices.ContainsFunc(remove, func(r string) bool { return strings.EqualFold(r, a) }) {
			return a, true
		}
	}
	return "", false
}

// ghWritten is a write's answer: the address of what it changed on GitHub, the repo, the pull request
// or the run, and what the write adds.
type ghWritten struct {
	URL     string     `json:"url"`
	Repo    string     `json:"repo"`
	Number  int64      `json:"number,omitempty"`
	Run     int64      `json:"run,omitempty"`
	PR      string     `json:"pr,omitempty"`      // a comment's pull request
	Event   string     `json:"event,omitempty"`   // a review's
	Added   []string   `json:"added,omitempty"`   // the reviewers asked
	Removed []string   `json:"removed,omitempty"` // the reviewers dropped
	Changed []string   `json:"changed,omitempty"` // an edit's fields: title, body, labels
	Already bool       `json:"already,omitempty"` // a pull request ready for review already, which gh left as it was
	Ticket  *ReadyMove `json:"ticket,omitempty"`  // what Ready for review did with the ticket of the pull request (ReadyTicket)
}

// ---- the routes

type ghCommentRequest struct {
	ghPRRequest
	Body string `json:"body"`
}

func (p *PROps) handlePRComment(w http.ResponseWriter, r *http.Request) {
	agentrun.ApplyCardWrite(w, r, p.o.S, "gh_pr_comment", p.prComment)
}

// prComment comments on the pull request a card names, as POST /api/github/pr/comment says.
func (p *PROps) prComment(ctx context.Context, body []byte) writes.WriteDone {
	req, err := writes.DecodeWrite[ghCommentRequest](body, "gh_pr_comment")
	var pr GHTarget
	if err == nil {
		pr, err = req.check()
	}
	if err == nil {
		err = writes.WriteText("body", req.Body, MaxGitHubText)
	}
	if err != nil {
		return writes.WriteFail(http.StatusBadRequest, "", err)
	}
	out, failed := p.Write(ctx, "comment", pr.Repo, pr.url(), append(pr.args("pr", "comment"), "--body-file", "-"), req.Body)
	if failed != nil {
		return *failed
	}
	answer, text := pr.written(), "Commented on "+pr.Name()
	answer.PR = pr.url()
	if line := textx.HeadLine(string(out.Stdout)); strings.HasPrefix(strings.ToLower(line), strings.ToLower(pr.url()+"#issuecomment-")) {
		answer.URL = line
		text += ": " + line
	}
	return writes.WriteOK(answer, text)
}

func (p *PROps) handlePRReady(w http.ResponseWriter, r *http.Request) {
	agentrun.ApplyCardWrite(w, r, p.o.S, "gh_pr_ready", p.prReady)
}

// prReady marks the pull request a card names ready for review, as POST /api/github/pr/ready says.
func (p *PROps) prReady(ctx context.Context, body []byte) writes.WriteDone {
	req, err := writes.DecodeWrite[ghPRRequest](body, "gh_pr_ready")
	var pr GHTarget
	if err == nil {
		pr, err = req.check()
	}
	if err != nil {
		return writes.WriteFail(http.StatusBadRequest, "", err)
	}
	return p.markReady(ctx, pr)
}

// markReady marks a pull request a route checked ready for review, the agent's card's or the PRs
// tab's (prready.go): one gh finds ready already it leaves as it is, saying so on stderr, which the
// answer and the outcome say too. Then it follows the pull request's ticket on the board and in Jira
// (ReadyTicket), which the answer's ticket and the outcome say.
func (p *PROps) markReady(ctx context.Context, pr GHTarget) writes.WriteDone {
	out, failed := p.Write(ctx, "ready", pr.Repo, pr.url(), pr.args("pr", "ready"), "")
	if failed != nil {
		return *failed
	}
	answer := pr.written()
	answer.Ticket = p.ReadyTicket(ctx, pr.url())
	var words string
	if answer.Ticket != nil {
		words = answer.Ticket.Text
	}
	if bytes.Contains(out.stderr, []byte(`already "ready for review"`)) {
		answer.Already = true
		return writes.WriteOK(answer, pr.Name()+" was ready for review already: nothing changed"+words)
	}
	return writes.WriteOK(answer, "Marked "+pr.Name()+" ready for review"+words)
}

type ghReviewersRequest struct {
	ghPRRequest
	Add    []string `json:"add"`
	Remove []string `json:"remove"`
}

func (p *PROps) handlePRReviewers(w http.ResponseWriter, r *http.Request) {
	agentrun.ApplyCardWrite(w, r, p.o.S, "gh_pr_reviewers", p.prReviewers)
}

// prReviewers asks reviewers of the pull request a card names, or stops asking them, as POST
// /api/github/pr/reviewers says.
func (p *PROps) prReviewers(ctx context.Context, body []byte) writes.WriteDone {
	req, err := writes.DecodeWrite[ghReviewersRequest](body, "gh_pr_reviewers")
	var pr GHTarget
	var add, remove []string
	if err == nil {
		pr, err = req.check()
	}
	if err == nil {
		add, err = ghReviewers("add", req.Add)
	}
	if err == nil {
		remove, err = ghReviewers("remove", req.Remove)
	}
	if err == nil {
		if who, both := bothWays(add, remove); both {
			err = fmt.Errorf("reviewer %q is both added and removed", who)
		} else if len(add)+len(remove) == 0 {
			err = errors.New("nothing to change: add or remove a reviewer")
		}
	}
	if err != nil {
		return writes.WriteFail(http.StatusBadRequest, "", err)
	}
	args := pr.args("pr", "edit")
	if len(add) > 0 {
		args = append(args, "--add-reviewer", strings.Join(add, ","))
	}
	if len(remove) > 0 {
		args = append(args, "--remove-reviewer", strings.Join(remove, ","))
	}
	if _, failed := p.Write(ctx, "reviewers", pr.Repo, pr.url(), args, ""); failed != nil {
		return *failed
	}
	answer := pr.written()
	answer.Added, answer.Removed = add, remove
	text := "Changed the reviewers of " + pr.Name() + ": + " + strings.Join(add, ", ") + ", − " + strings.Join(remove, ", ")
	switch {
	case len(remove) == 0:
		text = "Asked " + textx.AndList(add) + " to review " + pr.Name()
	case len(add) == 0:
		text = "Removed " + textx.AndList(remove) + " from the reviewers of " + pr.Name()
	}
	return writes.WriteOK(answer, text)
}

type ghEditRequest struct {
	ghPRRequest
	Title        *string  `json:"title"`
	Body         *string  `json:"body"`
	AddLabels    []string `json:"add_labels"`
	RemoveLabels []string `json:"remove_labels"`
}

// ghEdit is a pull request's edit checked: the pull request, gh's arguments, the body to send on
// stdin, the fields changed, and in words, as the card's title says them.
type ghEdit struct {
	pr                    GHTarget
	args, changed, change []string
	body                  string
}

// check checks an edit and makes gh's arguments.
func (req ghEditRequest) check() (ghEdit, error) {
	var e ghEdit
	var err error
	if e.pr, err = req.ghPRRequest.check(); err != nil {
		return e, err
	}
	e.args = e.pr.args("pr", "edit")
	if req.Title != nil {
		title, err := writes.WriteLine("title", *req.Title, MaxGitHubTitle)
		if err != nil {
			return e, err
		}
		e.args, e.changed, e.change = append(e.args, "--title", title), append(e.changed, "title"), append(e.change, "title")
	}
	if req.Body != nil {
		if err := writes.WriteText("body", *req.Body, MaxGitHubText); err != nil {
			return e, err
		}
		e.args, e.body, e.changed, e.change = append(e.args, "--body-file", "-"), *req.Body, append(e.changed, "body"), append(e.change, "description")
	}
	add, err := ghLabels("add_labels", req.AddLabels)
	if err != nil {
		return e, err
	}
	remove, err := ghLabels("remove_labels", req.RemoveLabels)
	if err != nil {
		return e, err
	}
	if label, both := bothWays(add, remove); both {
		return e, fmt.Errorf("label %q is both added and removed", label)
	}
	if len(add) > 0 {
		e.args, e.change = append(e.args, "--add-label", strings.Join(add, ",")), append(e.change, writes.LabelsWords("+", add))
	}
	if len(remove) > 0 {
		e.args, e.change = append(e.args, "--remove-label", strings.Join(remove, ",")), append(e.change, writes.LabelsWords("−", remove))
	}
	if len(add)+len(remove) > 0 {
		e.changed = append(e.changed, "labels")
	}
	if len(e.changed) == 0 {
		return e, errors.New("nothing to change: name a title, a body or labels")
	}
	return e, nil
}

func (p *PROps) handlePREdit(w http.ResponseWriter, r *http.Request) {
	agentrun.ApplyCardWrite(w, r, p.o.S, "gh_pr_edit", p.prEdit)
}

// prEdit edits the pull request a card names, as POST /api/github/pr/edit says.
func (p *PROps) prEdit(ctx context.Context, body []byte) writes.WriteDone {
	req, err := writes.DecodeWrite[ghEditRequest](body, "gh_pr_edit")
	var e ghEdit
	if err == nil {
		e, err = req.check()
	}
	if err != nil {
		return writes.WriteFail(http.StatusBadRequest, "", err)
	}
	if _, failed := p.Write(ctx, "edit", e.pr.Repo, e.pr.url(), e.args, e.body); failed != nil {
		return *failed
	}
	answer := e.pr.written()
	answer.Changed = e.changed
	return writes.WriteOK(answer, "Edited "+e.pr.Name()+": "+strings.Join(e.change, ", "))
}

type ghRerunRequest struct {
	writes.WriteAction
	Repo string `json:"repo"`
	Run  int64  `json:"run"`
}

func (p *PROps) handleRunRerun(w http.ResponseWriter, r *http.Request) {
	agentrun.ApplyCardWrite(w, r, p.o.S, "gh_run_rerun", p.runRerun)
}

// runRerun reruns the failed jobs of the workflow run a card names, as POST /api/github/run/rerun
// says.
func (p *PROps) runRerun(ctx context.Context, body []byte) writes.WriteDone {
	req, err := writes.DecodeWrite[ghRerunRequest](body, "gh_run_rerun")
	var repo string
	if err == nil {
		repo, err = keys.GHRepo(req.Repo)
	}
	if err == nil && (req.Run <= 0 || req.Run > maxRunID) {
		err = fmt.Errorf("run %d is not a workflow run's ID", req.Run)
	}
	if err != nil {
		return writes.WriteFail(http.StatusBadRequest, "", err)
	}
	run := strconv.FormatInt(req.Run, 10)
	if _, failed := p.Write(ctx, "rerun", repo, "", []string{"run", "rerun", run, "-R", repo, "--failed"}, ""); failed != nil {
		return *failed
	}
	answer := ghWritten{URL: "https://github.com/" + repo + "/actions/runs/" + run, Repo: repo, Run: req.Run}
	return writes.WriteOK(answer, "Reran the failed jobs of run "+run+" in "+repo+": "+answer.URL)
}

type ghReviewRequest struct {
	ghPRRequest
	Event string `json:"event"`
	Body  string `json:"body"`
}

// GHReviewWords are what a review does, by its event, as its card says and GitHub refuses it on the
// user's own pull request; a comment GitHub takes there.
var GHReviewWords = map[string]struct {
	done, Own string `json:"-"`
}{
	"approve":         {"Approved", "approve"},
	"request_changes": {"Requested changes on", "request changes on"},
	"comment":         {"Left a review comment on", ""},
}

func (p *PROps) handlePRReview(w http.ResponseWriter, r *http.Request) {
	agentrun.ApplyCardWrite(w, r, p.o.S, "gh_pr_review", p.prReview)
}

// prReview reviews the pull request a card names, as POST /api/github/pr/review says. What GitHub said
// of the pull request (its row, kept or read now) tells whose it is: an approval of the user's own, or
// a request for changes on it, which GitHub refuses, is refused before gh runs.
func (p *PROps) prReview(ctx context.Context, body []byte) writes.WriteDone {
	req, err := writes.DecodeWrite[ghReviewRequest](body, "gh_pr_review")
	var pr GHTarget
	if err == nil {
		pr, err = req.check()
	}
	flag, ok := ghReviewFlags[req.Event]
	switch {
	case err != nil:
	case !ok:
		err = fmt.Errorf("event %q is not one of %s", req.Event, strings.Join(slices.Sorted(maps.Keys(ghReviewFlags)), ", "))
	case req.Body != "" || req.Event != "approve":
		err = writes.WriteText("body", req.Body, MaxGitHubText)
	}
	if err != nil {
		return writes.WriteFail(http.StatusBadRequest, "", err)
	}
	if failed := p.gitHubOff(); failed != nil {
		return *failed
	}
	if failed := p.checkRepo(ctx, pr.Repo); failed != nil {
		return *failed
	}
	words := GHReviewWords[req.Event]
	row := p.Get(ctx, pr.url(), false)
	own := row.Error == "" && row.ViewerDidAuthor
	if own && words.Own != "" {
		return writes.WriteFail(http.StatusBadRequest, "", fmt.Errorf("GitHub does not let you %s your own pull request", words.Own))
	}
	args := append(pr.args("pr", "review"), flag)
	if req.Body != "" {
		args = append(args, "--body-file", "-")
	}
	if _, failed := p.Write(ctx, "review", pr.Repo, pr.url(), args, req.Body); failed != nil {
		return *failed
	}
	whose := ""
	switch {
	case own:
		whose = "your own "
	case row.Error == "" && row.Author != "":
		whose = row.Author + "'s "
	}
	answer := pr.written()
	answer.Event = req.Event
	return writes.WriteOK(answer, words.done+" "+whose+pr.Name())
}

// ghOut is what a gh command printed.
type ghOut struct {
	Stdout, stderr []byte `json:"-"`
}

// checkRepo refuses a write to a repository Workbench does not write to from the card the write
// applies (writeScopeOf): one it does not know (knownRepo), or for a workspace's card one not of that
// workspace (workspaceRepos), in the user's words; nil for one it writes to.
func (p *PROps) checkRepo(ctx context.Context, repo string) *writes.WriteDone {
	scope := writeScopeOf(ctx)
	if p.writesTo(ctx, scope, repo) {
		return nil
	}
	err := fmt.Errorf("Workbench only writes to the repos of the pull requests it tracks and of the clones it works in; %s is neither", repo)
	switch {
	case scope.Tab:
		err = fmt.Errorf("Workbench only writes to the repos of the pull requests it tracks, of the clones it works in and of this workspace; %s is none of them", repo)
	case scope.Workspace:
		err = fmt.Errorf("From a workspace's Agent tab, Workbench only writes to that workspace's repos: those of the pull requests its ticket's ledger entry records and of the clones it works in; %s is neither", repo)
	}
	done := writes.WriteFail(http.StatusBadRequest, "", err)
	return &done
}

// writesTo reports whether Workbench writes to a repository from a card of scope: one it knows, or
// for a workspace's card one of that workspace's, whatever its case; from a workspace's PRs tab
// (tab), either.
func (p *PROps) writesTo(ctx context.Context, scope writes.WriteScope, repo string) bool {
	ours := func() bool {
		return slices.ContainsFunc(p.WorkspaceRepos(ctx, scope.Root), func(r string) bool { return strings.EqualFold(r, repo) })
	}
	switch {
	case scope.Tab:
		return p.knownRepo(ctx, repo) || ours()
	case !scope.Workspace:
		return p.knownRepo(ctx, repo)
	}
	return ours()
}

// gitHubOff refuses a write while GitHub is off (ErrGitHubOff, 503); nil while it is on.
func (p *PROps) gitHubOff() *writes.WriteDone {
	if p.o.S.Cfg.GithubOn() {
		return nil
	}
	done := writes.WriteFail(http.StatusServiceUnavailable, "", ErrGitHubOff)
	return &done
}

// Write runs a write the route checked: refused while GitHub is off (gitHubOff), and for a repo
// Workbench does not know (checkRepo); else gh with args and text on its stdin ("" for none),
// answering what it printed, or its failure in gh's words (502); once it went through, what Workbench
// keeps of the pull request at prURL ("" for none) is forgotten and the inbox reads GitHub again
// (ChangedOnGitHub).
func (p *PROps) Write(ctx context.Context, action, repo, prURL string, args []string, text string) (ghOut, *writes.WriteDone) {
	if failed := p.gitHubOff(); failed != nil {
		return ghOut{}, failed
	}
	if failed := p.checkRepo(ctx, repo); failed != nil {
		return ghOut{}, failed
	}
	out, err := p.ghWrite(ctx, args, text)
	if err != nil {
		done := writes.WriteFail(http.StatusBadGateway, "", err)
		return ghOut{}, &done
	}
	slog.Info("github write", "action", action, "repo", repo, "pr", prURL)
	p.ChangedOnGitHub(prURL)
	return out, nil
}

// ghWrite runs a gh command that changes GitHub, in a PR slot, as Workbench runs gh (command: the
// login shell, the arguments as they are), with no prompt, text on its stdin ("" for none), and
// answers what it printed, or why it failed in gh's words (GHFailure).
func (p *PROps) ghWrite(ctx context.Context, args []string, text string) (ghOut, error) {
	p.Slots <- struct{}{}
	defer func() { <-p.Slots }()
	ctx, cancel := context.WithTimeout(ctx, ghWriteTimeout)
	defer cancel()
	var stdout, stderr bytes.Buffer
	cmd := p.o.Command(ctx, append([]string{"gh"}, args...)...)
	cmd.Env = append(slices.Clone(cmd.Env), ghNoPrompt)
	if text != "" {
		cmd.Stdin = strings.NewReader(text)
	}
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	switch {
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		return ghOut{}, fmt.Errorf("gh timed out after %s", ghWriteTimeout)
	case err != nil:
		return ghOut{}, errors.New(GHFailure(InboxHost, ErrNoGHAnswer, stderr.Bytes(), err))
	}
	return ghOut{Stdout: stdout.Bytes(), stderr: stderr.Bytes()}, nil
}

// GHTargetView is GET /api/github/target's answer: the repository, whether Workbench knows it, and for
// one it knows, the pull request named, as GET /api/prs reads it.
type GHTargetView struct {
	Repo  string    `json:"repo"`
	Known bool      `json:"known"`
	PR    *PRStatus `json:"pr,omitempty"`
}

// handleTarget tells a card of a write what it writes to before Apply: whether Workbench writes to the
// repository from that card (writesTo: one it knows, or of the workspace for a workspace's card, which
// conv names), which a write is refused for otherwise, and the pull request as GitHub has it, whose
// author and whether it is the user's own, a draft or open. 503 while GitHub is off.
func (p *PROps) handleTarget(w http.ResponseWriter, r *http.Request) {
	if !p.o.S.Cfg.GithubOn() {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, ErrGitHubOff)
		return
	}
	q := r.URL.Query()
	repo, err := keys.GHRepo(q.Get("repo"))
	var number int64
	if n := q.Get("number"); err == nil && n != "" {
		if number, err = strconv.ParseInt(n, 10, 64); err != nil || number <= 0 || number > math.MaxInt32 {
			err = fmt.Errorf("number %q is not a pull request's number", n)
		}
	}
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	var scope writes.WriteScope
	if conv := q.Get("conv"); conv != "" {
		found := false
		if a := agentrun.AgentHostOf(p.o.S); a != nil {
			scope, found = a.ConvScope(conv)
		}
		if !found {
			httpx.HTTPErr(w, http.StatusNotFound, errors.New("unknown conversation"))
			return
		}
	}
	view := GHTargetView{Repo: repo, Known: p.writesTo(r.Context(), scope, repo)}
	if view.Known && number > 0 {
		row := p.Get(r.Context(), GHTarget{Repo: repo, Number: number}.url(), false)
		view.PR = &row
	}
	httpx.WriteJSON(w, view)
}

// ChangedOnGitHub forgets what Workbench keeps of a pull request it changed, or that changed as it
// asked (a merge run's PR GitHub reports merged), its row and its feedback, so that the next read asks
// GitHub again, and has the inbox read GitHub again; a rerun names no pull request ("").
func (p *PROps) ChangedOnGitHub(prURL string) {
	if prURL != "" {
		p.Statuses.forget(prURL)
		p.Feedback.forget(prURL)
	}
	inboxAfterChange(p.o.S)
}

// ---- the repos Workbench knows

// knownRepo reports whether Workbench knows a repository, OWNER/NAME on github.com, whatever its case:
// one of the pull requests it holds (prRepos), else one a clone it works in has for origin
// (cloneRepos).
func (p *PROps) knownRepo(ctx context.Context, repo string) bool {
	same := func(r string) bool { return strings.EqualFold(r, repo) }
	return slices.ContainsFunc(p.prRepos(), same) || slices.ContainsFunc(p.cloneRepos(ctx), same)
}

// prRepos are the repositories of the pull requests Workbench holds, OWNER/NAME on github.com: those
// the ledger and its archive record, the inbox's last fetch and the history's.
func (p *PROps) prRepos() []string {
	var archive ledgerpkg.Ledger
	var urls []string
	for _, t := range slices.Concat(p.ledgerTickets(), archive.Read(filepath.Join(p.o.S.Cfg.EffectiveTicketsDir(), "archive"))) {
		for _, r := range t.Repos {
			urls = append(urls, r.PR)
		}
	}
	if ib := HistoryInboxOf(p.o.S); ib != nil {
		ib.LoadOnce.Do(ib.loadCache)
		ib.Mu.Lock()
		if held := ib.Held; held != nil {
			for _, rows := range [][]InboxRow{held.Mine, held.Requested, held.Replied, held.Quiet} {
				for _, row := range rows {
					urls = append(urls, row.URL)
				}
			}
			for _, ev := range held.Activity {
				urls = append(urls, ev.URL)
			}
		}
		ib.Mu.Unlock()
	}
	if h, ok := HistoryBySrv.Load(p.o.S); ok {
		if h, ok := h.(interface{ HeldPRURLs() []string }); ok {
			urls = append(urls, h.HeldPRURLs()...)
		}
	}
	var out []string
	for _, u := range urls {
		if !keys.ValidPRURL(u) {
			continue
		}
		if host, owner, repo, _ := keys.PRParts(u); host == InboxHost {
			out = append(out, owner+"/"+repo)
		}
	}
	return out
}

// cloneRepos are the repositories of the clones Workbench works in, as their origin names them on
// github.com: ticket_cwd, the main clones (<clones_dir>/<repo>, and the clone a ledger repo's
// worktree belongs to, CloneOf), and each project that is a clone.
func (p *PROps) cloneRepos(ctx context.Context) []string {
	dirs := map[string]bool{p.o.S.Cfg.EffectiveTicketCwd(): true}
	if ents, err := os.ReadDir(p.o.SrcDir); err == nil {
		for _, e := range ents {
			if e.IsDir() && !strings.HasPrefix(e.Name(), ".") {
				dirs[filepath.Join(p.o.SrcDir, e.Name())] = true
			}
		}
	}
	for _, t := range p.ledgerTickets() {
		for name, r := range t.Repos {
			if keys.SafeKey(name) {
				dirs[p.o.CloneOf(ctx, name, fsx.ExpandHome(r.Worktree))] = true
			}
		}
	}
	p.o.S.Mu.Lock()
	for _, pr := range p.o.S.Projects {
		dirs[pr.Cfg.Path] = true
	}
	p.o.S.Mu.Unlock()
	return originRepos(ctx, dirs)
}

// WorkspaceRepos are the repositories of the workspace at root, OWNER/NAME on github.com: those of the
// pull requests its ticket's ledger entry records (workspaceOf: a ticket's space, or a PR space's
// own), and those of the clones it works in, as their origin names them: root when it is a repo, each
// repo of the project at root, each worktree the ledger entry records and the clone it belongs to
// (CloneOf). None for a root that is no workspace's.
func (p *PROps) WorkspaceRepos(ctx context.Context, root string) []string {
	if root == "" {
		return nil
	}
	root = filepath.Clean(root)
	var out []string
	dirs := map[string]bool{}
	w, _ := p.WorkspaceOf(root)
	for _, name := range slices.Sorted(maps.Keys(w.Repos)) {
		r := w.Repos[name]
		if keys.ValidPRURL(r.PR) {
			if host, owner, repo, _ := keys.PRParts(r.PR); host == InboxHost {
				out = append(out, owner+"/"+repo)
			}
		}
		if wt := fsx.ExpandHome(r.Worktree); wt != "" {
			dirs[wt] = true
		}
		if keys.SafeKey(name) {
			dirs[p.o.CloneOf(ctx, name, fsx.ExpandHome(r.Worktree))] = true
		}
	}
	if _, err := os.Lstat(filepath.Join(root, ".git")); err == nil {
		dirs[root] = true
	}
	var here []*server.Project
	p.o.S.Mu.Lock()
	for _, pr := range p.o.S.Projects {
		if pr.Cfg.Path == root {
			here = append(here, pr)
		}
	}
	p.o.S.Mu.Unlock()
	for _, pr := range here {
		pr.Mu.RLock()
		for rel := range pr.Git {
			dirs[filepath.Join(root, rel)] = true
		}
		pr.Mu.RUnlock()
	}
	return append(out, originRepos(ctx, dirs)...)
}

// originRepos are the repositories on github.com, OWNER/NAME, that the origins of dirs name, those that
// are directories ("" is none).
func originRepos(ctx context.Context, dirs map[string]bool) []string {
	var out []string
	for _, dir := range slices.Sorted(maps.Keys(dirs)) {
		if slug, ok := OriginRepo(ctx, dir); ok {
			out = append(out, slug)
		}
	}
	return out
}

// OriginRepo is the repository on github.com, OWNER/NAME, that the origin of the git repo at dir
// names; false for a directory that is no repo, a repo with no origin, or an origin elsewhere.
func OriginRepo(ctx context.Context, dir string) (string, bool) {
	if dir == "" || !fsx.IsDir(dir) {
		return "", false
	}
	origin, err := tickettool.GitRead(ctx, dir, "remote", "get-url", "origin")
	if err != nil {
		return "", false
	}
	if slug, err := keys.RepoSlug(origin); err == nil && strings.Count(slug, "/") == 1 {
		return slug, true
	}
	return "", false
}

// writeScopeOf is whose card a write's context applies; the board's for a context that names none.
func writeScopeOf(ctx context.Context) writes.WriteScope {
	s, _ := ctx.Value(writes.WriteScopeKey{}).(writes.WriteScope)
	return s
}

// ReadyMove is what Ready for review did with the ticket of the pull request it marked (ReadyTicket):
// its key, its status on the board after it, its other open PRs still drafts, which hold it back,
// whether the user chose to leave its issue as it is, its issue's walk to the review status, or why
// the ticket could not move, and text, all that in words for the toast.
type ReadyMove struct {
	Key    string            `json:"key"`
	Status string            `json:"status"`
	Drafts []string          `json:"drafts,omitempty"`
	Leave  bool              `json:"leave,omitempty"`
	Error  string            `json:"error,omitempty"`
	Jira   *writes.MergeStep `json:"jira,omitempty"`
	Text   string            `json:"text,omitempty"`

	goal string // the review status its issue walked to
}

// words says what Ready for review did with the ticket, following its own words: " · Jira: In
// Progress → In Review", or why its issue did not move.
func (m *ReadyMove) words() string {
	switch {
	case len(m.Drafts) > 0:
		return fmt.Sprintf(" · %s waits for %s, still a draft, before Jira moves", m.Key, textx.AndList(m.Drafts))
	case m.Error != "":
		return fmt.Sprintf(" · %s did not move: %s", m.Key, strings.TrimRight(m.Error, ". "))
	case m.Leave:
		return " · Jira left as it is, as you chose"
	case m.Jira == nil:
		return ""
	case !m.Jira.OK():
		return fmt.Sprintf(" · Jira could not move %s to %s: %s", m.Key, m.goal, strings.TrimRight(m.Jira.Output, ". "))
	case len(m.Jira.Statuses) > 1:
		return " · Jira: " + strings.Join(m.Jira.Statuses, " → ")
	}
	return " · Jira: " + m.Jira.Output
}

const InboxHost = "github.com"

// HistoryBySrv holds GitHub's part of each server's history, whose PRs' repos the GitHub writes know
// (ghwrite.go).
var HistoryBySrv server.PerServer // *server -> *historyOps
