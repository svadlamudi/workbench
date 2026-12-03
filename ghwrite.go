//go:build darwin || linux

package main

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
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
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
// refuses, is refused first. gh runs as Workbench runs it (prOps.command's login shell), with exec
// arguments, never a shell's words, a text on its stdin (--body-file -) rather than in an argument,
// and no prompt; gh refusing answers 502 {error} in gh's own words (ghFailure), and while GitHub is
// off, no gh on the login PATH, every route answers 503 {error} (errGitHubOff) before gh would run.
// After a change Workbench forgets what it kept of the PR, its row (GET /api/prs: the drawer, the
// session panel, the PRs tab) and its feedback (GET /api/prs/feedback), so that their next read asks
// GitHub again, and the inbox reads GitHub again at once (inboxAfterChange). Each answers {url, repo,
// number|run, …}, url what it changed on GitHub.
//   - POST /api/github/pr/comment {repo, number, body}: gh pr comment N -R OWNER/NAME --body-file -;
//     {url, repo, number, pr}, url the comment's as gh printed it, else the PR's.
//   - POST /api/github/pr/ready {repo, number}: gh pr ready N -R …, a draft made ready for review
//     (markReady, which the PRs tab's Ready for review runs too, prready.go); {…, already?, ticket?},
//     already when gh found it ready for review already and changed nothing, ticket what became of
//     the PR's ticket (readyTicket, ticketreview.go).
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
	maxGitHubText   = 64 << 10 // bytes of a body
	maxGitHubTitle  = 256      // characters of a pull request's title
	maxGitHubLabel  = 50       // characters of a label, as GitHub takes it
	maxGitHubLabels = 10       // labels an edit adds, or removes
	maxGitHubPeople = 10       // reviewers a card asks, or drops
	maxRunID        = 1<<53 - 1
	ghWriteTimeout  = time.Minute
	// ghNoPrompt keeps gh from asking anything: Workbench runs it with no terminal.
	ghNoPrompt = "GH_PROMPT_DISABLED=1"
)

// ghReviewFlags are the events of a review, as gh_pr_review names them, and gh pr review's flag for
// each.
var ghReviewFlags = map[string]string{"approve": "--approve", "request_changes": "--request-changes", "comment": "--comment"}

// errGitHubOff refuses what would run gh while GitHub is off: the start probe found no gh on the login
// PATH (config.githubOn).
var errGitHubOff = errors.New("GitHub is off: put gh on the login PATH")

var (
	// ghLoginRe is a GitHub account's login, a repository's owner or a reviewer: letters, digits and
	// hyphens, 39 at most, a letter or a digit first.
	ghLoginRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,38}$`)
	// ghRepoNameRe is a repository's name: letters, digits, dots, underscores and hyphens, 100 at most.
	ghRepoNameRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,100}$`)
	// ghTeamRe is a team a review is asked of, ORG/SLUG.
	ghTeamRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$`)
)

func (p *prOps) writeRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/github/pr/comment", p.o.handle(p.handlePRComment))
	mux.HandleFunc("POST /api/github/pr/ready", p.o.handle(p.handlePRReady))
	mux.HandleFunc("POST /api/github/pr/reviewers", p.o.handle(p.handlePRReviewers))
	mux.HandleFunc("POST /api/github/pr/edit", p.o.handle(p.handlePREdit))
	mux.HandleFunc("POST /api/github/run/rerun", p.o.handle(p.handleRunRerun))
	mux.HandleFunc("POST /api/github/pr/review", p.o.handle(p.handlePRReview))
	mux.HandleFunc("GET /api/github/target", p.o.handle(p.handleTarget))
	mux.HandleFunc("POST /api/github/pr/thread/reply", p.o.handle(p.handleThreadReply))
	mux.HandleFunc("POST /api/github/pr/thread/resolve", p.o.handle(p.handleThreadResolve))
}

// ---- requests

// ghRepo checks a repository: OWNER/NAME, on github.com, in GitHub's shapes.
func ghRepo(s string) (string, error) {
	s = strings.TrimSpace(s)
	owner, name, ok := strings.Cut(s, "/")
	if !ok || !ghLoginRe.MatchString(owner) || !ghRepoNameRe.MatchString(name) || name == "." || name == ".." {
		return "", fmt.Errorf("repo %q is not a GitHub repository, OWNER/NAME", s)
	}
	return s, nil
}

// ghPRRequest is the pull request a write names.
type ghPRRequest struct {
	writeAction
	Repo   string `json:"repo"`
	Number int64  `json:"number"`
}

// ghTarget is a pull request a write names, checked.
type ghTarget struct {
	repo   string
	number int64
}

func (req ghPRRequest) check() (ghTarget, error) {
	repo, err := ghRepo(req.Repo)
	if err != nil {
		return ghTarget{}, err
	}
	if req.Number <= 0 || req.Number > math.MaxInt32 {
		return ghTarget{}, fmt.Errorf("number %d is not a pull request's number", req.Number)
	}
	return ghTarget{repo: repo, number: req.Number}, nil
}

// url is the pull request's page.
func (pr ghTarget) url() string {
	return "https://github.com/" + pr.repo + "/pull/" + strconv.FormatInt(pr.number, 10)
}

// name names the pull request as a card does: OWNER/NAME#N.
func (pr ghTarget) name() string { return pr.repo + "#" + strconv.FormatInt(pr.number, 10) }

// args are gh's arguments of a command about the pull request: the command's words, its number and
// -R its repo.
func (pr ghTarget) args(words ...string) []string {
	return append(words, strconv.FormatInt(pr.number, 10), "-R", pr.repo)
}

// written is a write's answer about the pull request, before what the write adds.
func (pr ghTarget) written() ghWritten {
	return ghWritten{URL: pr.url(), Repo: pr.repo, Number: pr.number}
}

// ghLabels checks labels, name naming them: at most maxGitHubLabels, each of 1 to maxGitHubLabel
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
		case n > maxGitHubLabel:
			return nil, fmt.Errorf("%s: label %q is %d characters, at most %d", name, l, n, maxGitHubLabel)
		case !slices.Contains(out, l):
			out = append(out, l)
		}
	}
	return out, nil
}

// ghReviewers checks reviewers, name naming them: at most maxGitHubPeople, each a login or a team,
// ORG/SLUG.
func ghReviewers(name string, people []string) ([]string, error) {
	if len(people) > maxGitHubPeople {
		return nil, fmt.Errorf("%s: %d reviewers, at most %d", name, len(people), maxGitHubPeople)
	}
	var out []string
	for _, who := range people {
		if !ghLoginRe.MatchString(who) && !ghTeamRe.MatchString(who) {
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
	Ticket  *readyMove `json:"ticket,omitempty"`  // what Ready for review did with the ticket of the pull request (readyTicket)
}

// ---- the routes

type ghCommentRequest struct {
	ghPRRequest
	Body string `json:"body"`
}

func (p *prOps) handlePRComment(w http.ResponseWriter, r *http.Request) {
	applyWrite(w, r, p.o.s, "gh_pr_comment", p.prComment)
}

// prComment comments on the pull request a card names, as POST /api/github/pr/comment says.
func (p *prOps) prComment(ctx context.Context, body []byte) writeDone {
	req, err := decodeWrite[ghCommentRequest](body, "gh_pr_comment")
	var pr ghTarget
	if err == nil {
		pr, err = req.check()
	}
	if err == nil {
		err = writeText("body", req.Body, maxGitHubText)
	}
	if err != nil {
		return writeFail(http.StatusBadRequest, "", err)
	}
	out, failed := p.write(ctx, "comment", pr.repo, pr.url(), append(pr.args("pr", "comment"), "--body-file", "-"), req.Body)
	if failed != nil {
		return *failed
	}
	answer, text := pr.written(), "Commented on "+pr.name()
	answer.PR = pr.url()
	if line := headLine(string(out.stdout)); strings.HasPrefix(strings.ToLower(line), strings.ToLower(pr.url()+"#issuecomment-")) {
		answer.URL = line
		text += ": " + line
	}
	return writeOK(answer, text)
}

func (p *prOps) handlePRReady(w http.ResponseWriter, r *http.Request) {
	applyWrite(w, r, p.o.s, "gh_pr_ready", p.prReady)
}

// prReady marks the pull request a card names ready for review, as POST /api/github/pr/ready says.
func (p *prOps) prReady(ctx context.Context, body []byte) writeDone {
	req, err := decodeWrite[ghPRRequest](body, "gh_pr_ready")
	var pr ghTarget
	if err == nil {
		pr, err = req.check()
	}
	if err != nil {
		return writeFail(http.StatusBadRequest, "", err)
	}
	return p.markReady(ctx, pr)
}

// markReady marks a pull request a route checked ready for review, the agent's card's or the PRs
// tab's (prready.go): one gh finds ready already it leaves as it is, saying so on stderr, which the
// answer and the outcome say too. Then it follows the pull request's ticket on the board and in Jira
// (readyTicket), which the answer's ticket and the outcome say.
func (p *prOps) markReady(ctx context.Context, pr ghTarget) writeDone {
	out, failed := p.write(ctx, "ready", pr.repo, pr.url(), pr.args("pr", "ready"), "")
	if failed != nil {
		return *failed
	}
	answer := pr.written()
	answer.Ticket = p.readyTicket(ctx, pr.url())
	var words string
	if answer.Ticket != nil {
		words = answer.Ticket.Text
	}
	if bytes.Contains(out.stderr, []byte(`already "ready for review"`)) {
		answer.Already = true
		return writeOK(answer, pr.name()+" was ready for review already: nothing changed"+words)
	}
	return writeOK(answer, "Marked "+pr.name()+" ready for review"+words)
}

type ghReviewersRequest struct {
	ghPRRequest
	Add    []string `json:"add"`
	Remove []string `json:"remove"`
}

func (p *prOps) handlePRReviewers(w http.ResponseWriter, r *http.Request) {
	applyWrite(w, r, p.o.s, "gh_pr_reviewers", p.prReviewers)
}

// prReviewers asks reviewers of the pull request a card names, or stops asking them, as POST
// /api/github/pr/reviewers says.
func (p *prOps) prReviewers(ctx context.Context, body []byte) writeDone {
	req, err := decodeWrite[ghReviewersRequest](body, "gh_pr_reviewers")
	var pr ghTarget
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
		return writeFail(http.StatusBadRequest, "", err)
	}
	args := pr.args("pr", "edit")
	if len(add) > 0 {
		args = append(args, "--add-reviewer", strings.Join(add, ","))
	}
	if len(remove) > 0 {
		args = append(args, "--remove-reviewer", strings.Join(remove, ","))
	}
	if _, failed := p.write(ctx, "reviewers", pr.repo, pr.url(), args, ""); failed != nil {
		return *failed
	}
	answer := pr.written()
	answer.Added, answer.Removed = add, remove
	text := "Changed the reviewers of " + pr.name() + ": + " + strings.Join(add, ", ") + ", − " + strings.Join(remove, ", ")
	switch {
	case len(remove) == 0:
		text = "Asked " + andList(add) + " to review " + pr.name()
	case len(add) == 0:
		text = "Removed " + andList(remove) + " from the reviewers of " + pr.name()
	}
	return writeOK(answer, text)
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
	pr                    ghTarget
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
		title, err := writeLine("title", *req.Title, maxGitHubTitle)
		if err != nil {
			return e, err
		}
		e.args, e.changed, e.change = append(e.args, "--title", title), append(e.changed, "title"), append(e.change, "title")
	}
	if req.Body != nil {
		if err := writeText("body", *req.Body, maxGitHubText); err != nil {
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
		e.args, e.change = append(e.args, "--add-label", strings.Join(add, ",")), append(e.change, labelsWords("+", add))
	}
	if len(remove) > 0 {
		e.args, e.change = append(e.args, "--remove-label", strings.Join(remove, ",")), append(e.change, labelsWords("−", remove))
	}
	if len(add)+len(remove) > 0 {
		e.changed = append(e.changed, "labels")
	}
	if len(e.changed) == 0 {
		return e, errors.New("nothing to change: name a title, a body or labels")
	}
	return e, nil
}

func (p *prOps) handlePREdit(w http.ResponseWriter, r *http.Request) {
	applyWrite(w, r, p.o.s, "gh_pr_edit", p.prEdit)
}

// prEdit edits the pull request a card names, as POST /api/github/pr/edit says.
func (p *prOps) prEdit(ctx context.Context, body []byte) writeDone {
	req, err := decodeWrite[ghEditRequest](body, "gh_pr_edit")
	var e ghEdit
	if err == nil {
		e, err = req.check()
	}
	if err != nil {
		return writeFail(http.StatusBadRequest, "", err)
	}
	if _, failed := p.write(ctx, "edit", e.pr.repo, e.pr.url(), e.args, e.body); failed != nil {
		return *failed
	}
	answer := e.pr.written()
	answer.Changed = e.changed
	return writeOK(answer, "Edited "+e.pr.name()+": "+strings.Join(e.change, ", "))
}

type ghRerunRequest struct {
	writeAction
	Repo string `json:"repo"`
	Run  int64  `json:"run"`
}

func (p *prOps) handleRunRerun(w http.ResponseWriter, r *http.Request) {
	applyWrite(w, r, p.o.s, "gh_run_rerun", p.runRerun)
}

// runRerun reruns the failed jobs of the workflow run a card names, as POST /api/github/run/rerun
// says.
func (p *prOps) runRerun(ctx context.Context, body []byte) writeDone {
	req, err := decodeWrite[ghRerunRequest](body, "gh_run_rerun")
	var repo string
	if err == nil {
		repo, err = ghRepo(req.Repo)
	}
	if err == nil && (req.Run <= 0 || req.Run > maxRunID) {
		err = fmt.Errorf("run %d is not a workflow run's ID", req.Run)
	}
	if err != nil {
		return writeFail(http.StatusBadRequest, "", err)
	}
	run := strconv.FormatInt(req.Run, 10)
	if _, failed := p.write(ctx, "rerun", repo, "", []string{"run", "rerun", run, "-R", repo, "--failed"}, ""); failed != nil {
		return *failed
	}
	answer := ghWritten{URL: "https://github.com/" + repo + "/actions/runs/" + run, Repo: repo, Run: req.Run}
	return writeOK(answer, "Reran the failed jobs of run "+run+" in "+repo+": "+answer.URL)
}

type ghReviewRequest struct {
	ghPRRequest
	Event string `json:"event"`
	Body  string `json:"body"`
}

// ghReviewWords are what a review does, by its event, as its card says and GitHub refuses it on the
// user's own pull request; a comment GitHub takes there.
var ghReviewWords = map[string]struct{ done, own string }{
	"approve":         {"Approved", "approve"},
	"request_changes": {"Requested changes on", "request changes on"},
	"comment":         {"Left a review comment on", ""},
}

func (p *prOps) handlePRReview(w http.ResponseWriter, r *http.Request) {
	applyWrite(w, r, p.o.s, "gh_pr_review", p.prReview)
}

// prReview reviews the pull request a card names, as POST /api/github/pr/review says. What GitHub said
// of the pull request (its row, kept or read now) tells whose it is: an approval of the user's own, or
// a request for changes on it, which GitHub refuses, is refused before gh runs.
func (p *prOps) prReview(ctx context.Context, body []byte) writeDone {
	req, err := decodeWrite[ghReviewRequest](body, "gh_pr_review")
	var pr ghTarget
	if err == nil {
		pr, err = req.check()
	}
	flag, ok := ghReviewFlags[req.Event]
	switch {
	case err != nil:
	case !ok:
		err = fmt.Errorf("event %q is not one of %s", req.Event, strings.Join(slices.Sorted(maps.Keys(ghReviewFlags)), ", "))
	case req.Body != "" || req.Event != "approve":
		err = writeText("body", req.Body, maxGitHubText)
	}
	if err != nil {
		return writeFail(http.StatusBadRequest, "", err)
	}
	if failed := p.gitHubOff(); failed != nil {
		return *failed
	}
	if failed := p.checkRepo(ctx, pr.repo); failed != nil {
		return *failed
	}
	words := ghReviewWords[req.Event]
	row := p.get(ctx, pr.url(), false)
	own := row.Error == "" && row.ViewerDidAuthor
	if own && words.own != "" {
		return writeFail(http.StatusBadRequest, "", fmt.Errorf("GitHub does not let you %s your own pull request", words.own))
	}
	args := append(pr.args("pr", "review"), flag)
	if req.Body != "" {
		args = append(args, "--body-file", "-")
	}
	if _, failed := p.write(ctx, "review", pr.repo, pr.url(), args, req.Body); failed != nil {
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
	return writeOK(answer, words.done+" "+whose+pr.name())
}

// ghOut is what a gh command printed.
type ghOut struct {
	stdout, stderr []byte
}

// checkRepo refuses a write to a repository Workbench does not write to from the card the write
// applies (writeScopeOf): one it does not know (knownRepo), or for a workspace's card one not of that
// workspace (workspaceRepos), in the user's words; nil for one it writes to.
func (p *prOps) checkRepo(ctx context.Context, repo string) *writeDone {
	scope := writeScopeOf(ctx)
	if p.writesTo(ctx, scope, repo) {
		return nil
	}
	err := fmt.Errorf("Workbench only writes to the repos of the pull requests it tracks and of the clones it works in; %s is neither", repo)
	switch {
	case scope.tab:
		err = fmt.Errorf("Workbench only writes to the repos of the pull requests it tracks, of the clones it works in and of this workspace; %s is none of them", repo)
	case scope.workspace:
		err = fmt.Errorf("From a workspace's Agent tab, Workbench only writes to that workspace's repos: those of the pull requests its ticket's ledger entry records and of the clones it works in; %s is neither", repo)
	}
	done := writeFail(http.StatusBadRequest, "", err)
	return &done
}

// writesTo reports whether Workbench writes to a repository from a card of scope: one it knows, or
// for a workspace's card one of that workspace's, whatever its case; from a workspace's PRs tab
// (tab), either.
func (p *prOps) writesTo(ctx context.Context, scope writeScope, repo string) bool {
	ours := func() bool {
		return slices.ContainsFunc(p.workspaceRepos(ctx, scope.root), func(r string) bool { return strings.EqualFold(r, repo) })
	}
	switch {
	case scope.tab:
		return p.knownRepo(ctx, repo) || ours()
	case !scope.workspace:
		return p.knownRepo(ctx, repo)
	}
	return ours()
}

// gitHubOff refuses a write while GitHub is off (errGitHubOff, 503); nil while it is on.
func (p *prOps) gitHubOff() *writeDone {
	if p.o.s.cfg.githubOn() {
		return nil
	}
	done := writeFail(http.StatusServiceUnavailable, "", errGitHubOff)
	return &done
}

// write runs a write the route checked: refused while GitHub is off (gitHubOff), and for a repo
// Workbench does not know (checkRepo); else gh with args and text on its stdin ("" for none),
// answering what it printed, or its failure in gh's words (502); once it went through, what Workbench
// keeps of the pull request at prURL ("" for none) is forgotten and the inbox reads GitHub again
// (changedOnGitHub).
func (p *prOps) write(ctx context.Context, action, repo, prURL string, args []string, text string) (ghOut, *writeDone) {
	if failed := p.gitHubOff(); failed != nil {
		return ghOut{}, failed
	}
	if failed := p.checkRepo(ctx, repo); failed != nil {
		return ghOut{}, failed
	}
	out, err := p.ghWrite(ctx, args, text)
	if err != nil {
		done := writeFail(http.StatusBadGateway, "", err)
		return ghOut{}, &done
	}
	slog.Info("github write", "action", action, "repo", repo, "pr", prURL)
	p.changedOnGitHub(prURL)
	return out, nil
}

// ghWrite runs a gh command that changes GitHub, in a PR slot, as Workbench runs gh (command: the
// login shell, the arguments as they are), with no prompt, text on its stdin ("" for none), and
// answers what it printed, or why it failed in gh's words (ghFailure).
func (p *prOps) ghWrite(ctx context.Context, args []string, text string) (ghOut, error) {
	p.slots <- struct{}{}
	defer func() { <-p.slots }()
	ctx, cancel := context.WithTimeout(ctx, ghWriteTimeout)
	defer cancel()
	var stdout, stderr bytes.Buffer
	cmd := p.o.command(ctx, append([]string{"gh"}, args...)...)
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
		return ghOut{}, errors.New(ghFailure(inboxHost, errNoGHAnswer, stderr.Bytes(), err))
	}
	return ghOut{stdout: stdout.Bytes(), stderr: stderr.Bytes()}, nil
}

// ghTargetView is GET /api/github/target's answer: the repository, whether Workbench knows it, and for
// one it knows, the pull request named, as GET /api/prs reads it.
type ghTargetView struct {
	Repo  string    `json:"repo"`
	Known bool      `json:"known"`
	PR    *prStatus `json:"pr,omitempty"`
}

// handleTarget tells a card of a write what it writes to before Apply: whether Workbench writes to the
// repository from that card (writesTo: one it knows, or of the workspace for a workspace's card, which
// conv names), which a write is refused for otherwise, and the pull request as GitHub has it, whose
// author and whether it is the user's own, a draft or open. 503 while GitHub is off.
func (p *prOps) handleTarget(w http.ResponseWriter, r *http.Request) {
	if !p.o.s.cfg.githubOn() {
		httpErr(w, http.StatusServiceUnavailable, errGitHubOff)
		return
	}
	q := r.URL.Query()
	repo, err := ghRepo(q.Get("repo"))
	var number int64
	if n := q.Get("number"); err == nil && n != "" {
		if number, err = strconv.ParseInt(n, 10, 64); err != nil || number <= 0 || number > math.MaxInt32 {
			err = fmt.Errorf("number %q is not a pull request's number", n)
		}
	}
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	var scope writeScope
	if conv := q.Get("conv"); conv != "" {
		a := agentsOf(p.o.s)
		var c *agentConv
		if a != nil {
			a.mu.Lock()
			if c = a.conversations()[conv]; c != nil {
				scope = c.scopeOf()
			}
			a.mu.Unlock()
		}
		if c == nil {
			httpErr(w, http.StatusNotFound, errors.New("unknown conversation"))
			return
		}
	}
	view := ghTargetView{Repo: repo, Known: p.writesTo(r.Context(), scope, repo)}
	if view.Known && number > 0 {
		row := p.get(r.Context(), ghTarget{repo: repo, number: number}.url(), false)
		view.PR = &row
	}
	writeJSON(w, view)
}

// changedOnGitHub forgets what Workbench keeps of a pull request it changed, its row and its feedback,
// so that the next read asks GitHub again, and has the inbox read GitHub again; a rerun names no pull
// request ("").
func (p *prOps) changedOnGitHub(prURL string) {
	if prURL != "" {
		p.statuses.forget(prURL)
		p.feedback.forget(prURL)
	}
	inboxAfterChange(p.o.s)
}

// ---- the repos Workbench knows

// knownRepo reports whether Workbench knows a repository, OWNER/NAME on github.com, whatever its case:
// one of the pull requests it holds (prRepos), else one a clone it works in has for origin
// (cloneRepos).
func (p *prOps) knownRepo(ctx context.Context, repo string) bool {
	same := func(r string) bool { return strings.EqualFold(r, repo) }
	return slices.ContainsFunc(p.prRepos(), same) || slices.ContainsFunc(p.cloneRepos(ctx), same)
}

// prRepos are the repositories of the pull requests Workbench holds, OWNER/NAME on github.com: those
// the ledger and its archive record, the inbox's last fetch and the history's.
func (p *prOps) prRepos() []string {
	var archive ledger
	var urls []string
	for _, t := range slices.Concat(p.ledgerTickets(), archive.read(filepath.Join(p.o.s.cfg.ticketsDir(), "archive"))) {
		for _, r := range t.Repos {
			urls = append(urls, r.PR)
		}
	}
	if ib := historyInboxOf(p.o.s); ib != nil {
		ib.loadOnce.Do(ib.loadCache)
		ib.mu.Lock()
		if held := ib.held; held != nil {
			for _, rows := range [][]inboxRow{held.Mine, held.Requested, held.Replied, held.Quiet} {
				for _, row := range rows {
					urls = append(urls, row.URL)
				}
			}
			for _, ev := range held.Activity {
				urls = append(urls, ev.URL)
			}
		}
		ib.mu.Unlock()
	}
	if h := historyOpsOf(p.o.s); h != nil {
		h.loadOnce.Do(h.loadCache)
		h.mu.Lock()
		for _, pr := range h.held.Merged {
			urls = append(urls, pr.URL)
		}
		for _, rv := range h.held.Reviews {
			urls = append(urls, rv.URL)
		}
		h.mu.Unlock()
	}
	var out []string
	for _, u := range urls {
		if !validPRURL(u) {
			continue
		}
		if host, owner, repo, _ := prParts(u); host == inboxHost {
			out = append(out, owner+"/"+repo)
		}
	}
	return out
}

// cloneRepos are the repositories of the clones Workbench works in, as their origin names them on
// github.com: ticket_cwd, the main clones (<clones_dir>/<repo>, and the clone a ledger repo's
// worktree belongs to, cloneOf), and each project that is a clone.
func (p *prOps) cloneRepos(ctx context.Context) []string {
	dirs := map[string]bool{p.o.s.cfg.ticketCwd(): true}
	if ents, err := os.ReadDir(p.o.srcDir); err == nil {
		for _, e := range ents {
			if e.IsDir() && !strings.HasPrefix(e.Name(), ".") {
				dirs[filepath.Join(p.o.srcDir, e.Name())] = true
			}
		}
	}
	for _, t := range p.ledgerTickets() {
		for name, r := range t.Repos {
			if safeKey(name) {
				dirs[p.o.cloneOf(ctx, name, expandHome(r.Worktree))] = true
			}
		}
	}
	p.o.s.mu.Lock()
	for _, pr := range p.o.s.projects {
		dirs[pr.cfg.Path] = true
	}
	p.o.s.mu.Unlock()
	return originRepos(ctx, dirs)
}

// workspaceRepos are the repositories of the workspace at root, OWNER/NAME on github.com: those of the
// pull requests its ticket's ledger entry records (workspaceOf: a ticket's space, or a PR space's
// own), and those of the clones it works in, as their origin names them: root when it is a repo, each
// repo of the project at root, each worktree the ledger entry records and the clone it belongs to
// (cloneOf). None for a root that is no workspace's.
func (p *prOps) workspaceRepos(ctx context.Context, root string) []string {
	if root == "" {
		return nil
	}
	root = filepath.Clean(root)
	var out []string
	dirs := map[string]bool{}
	w, _ := p.workspaceOf(root)
	for _, name := range slices.Sorted(maps.Keys(w.repos)) {
		r := w.repos[name]
		if validPRURL(r.PR) {
			if host, owner, repo, _ := prParts(r.PR); host == inboxHost {
				out = append(out, owner+"/"+repo)
			}
		}
		if wt := expandHome(r.Worktree); wt != "" {
			dirs[wt] = true
		}
		if safeKey(name) {
			dirs[p.o.cloneOf(ctx, name, expandHome(r.Worktree))] = true
		}
	}
	if _, err := os.Lstat(filepath.Join(root, ".git")); err == nil {
		dirs[root] = true
	}
	var here []*project
	p.o.s.mu.Lock()
	for _, pr := range p.o.s.projects {
		if pr.cfg.Path == root {
			here = append(here, pr)
		}
	}
	p.o.s.mu.Unlock()
	for _, pr := range here {
		pr.mu.RLock()
		for rel := range pr.git {
			dirs[filepath.Join(root, rel)] = true
		}
		pr.mu.RUnlock()
	}
	return append(out, originRepos(ctx, dirs)...)
}

// originRepos are the repositories on github.com, OWNER/NAME, that the origins of dirs name, those that
// are directories ("" is none).
func originRepos(ctx context.Context, dirs map[string]bool) []string {
	var out []string
	for _, dir := range slices.Sorted(maps.Keys(dirs)) {
		if slug, ok := originRepo(ctx, dir); ok {
			out = append(out, slug)
		}
	}
	return out
}

// originRepo is the repository on github.com, OWNER/NAME, that the origin of the git repo at dir
// names; false for a directory that is no repo, a repo with no origin, or an origin elsewhere.
func originRepo(ctx context.Context, dir string) (string, bool) {
	if dir == "" || !isDir(dir) {
		return "", false
	}
	origin, err := gitRead(ctx, dir, "remote", "get-url", "origin")
	if err != nil {
		return "", false
	}
	if slug, err := repoSlug(origin); err == nil && strings.Count(slug, "/") == 1 {
		return slug, true
	}
	return "", false
}

// gitRead runs a read-only git command in dir, without optional locks, so that a status never
// rewrites the index of a checkout someone works in, and with git's hooks off (gitNoHooks), as a
// diff refreshes the index all the same.
func gitRead(ctx context.Context, dir string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-c", gitNoHooks, "-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_OPTIONAL_LOCKS=0")
	out, err := cmd.Output()
	return strings.TrimSpace(string(out)), err
}

// writeScopeOf is whose card a write's context applies; the board's for a context that names none.
func writeScopeOf(ctx context.Context) writeScope {
	s, _ := ctx.Value(writeScopeKey{}).(writeScope)
	return s
}

// readyMove is what Ready for review did with the ticket of the pull request it marked (readyTicket):
// its key, its status on the board after it, its other open PRs still drafts, which hold it back,
// whether the user chose to leave its issue as it is, its issue's walk to the review status, or why
// the ticket could not move, and text, all that in words for the toast.
type readyMove struct {
	Key    string     `json:"key"`
	Status string     `json:"status"`
	Drafts []string   `json:"drafts,omitempty"`
	Leave  bool       `json:"leave,omitempty"`
	Error  string     `json:"error,omitempty"`
	Jira   *mergeStep `json:"jira,omitempty"`
	Text   string     `json:"text,omitempty"`

	goal string // the review status its issue walked to
}

// words says what Ready for review did with the ticket, following its own words: " · Jira: In
// Progress → In Review", or why its issue did not move.
func (m *readyMove) words() string {
	switch {
	case len(m.Drafts) > 0:
		return fmt.Sprintf(" · %s waits for %s, still a draft, before Jira moves", m.Key, andList(m.Drafts))
	case m.Error != "":
		return fmt.Sprintf(" · %s did not move: %s", m.Key, strings.TrimRight(m.Error, ". "))
	case m.Leave:
		return " · Jira left as it is, as you chose"
	case m.Jira == nil:
		return ""
	case !m.Jira.ok():
		return fmt.Sprintf(" · Jira could not move %s to %s: %s", m.Key, m.goal, strings.TrimRight(m.Jira.Output, ". "))
	case len(m.Jira.Statuses) > 1:
		return " · Jira: " + strings.Join(m.Jira.Statuses, " → ")
	}
	return " · Jira: " + m.Jira.Output
}

// writeScope is whose card a write applies: a workspace's, at root, or the board's or the Today page's
// (workspace false), which write to any repo Workbench knows; or, with tab, no card's but a click on
// the PRs tab of the workspace at root, which writes to any repo Workbench knows and to the
// workspace's own (ghthread.go, reviewgithub.go).
type writeScope struct {
	workspace bool
	root      string
	tab       bool
}

const inboxHost = "github.com"
