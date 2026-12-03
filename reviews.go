//go:build darwin || linux

package main

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"maps"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

// The review routes keep a workspace's code review: comments the reviewer leaves on the lines of its
// changes, and in a ticket's workspace on its QA captures and its docs, sent back to the agent a round
// at a time until a round approves the work.
//   - GET /api/reviews?workspace=&base= is the workspace's review: {workspace, key, round, comments,
//     rounds, edited, committed, beforeHandoff}, key its ticket's ("" for another workspace), round the
//     one being drafted, edited the files the reviewer saved through Workbench since the last round,
//     committed the repos whose commit or PR the ticket's ledger records, and beforeHandoff whether the
//     ticket's work is still to be handed off for review (handedOff), which an approval waits for.
//     First every comment not resolved is anchored again: one whose lines no longer hold its text is
//     looked for within reviewReach lines, its text as it was and then with the white space around
//     its lines trimmed, and moved there; one found nowhere is outdated until its text comes back.
//     The old side is the version of the commit the changes are against, base naming the branch as
//     GET /api/file/base takes it. A comment on a capture is outdated while its capture's bytes are
//     others or it is gone (captureNow); one on a doc is found again in the doc its name finds now,
//     past list numbers, task boxes and line wrapping too, and is outdated while its passage or its
//     doc is gone, or, sent on a QA report, once a later run has reported (docNow).
//   - POST /api/reviews/comments {workspace, file, side, start, end, anchor, hunk?, body} adds a draft
//     comment on lines start-end of the file's new or old side, anchor being their text, but for a
//     file of a ticket workspace's docs folder; {workspace, kind: "media", media: {key, name, shape,
//     x, y, w?, h?, time?, frame?, still?}, body} adds one on a QA capture of the workspace's ticket
//     (reviewmedia.go), and {workspace, kind: "doc", doc: {key, name, quote?, heading?}, start, end,
//     anchor?, body} one on lines of its plan, an nt- item's brief, a QA report or the hand-off
//     (reviewdocs.go), kept outdated on the text sent when the doc no longer has it. Each takes an
//     author?, the name of the agent writing it (reviewAuthorRe, as `workbench review` sends it,
//     reviewcmd.go), kept as the comment's author, which no update changes; none is the person using
//     Workbench. POST /api/reviews/comments/update {workspace, id, body?, start?, end?, anchor?,
//     media?, status?, author?} changes one, media moving the spot of a draft on a capture (one on a
//     doc keeps its passage), status resolved or open, and POST /api/reviews/comments/delete
//     {workspace, id, author?} deletes one: without an author any comment, with one that agent's own
//     alone (403 for another's). POST /api/reviews/comments/reword {workspace, id, instruction}
//     answers how a draft would read reworded by Claude, saving nothing (reviewreword.go).
//   - POST /api/reviews/submit {workspace, verdict, summary?, scope?, updates?, force?, base?, cols?,
//     rows?, author?} sends a round. Verdict changes writes the round's feedback, <KEY>-feedback-<N>.md (the
//     workspace's name in place of a key outside a ticket) in the ticket's space's docs folder, or in
//     docs_dir for a ticket without a space and outside a ticket (newDocsDir, ticketdocs.go), sends
//     the drafts with the comments still open, and tells the agent to address it: the ticket's
//     Claude session as POST /api/tickets/submit reaches it (a new conversation only when the ticket
//     has none), after which the ticket is implementing again, but for one in research, which goes on
//     with its plan, or else the workspace's idle claude terminal. A scope, {repos, files, code, media,
//     plan, reports}, the repos as the Changes view groups files ("" for the workspace's root), keeps
//     the round to the drafts, open comments and edits of those files, or of every file with code, and
//     with media, plan and reports to the comments on captures, on the plan and an nt- item's brief,
//     and on the QA reports and the hand-off, the others waiting for a round of their own; a scope of
//     every kind is none. Its prompt names the changed files the reviewer has sent no feedback on yet,
//     and the file of a round leaving the code out says the code is still being reviewed. The prompt
//     of a round of everything names what it carries when that is a doc's comments or several kinds
//     (carriesOf), and a ticket's is worded as the round goes out, before or after the work is handed
//     off, as the review_round operation says (operations.go). Verdict approve, refused with code,
//     media, plan or reports and before the hand-off, resolves the comments of the files it covers,
//     those on captures and docs too when it covers everything, and tells a ticket's session to commit
//     them and open draft PRs, as the approve operation says and POST /api/tickets/submit does
//     for all of them, after which the ticket is pr-open; with a scope it approves those files
//     alone, which the session commits and pushes while the reviewer goes on with the others, the
//     ticket implementing until it is awaiting review again. Its updates, repo -> amend or
//     follow-up, say how the changes reach the commits a repo has on its branch already. An approval
//     with a scope, updates or a summary puts them in its approval file, <KEY>-approval-<N>.md beside
//     the feedback files, which its prompt names; the rounds take the numbers after the feedback and
//     approval files of both folders, the space's and docs_dir. An approval of everything waits,
//     unless force, while a round asking for changes has not reached the agent. A round that cannot
//     reach the agent now, its claude working, waiting for an answer or starting, is queued, and so is
//     a round submitted while others are. An approval answers as it stands once recorded: a try to
//     send it that failed leaves it queued, conflict failed, and one meeting a claude outside
//     Workbench is the user's to paste there, not queued. With an author, an agent's round, the
//     verdict must be changes (an agent never approves) and the round, which records its author,
//     carries that agent's drafts and comments still open alone: never the user's drafts, open
//     comments or edits, which wait for the user's own round, nor a list of the files still being
//     reviewed; its file names the agent ("Reviewer: <author> (agent)."), and it is numbered, queued,
//     sent and changes the ticket as any round. A round without an author, the user's, carries
//     every author's comments as ever. In every feedback file a comment an agent wrote says so under
//     its heading ("By <author> (agent)."). The user's rounds pass over an agent's rounds, as over
//     those of PR feedback, in naming the files still being reviewed, and never send one again in
//     place of a new one.
//   - POST /api/reviews/deliver {workspace, round?, cols?, rows?}, Send Now, sends the oldest queued
//     round as a submit does, without waiting: into a claude at work too, which runs it once its turn
//     ends (working), though never into one waiting for an answer.
//   - POST /api/reviews/pr-feedback {workspace, ids?, cols?, rows?}, Send to agent, sends the review
//     feedback of a ticket's PRs on GitHub as a round asking for changes (prfeedback.go): its file,
//     <KEY>-feedback-<N>.md where the reviewer's rounds go, quotes the reviewers' comments, and the
//     round goes out, or waits in the queue, as a submitted one does.
//   - GET and POST /api/reviews/github, Submit to GitHub… of a review space, whose drafts are review
//     comments on others' PRs: the drafts picked go to GitHub as one review per PR (reviewgithub.go),
//     each resolved once posted, the review's address kept with it (github), so that no round carries
//     it.
//
// The dispatcher, started with the routes, looks at the queued rounds every reviewEvery and sends
// each workspace's oldest once its agent can take it: its claude idle (as Claude's registry says, or
// its screen where its transcript shows the registry's entry stale: claudescreen.go) and its screen
// asking nothing, or exited and resumed (never a new conversation), and nobody having typed into its
// terminal through Workbench for reviewQuiet.
// Its ticket then changes as after a submit. A claude running outside Workbench is left alone: its
// round stays queued, to go once that claude exits and its conversation is resumed.
//
// A review is one file, <config dir>/reviews/<sha256 of the workspace>.json, replaced through a
// temporary file; the reviewMaxFiles updated last are kept. The routes type into the terminals, so
// they exist where those do.

const (
	reviewMaxComments = 500      // of a review; a resolved one goes to make room for another
	reviewMaxBody     = 16 << 10 // a comment's Markdown
	reviewMaxSummary  = 16 << 10 // a round's
	reviewMaxAnchor   = 64 << 10 // the text of the lines kept with a comment, cut after a line
	reviewMaxHunk     = 1 << 10
	reviewMaxLines    = 1 << 20 // the highest line a comment may name
	reviewMaxEdited   = 500     // files the reviewer saved, listed
	reviewMaxFiles    = 200     // reviews kept
	reviewReach       = 40      // lines above and below its place where a comment's text is looked for
	reviewMaxScope    = 2000    // repos and files a round's scope names
	reviewMaxRest     = 200     // changed files a feedback file lists as still being reviewed
	approvalInfix     = "-approval-"

	reviewEvery    = 10 * time.Second // how often the dispatcher looks at the queued rounds
	reviewQuiet    = 30 * time.Second // how long a terminal goes without input before a queued round is typed into it
	reviewMaxRetry = 10 * time.Minute // the longest wait before a round that failed to go out is tried again
)

// A comment's status. A draft is sent with the next round; an outdated comment's text is gone from
// around its lines.
const (
	reviewDraft     = "draft"
	reviewSubmitted = "submitted"
	reviewResolved  = "resolved"
	reviewOutdated  = "outdated"
)

// A round's verdict, and the one POST /api/reviews/submit asks for to approve.
const (
	verdictChanges  = "changes"
	verdictApproved = "approved"
	verdictApprove  = "approve"
)

// A comment's side: the file as it is, or as it was in the commit its changes are against.
const ()

// How an approval's changes reach the commits a repo has on its branch already: folded into them
// and force-pushed, or committed on top of them.
const (
	updateAmend    = "amend"
	updateFollowUp = "follow-up"
)

var (
	reviewNameRe = regexp.MustCompile(`^[0-9a-f]{64}\.json$`)
	// reviewAuthorRe is the name of an agent leaving review comments, as `workbench review --author` gives it.
	reviewAuthorRe = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)
	// fenceLangs names the code fence language of the extensions that are not one themselves.
	fenceLangs = map[string]string{"yml": "yaml", "md": "markdown", "py": "python", "rb": "ruby", "rs": "rust", "mjs": "js",
		"cjs": "js", "h": "c", "cc": "cpp", "hpp": "cpp", "kt": "kotlin", "tf": "hcl"}
)

func init() {
	routeRegistrars = append(routeRegistrars, registerReviews)
	reviewsOf = func(s *server) reviewNotes {
		if rv, ok := reviewsBySrv.Load(s); ok {
			return rv.(*reviews)
		}
		return nil
	}
}

// reviewsBySrv holds each server's reviews, which its dashboard sums up and its saves tell of.
var reviewsBySrv sync.Map // *server -> *reviews

// registerReviews adds the review routes where terminals are allowed, a round's prompt being typed
// into them, and starts their dispatcher, which stops with Workbench.
func registerReviews(s *server, mux *http.ServeMux) {
	if !s.terminalsAllowed() {
		return
	}
	rv := newReviews(s)
	reviewsBySrv.Store(s, rv)
	mux.HandleFunc("GET /api/reviews", rv.handle(rv.handleGet))
	mux.HandleFunc("POST /api/reviews/comments", rv.handle(rv.handleCreate))
	mux.HandleFunc("POST /api/reviews/comments/update", rv.handle(rv.handleUpdate))
	mux.HandleFunc("POST /api/reviews/comments/delete", rv.handle(rv.handleDelete))
	mux.HandleFunc("POST /api/reviews/comments/reword", rv.handle(rv.handleReword))
	mux.HandleFunc("POST /api/reviews/submit", rv.handle(rv.handleSubmit))
	mux.HandleFunc("POST /api/reviews/deliver", rv.handle(rv.handleDeliver))
	mux.HandleFunc("GET /api/reviews/rounds/changes", rv.handle(rv.handleRoundChanges))
	mux.HandleFunc("GET /api/reviews/rounds/file", rv.handle(rv.handleRoundFile))
	mux.HandleFunc("POST /api/reviews/rounds/outcome", rv.handle(rv.handleOutcome))
	mux.HandleFunc("POST /api/reviews/pr-feedback", rv.handle(rv.handlePRFeedback))
	mux.HandleFunc("GET /api/reviews/github", rv.handle(rv.handleGitHubPlan))
	mux.HandleFunc("POST /api/reviews/github", rv.handle(rv.handleGitHubPost))
	go rv.dispatch(reviewEvery, rv.stop)
	if every := s.cfg.watchPRFeedback(); every > 0 {
		go rv.watchPRFeedback(every, rv.stop)
	}
	s.onStop(func(time.Time) { rv.stopDispatch() })
}

// reviews keeps a server's reviews.
type reviews struct {
	s     *server
	dir   string // where the reviews are kept; "" keeps them in memory only
	now   func() time.Time
	every time.Duration // the first wait before a round that failed to go out is tried again, doubled after each failure
	quiet time.Duration // how long a terminal goes without input before the dispatcher types into it

	maxComments, maxFiles int

	rewordTimeout           time.Duration // how long rewording a draft may take (reviewreword.go)
	rewording, maxRewording int           // the drafts being reworded, and how many may be at once

	stop     chan struct{} // closed to stop the dispatcher
	stopOnce sync.Once
	scanOnce sync.Once // the review files are read once for rounds queued before Workbench started

	mu      sync.Mutex
	byWS    map[string]*review   // by workspace, read on first use; nil for one known to have none
	sending map[string]bool      // the workspaces a submit runs for
	queued  map[string]bool      // the workspaces with queued rounds
	retryAt map[string]time.Time // by workspace: when its oldest queued round, which failed to go out, is tried again
	watched ledger               // the ledger as the PR feedback watch reads it, its goroutine's alone (prwatch.go)
}

func newReviews(s *server) *reviews {
	rv := &reviews{s: s, now: time.Now, every: reviewEvery, quiet: reviewQuiet, maxComments: reviewMaxComments, maxFiles: reviewMaxFiles,
		rewordTimeout: rewordTimeout, maxRewording: rewordMaxRunning,
		stop: make(chan struct{}), byWS: map[string]*review{}, sending: map[string]bool{}, queued: map[string]bool{}, retryAt: map[string]time.Time{}}
	if s.cfg.path != "" {
		rv.dir = filepath.Join(filepath.Dir(s.cfg.path), "reviews")
	}
	return rv
}

func (rv *reviews) stopDispatch() { rv.stopOnce.Do(func() { close(rv.stop) }) }

// handle refuses cross-origin requests itself too: a submit types into the terminals.
func (rv *reviews) handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := termCrossOrigin.Check(r); err != nil {
			httpErr(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

// ---- the store

// review is a workspace's review as it is kept.
type review struct {
	Workspace string            `json:"workspace"`
	Round     int               `json:"round"` // the round being drafted
	Comments  []reviewComment   `json:"comments"`
	Rounds    []reviewRound     `json:"rounds"`
	Edited    []string          `json:"edited"`              // the files the reviewer saved since the last round, from the workspace
	HandedOff bool              `json:"handedOff,omitempty"` // a round reached the ticket's session once its work was handed off (handedOff)
	PRSeen    map[string]string `json:"prSeen,omitempty"`    // the PR feedback watch's marks of what it saw (prwatch.go): item id -> its newest word of others'
	Updated   time.Time         `json:"updated"`
}

// reviewComment is a comment on lines start-end of a file's side, anchor their text when the comment
// was written or last found; or, of kind commentMedia, a comment on a spot of a QA capture
// (reviewmedia.go), its file, side, lines and anchor empty; or, of kind commentDoc, a comment on lines
// of a ticket's doc (reviewdocs.go), its file and side empty and its lines and anchor the doc's.
type reviewComment struct {
	ID      string      `json:"id"`
	Kind    string      `json:"kind,omitempty"` // "" for lines of a file, commentMedia for a capture, commentDoc for a doc
	File    string      `json:"file"`           // from the workspace, with slashes; "" for a capture or a doc
	Side    string      `json:"side"`
	Start   int         `json:"start"` // 1-based
	End     int         `json:"end"`
	Anchor  string      `json:"anchor"`
	Hunk    string      `json:"hunk,omitempty"`   // the header of the change it is on
	Media   reviewMedia `json:"media,omitzero"`   // a capture's; the zero value, left out, for lines of a file
	Doc     reviewDoc   `json:"doc,omitzero"`     // a doc's; the zero value, left out, for the other kinds
	Body    string      `json:"body"`             // Markdown
	Author  string      `json:"author,omitempty"` // the agent that wrote it (reviewAuthor); "" for the person using Workbench
	Status  string      `json:"status"`
	Round   int         `json:"round"` // the round it was sent with; 0 for a draft
	Created time.Time   `json:"created"`
	Updated time.Time   `json:"updated"`
	GitHub  string      `json:"github,omitempty"` // a review space's draft posted to GitHub: the review's address, the comment resolved (reviewgithub.go)
}

// reviewRound is a round sent: its verdict, the comments it sent or resolved, its feedback or
// approval file, what it covers, and how its prompt reached the agent or why it has not yet.
type reviewRound struct {
	N           int               `json:"n"`
	Verdict     string            `json:"verdict"`
	Author      string            `json:"author,omitempty"` // the agent whose drafts alone it sent; "" for the person using Workbench
	Submitted   time.Time         `json:"submitted"`
	Summary     string            `json:"summary"`
	Comments    []string          `json:"comments"`
	Feedback    string            `json:"feedback"`
	Scope       *reviewScope      `json:"scope,omitempty"`     // the files it covers; nil for all of them
	Updates     map[string]string `json:"updates,omitempty"`   // an approval's: repo -> how the changes reach the commits it has on its branch
	Prompt      string            `json:"prompt,omitempty"`    // what tells the agent of it
	Ask         *feedbackAsk      `json:"ask,omitempty"`       // what its prompt says beyond its file, as recorded: send words the prompt again from it
	Delivered   string            `json:"delivered,omitempty"` // typed, resumed or started; "" while the prompt has not reached the agent
	DeliveredAt time.Time         `json:"deliveredAt,omitzero"`
	QueuedAt    time.Time         `json:"queuedAt,omitzero"`    // when it was queued, to go out once the agent can take it
	Attempts    int               `json:"attempts,omitempty"`   // tries to send it that failed
	LastError   string            `json:"lastError,omitempty"`  // why the last one did
	PRFeedback  []string          `json:"prFeedback,omitempty"` // a round of PR feedback's: the ids of the GitHub threads, reviews and comments it sent
	Snapshots   map[string]string `json:"snapshots,omitempty"`  // repo -> the commit of its work tree as the round went out (roundsnap.go)
	SnapRefs    []snapRef         `json:"snapRefs,omitempty"`   // the refs keeping them, which a clean deletes
	Outcome     *roundOutcome     `json:"outcome,omitempty"`    // what came of it, as the agent that took it records it (roundoutcome.go)
}

// queued reports whether a round waits for the dispatcher, or Send Now, to send it.
func (rd reviewRound) queued() bool {
	return rd.Delivered == "" && !rd.QueuedAt.IsZero()
}

// fromGitHub reports whether a round sent the feedback of the PRs on GitHub (prfeedback.go) rather
// than the reviewer's: it covers none of the changes.
func (rd reviewRound) fromGitHub() bool { return len(rd.PRFeedback) > 0 }

// byAgent reports whether a round sent an agent's comments alone (its Author) rather than the
// reviewer's: like a round of PR feedback, it covers none of the files the reviewer reviews.
func (rd reviewRound) byAgent() bool { return rd.Author != "" }

// reviewScope is what a round covers: the files of repos, their directories in the workspace as the
// Changes view groups files ("" for its root), and files, from the workspace with slashes, or every
// file with Code; the comments on captures with Media, on the plan and an nt- item's brief with Plan,
// on the QA reports and the hand-off with Reports. Each list is sorted, its items once; a round
// covering every file and every kind has none.
type reviewScope struct {
	Repos   []string `json:"repos,omitempty"`
	Files   []string `json:"files,omitempty"`
	Code    bool     `json:"code,omitempty"`    // every file: the comments on lines and the reviewer's edits
	Media   bool     `json:"media,omitempty"`   // the screenshots and videos: the comments on captures
	Plan    bool     `json:"plan,omitempty"`    // the comments on the plan and an nt- item's brief
	Reports bool     `json:"reports,omitempty"` // the comments on the QA reports and the hand-off
}

// covers reports whether a scope holds a file, repoOf naming the repo of a file; nil holds every file.
func (sc *reviewScope) covers(file string, repoOf func(string) string) bool {
	return sc == nil || sc.Code || slices.Contains(sc.Files, file) || slices.Contains(sc.Repos, repoOf(file))
}

// coversComment reports whether a round's scope holds a comment: one on a capture when it holds the
// screenshots and videos, one on a doc when it holds the plan (a plan's or the brief's) or the
// reports (a QA report's or the hand-off's), one on lines when it holds their file. A comment on a
// capture or a doc has no file, whose repo would be the workspace's root, so covers alone would take
// it into a round of that repo.
func (sc *reviewScope) coversComment(c reviewComment, repoOf func(string) string) bool {
	switch {
	case sc == nil:
		return true
	case c.isMedia():
		return sc.Media
	case c.isDoc() && c.Doc.onPlan():
		return sc.Plan
	case c.isDoc():
		return sc.Reports
	}
	return sc.covers(c.File, repoOf)
}

// repoOf names the repo of a file among those a scope names, the longest that holds it, else "": a
// round's change set read without the change set.
func (sc *reviewScope) repoOf(file string) string {
	best := ""
	if sc == nil {
		return best
	}
	for _, r := range sc.Repos {
		if r != "" && len(r) > len(best) && strings.HasPrefix(file, r+"/") {
			best = r
		}
	}
	return best
}

// namesFiles reports whether a scope names repos or files, which its round covers rather than all.
func (sc *reviewScope) namesFiles() bool {
	return sc != nil && (len(sc.Repos) > 0 || len(sc.Files) > 0)
}

// leavesCode reports whether a scope covers no file: the code stays under review while its round
// sends comments on captures or docs.
func (sc *reviewScope) leavesCode() bool { return sc != nil && !sc.Code && !sc.namesFiles() }

// mediaAlone reports whether a scope holds the screenshots and videos alone.
func (sc *reviewScope) mediaAlone() bool {
	return sc.leavesCode() && sc.Media && !sc.Plan && !sc.Reports
}

func sameScope(a, b *reviewScope) bool {
	return a == nil && b == nil || a != nil && b != nil && slices.Equal(a.Repos, b.Repos) && slices.Equal(a.Files, b.Files) &&
		a.Code == b.Code && a.Media == b.Media && a.Plan == b.Plan && a.Reports == b.Reports
}

// file is where a workspace's review is kept.
func (rv *reviews) file(ws string) string {
	sum := sha256.Sum256([]byte(ws))
	return filepath.Join(rv.dir, hex.EncodeToString(sum[:])+".json")
}

// load is a workspace's review, read from its file on first use; nil when it has none. The caller
// holds rv.mu.
func (rv *reviews) load(ws string) *review {
	if r, ok := rv.byWS[ws]; ok {
		return r
	}
	var r *review
	if rv.dir != "" {
		data, err := os.ReadFile(rv.file(ws))
		switch {
		case errors.Is(err, fs.ErrNotExist):
		case err != nil:
			slog.Warn("cannot read a review", "workspace", ws, "error", err)
		default:
			var x review
			if err := json.Unmarshal(data, &x); err != nil || x.Workspace != ws {
				slog.Warn("ignoring a broken review", "file", rv.file(ws), "error", err)
				break
			}
			r = &x
			r.Round = max(r.Round, 1)
			r.Comments, r.Rounds, r.Edited = orEmpty(r.Comments), orEmpty(r.Rounds), orEmpty(r.Edited)
			r.numberListed()
		}
	}
	rv.byWS[ws] = r
	return r
}

// numberListed numbers the outdated comments of round 0 that rounds kept by an older Workbench listed
// already. Those rounds, the reviewer's asking for changes kept without their ask, listed the outdated
// comments they covered without giving them their number; such a comment, made before one of them
// covering it, takes the number of the last, so that it is no new feedback (see recordChanges). Their
// scopes are read without their change sets, a file being in the longest repo of a scope that holds
// it: a comment taken for listed that was not stays as the older Workbench had it, no new feedback.
func (r *review) numberListed() {
	for i, c := range r.Comments {
		if c.Status != reviewOutdated || c.Round != 0 {
			continue
		}
		for k := len(r.Rounds) - 1; k >= 0; k-- {
			if rd := r.Rounds[k]; rd.Verdict == verdictChanges && rd.Ask == nil && !rd.fromGitHub() && rd.Submitted.After(c.Created) && rd.Scope.coversComment(c, rd.Scope.repoOf) {
				r.Comments[i].Round = rd.N
				break
			}
		}
	}
}

// fresh is the review of a workspace that has none yet, at the round after those whose feedback
// files are in its docs folders (roundDirs). The caller holds rv.mu.
func (rv *reviews) fresh(ws string) *review {
	return &review{Workspace: ws, Round: nextFeedbackRound(rv.roundDirs(ws), rv.feedbackStem(ws), 1),
		Comments: []reviewComment{}, Rounds: []reviewRound{}, Edited: []string{}}
}

// put keeps a changed review, a clone of the one loaded, in its file and then in memory. The caller
// holds rv.mu.
func (rv *reviews) put(r *review) error {
	r.Updated = rv.stamp()
	if rv.dir != "" {
		data, err := json.MarshalIndent(r, "", "  ")
		if err != nil {
			return err
		}
		path := rv.file(r.Workspace)
		_, err = os.Stat(path)
		added := errors.Is(err, fs.ErrNotExist)
		if err := writeFileAtomic(path, data); err != nil {
			return err
		}
		if added {
			rv.prune(path)
		}
	}
	rv.byWS[r.Workspace] = r
	return nil
}

// prune deletes the reviews updated longest ago beyond maxFiles, keep (the one just written) aside.
// The caller holds rv.mu.
func (rv *reviews) prune(keep string) {
	ents, _ := os.ReadDir(rv.dir)
	type kept struct {
		path  string
		mtime time.Time
	}
	var files []kept
	for _, e := range ents {
		if fi, err := e.Info(); err == nil && reviewNameRe.MatchString(e.Name()) && fi.Mode().IsRegular() {
			files = append(files, kept{filepath.Join(rv.dir, e.Name()), fi.ModTime()})
		}
	}
	if len(files) <= rv.maxFiles {
		return
	}
	slices.SortFunc(files, func(a, b kept) int { return cmp.Or(a.mtime.Compare(b.mtime), strings.Compare(a.path, b.path)) })
	gone := map[string]bool{}
	for _, f := range files[:len(files)-rv.maxFiles] {
		if f.path != keep && os.Remove(f.path) == nil {
			gone[f.path] = true
			_ = os.RemoveAll(roundCacheOf(f.path))
		}
	}
	for ws := range rv.byWS {
		if gone[rv.file(ws)] {
			delete(rv.byWS, ws)
		}
	}
}

// forget deletes a workspace's review, its file and what is kept of it in memory, its queued rounds
// included, so that a ticket started again in the workspace begins a review of its own. A review that
// holds comments or rounds, draft comments never sent among them, is first written to aside (kept), as
// is the file of one that does not parse; when that fails it stays as it is. The feedback files stay
// where they are, but for those in the space's docs folder, which `ticket clean` removes with it,
// and a new review numbers its rounds after those left. The caller holds the ticket's submit slot,
// which keeps a round from being sent meanwhile.
func (rv *reviews) forget(ws, aside string) (kept bool, err error) {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	var data []byte
	if r := rv.load(ws); r != nil && (len(r.Comments) > 0 || len(r.Rounds) > 0) {
		if data, err = json.MarshalIndent(r, "", "  "); err != nil {
			return false, err
		}
	} else if r == nil && rv.dir != "" {
		data, _ = os.ReadFile(rv.file(ws))
	}
	if len(data) > 0 {
		if err := os.MkdirAll(filepath.Dir(aside), 0o700); err != nil {
			return false, err
		}
		if err := writeFileAtomic(aside, data); err != nil {
			return false, err
		}
		kept = true
	}
	delete(rv.byWS, ws)
	delete(rv.queued, ws)
	delete(rv.retryAt, ws)
	if rv.dir == "" {
		return kept, nil
	}
	if err := os.Remove(rv.file(ws)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return kept, err
	}
	if err := os.RemoveAll(rv.roundCache(ws)); err != nil {
		return kept, err
	}
	return kept, nil
}

// count is what a workspace's review holds, nil when it has none or one holding nothing.
func (rv *reviews) count(ws string) *reviewCount {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	r := rv.load(ws)
	if r == nil || len(r.Comments) == 0 && len(r.Rounds) == 0 {
		return nil
	}
	c := &reviewCount{comments: len(r.Comments), rounds: len(r.Rounds), queued: len(r.queuedRounds())}
	for _, cm := range r.Comments {
		if cm.Status == reviewDraft {
			c.drafts++
		}
	}
	return c
}

func (rv *reviews) stamp() time.Time { return rv.now().UTC().Truncate(time.Second) }

// clone copies a review to change, sharing nothing the copy's changes touch.
func (r *review) clone() *review {
	c := *r
	c.Comments, c.Edited = orEmpty(slices.Clone(r.Comments)), orEmpty(slices.Clone(r.Edited))
	c.Rounds = make([]reviewRound, len(r.Rounds))
	for i, rd := range r.Rounds {
		rd.Comments, rd.PRFeedback = orEmpty(slices.Clone(rd.Comments)), slices.Clone(rd.PRFeedback)
		c.Rounds[i] = rd
	}
	return &c
}

// comment is the index of the comment id, -1 when there is none.
func (r *review) comment(id string) int {
	return slices.IndexFunc(r.Comments, func(c reviewComment) bool { return c.ID == id })
}

// roundAt is the index of round n, -1 when there is none.
func (r *review) roundAt(n int) int {
	return slices.IndexFunc(r.Rounds, func(rd reviewRound) bool { return rd.N == n })
}

// queuedRounds are the numbers of the rounds queued, oldest first.
func (r *review) queuedRounds() []int {
	var ns []int
	for _, rd := range r.Rounds {
		if rd.queued() {
			ns = append(ns, rd.N)
		}
	}
	return ns
}

func (r *review) newID() string {
	for {
		if id := randomHex(4); r.comment(id) < 0 {
			return id
		}
	}
}

// dropResolved makes room for a comment by deleting the resolved one updated longest ago; false when
// none is resolved.
func (r *review) dropResolved() bool {
	at := -1
	for i, c := range r.Comments {
		if c.Status == reviewResolved && (at < 0 || c.Updated.Before(r.Comments[at].Updated)) {
			at = i
		}
	}
	if at < 0 {
		return false
	}
	r.Comments = slices.Delete(r.Comments, at, at+1)
	return true
}

// isOpen reports whether a comment still asks for something: a draft, or sent and not resolved.
func (c reviewComment) isOpen() bool { return c.Status == reviewDraft || c.Status == reviewSubmitted }

// reopened is the status a comment takes back once it is open again: draft until it was sent.
func (c reviewComment) reopened() string {
	if c.Round == 0 {
		return reviewDraft
	}
	return reviewSubmitted
}

// byPlace orders comments on lines by file, the new side first, first line and age, then comments on
// docs by doc (docOrder), first line and age, then comments on captures by capture, from the top,
// from the left and by age.
func byPlace(a, b reviewComment) int {
	return cmp.Or(kindOrder(a, b), strings.Compare(a.File, b.File), strings.Compare(a.Side, b.Side), docOrder(a.Doc, b.Doc),
		cmp.Compare(a.Start, b.Start), strings.Compare(a.Media.Name, b.Media.Name), cmp.Compare(a.Media.Y, b.Media.Y),
		cmp.Compare(a.Media.X, b.Media.X), a.Created.Compare(b.Created), strings.Compare(a.ID, b.ID))
}

// kindOrder orders comments on lines before comments on docs, and those before comments on captures.
func kindOrder(a, b reviewComment) int {
	rank := func(c reviewComment) int {
		switch {
		case c.isDoc():
			return 1
		case c.isMedia():
			return 2
		}
		return 0
	}
	return cmp.Compare(rank(a), rank(b))
}

// ---- workspaces and files

// workspace checks a workspace from a request: the directory of a project, or a ticket workspace,
// <spaces_dir>/<KEY>.
func (rv *reviews) workspace(dir string) (string, error) {
	if !filepath.IsAbs(dir) || len(dir) > reviewMaxPath || hasControlChar(dir) {
		return "", errors.New("workspace must be an absolute path")
	}
	ws := filepath.Clean(dir)
	if rv.projectAt(ws) == nil && !(rv.isSpace(ws) && isDir(ws)) {
		return "", fmt.Errorf("%s is neither a project nor a ticket workspace", ws)
	}
	return ws, nil
}

// projectAt is the project whose directory is ws, nil when none is.
func (rv *reviews) projectAt(ws string) *project {
	rv.s.mu.Lock()
	defer rv.s.mu.Unlock()
	for _, p := range rv.s.projects {
		if p.cfg.Path == ws {
			return p
		}
	}
	return nil
}

// isSpace reports whether ws names a ticket workspace, <spaces_dir>/<KEY>.
func (rv *reviews) isSpace(ws string) bool {
	return filepath.Dir(ws) == filepath.Clean(rv.s.cfg.spacesDir()) && !strings.HasPrefix(filepath.Base(ws), ".")
}

// ops is the server's ticket routes, through which a round reaches a ticket's session and changes
// the ticket; nil without them.
func (rv *reviews) ops() *ticketOps {
	if o, ok := ticketsBySrv.Load(rv.s); ok {
		return o.(*ticketOps)
	}
	return nil
}

// ticketOf is the ticket of a ticket workspace, or of a group of its stack (stackTicketPath), as the
// ledger has it; ok is false for another workspace and for a space whose key the ledger lacks. An
// error says why the ledger could not tell, with its status code.
func (rv *reviews) ticketOf(ws string) (t ledgerTicket, ok bool, code int, err error) {
	o := rv.ops()
	space := stackTicketPath(rv.s.cfg.spacesDir(), ws)
	if o == nil || !rv.isSpace(space) {
		return ledgerTicket{}, false, 0, nil
	}
	switch t, code, err = o.ledgerEntry(filepath.Base(space)); {
	case err == nil:
		return t, true, 0, nil
	case code == http.StatusNotFound || code == http.StatusBadRequest:
		return ledgerTicket{}, false, 0, nil
	}
	return ledgerTicket{}, false, code, err
}

// feedbackStem starts the names of a workspace's feedback files: the key of a ticket workspace, or of a
// group of its stack (stackTicketPath), else the workspace's name, slugified unless it can name a file
// as it is.
func (rv *reviews) feedbackStem(ws string) string {
	if space := stackTicketPath(rv.s.cfg.spacesDir(), ws); space != ws && ticketKeyRe.MatchString(filepath.Base(space)) {
		return filepath.Base(space)
	}
	if name := filepath.Base(ws); ticketKeyRe.MatchString(name) {
		return name
	}
	return slugify(filepath.Base(ws))
}

// roundDirs are the folders a workspace's round files are numbered from: its stem's docs folders
// (ticketDocDirs), a ticket's space's docs folder and docs_dir, or docs_dir alone outside a ticket.
func (rv *reviews) roundDirs(ws string) []string { return ticketDocDirs(rv.s.cfg, rv.feedbackStem(ws)) }

// nextFeedbackRound is from, or the round after the last one whose feedback file,
// <stem>-feedback-<N>.md, or approval file, <stem>-approval-<N>.md, is in any of dirs when that is
// later: a review lost or kept by another Workbench wrote those, or one from before the ticket's docs
// moved to its space.
func nextFeedbackRound(dirs []string, stem string, from int) int {
	n := max(from, 1)
	for _, dir := range dirs {
		for _, name := range dirNames(dir) {
			if r := max(feedbackRound(name, stem), approvalRound(name, stem)); r >= n {
				n = r + 1
			}
		}
	}
	return n
}

// approvalRound is the round of an approval file of stem, <stem>-approval-<N>.md, its N read as
// feedbackRound reads a feedback file's; 0 for any other name.
func approvalRound(name, stem string) int {
	if n, ok := strings.CutPrefix(name, stem+approvalInfix); ok {
		return feedbackRound(stem+feedbackInfix+n, stem)
	}
	return 0
}

// reviewFile checks a commented file from a request, relative to the workspace or absolute inside it,
// and returns it relative to the workspace, with slashes. Symlinks may not lead out of it.
func reviewFile(ws, file string) (string, error) {
	if file == "" || len(file) > reviewMaxPath || !utf8.ValidString(file) || hasControlChar(file) {
		return "", errors.New("file must be a path in the workspace")
	}
	abs := file
	if !filepath.IsAbs(abs) {
		abs = filepath.Join(ws, abs)
	}
	rel, err := filepath.Rel(ws, filepath.Clean(abs))
	if err != nil || rel == "." || !filepath.IsLocal(rel) || inGitDir(rel) {
		return "", fmt.Errorf("%s is not a file of the workspace", file)
	}
	if _, ok := resolveInside(ws, rel); !ok {
		return "", fmt.Errorf("%s leads out of the workspace", file)
	}
	return filepath.ToSlash(rel), nil
}

// resolveInside resolves the symlinks of a workspace's file, which may be missing; ok is false when
// they lead out of the workspace.
func resolveInside(ws, rel string) (string, bool) {
	root, err := filepath.EvalSymlinks(ws)
	if err != nil {
		return "", false
	}
	real, _, err := evalSymlinksMissing(filepath.Join(ws, rel))
	return real, err == nil && pathInside(root, real)
}

// reviewBase checks the branch the old side is compared with, as the Changes view picks one; "" for
// the default.
func reviewBase(base string) (string, error) {
	if base == "" || agentBaseRe.MatchString(base) && !strings.HasPrefix(base, "-") {
		return base, nil
	}
	return "", fmt.Errorf("bad base %q", base)
}

// ---- scopes

// scopeOf checks a round's scope from a request: repos (see reviewRepo) and files of the workspace
// (see reviewFile), or all of the code, and the screenshots and videos, the plan, and the QA reports
// and the hand-off. nil when it names nothing or every kind, as a round of everything has none; all
// of the code names no repo or file.
func scopeOf(ws string, sc *reviewScope) (*reviewScope, error) {
	if sc == nil || len(sc.Repos) == 0 && len(sc.Files) == 0 && !sc.Code && !sc.Media && !sc.Plan && !sc.Reports {
		return nil, nil
	}
	if sc.Code && sc.Media && sc.Plan && sc.Reports {
		return nil, nil
	}
	out := &reviewScope{Code: sc.Code, Media: sc.Media, Plan: sc.Plan, Reports: sc.Reports}
	if sc.Code {
		return out, nil
	}
	if len(sc.Repos)+len(sc.Files) > reviewMaxScope {
		return nil, fmt.Errorf("a scope names at most %d repos and files", reviewMaxScope)
	}
	for _, repo := range sc.Repos {
		if err := reviewRepo(repo); err != nil {
			return nil, err
		}
		out.Repos = append(out.Repos, repo)
	}
	for _, f := range sc.Files {
		rel, err := reviewFile(ws, f)
		if err != nil {
			return nil, err
		}
		out.Files = append(out.Files, rel)
	}
	slices.Sort(out.Repos)
	slices.Sort(out.Files)
	out.Repos, out.Files = slices.Compact(out.Repos), slices.Compact(out.Files)
	return out, nil
}

// reviewRepo checks a repo from a request: a directory of the workspace, with slashes, or "" for its
// root.
func reviewRepo(repo string) error {
	if repo != "" && (len(repo) > reviewMaxPath || !utf8.ValidString(repo) || hasControlChar(repo) || !filepath.IsLocal(repo) ||
		filepath.ToSlash(filepath.Clean(repo)) != repo) {
		return fmt.Errorf("bad repo %q: a directory of the workspace, with slashes", repo)
	}
	return nil
}

// updatesOf checks an approval's updates from a request: repo (see reviewRepo) -> updateAmend or
// updateFollowUp. nil when they name no repo.
func updatesOf(updates map[string]string) (map[string]string, error) {
	if len(updates) == 0 {
		return nil, nil
	}
	if len(updates) > reviewMaxScope {
		return nil, fmt.Errorf("updates name at most %d repos", reviewMaxScope)
	}
	for repo, mode := range updates {
		if err := reviewRepo(repo); err != nil {
			return nil, err
		}
		if mode != updateAmend && mode != updateFollowUp {
			return nil, fmt.Errorf("bad update %q of %s: %s or %s", mode, repoName(repo), updateAmend, updateFollowUp)
		}
	}
	return updates, nil
}

// coveredUpdates keeps the updates of the repos an approval covers: every one without a scope, else
// the scope's repos and the repos of its files. nil when it keeps none.
func coveredUpdates(updates map[string]string, scope *reviewScope, set *changeSet) map[string]string {
	if scope == nil {
		return updates
	}
	covered := map[string]bool{}
	for _, repo := range scope.Repos {
		covered[repo] = true
	}
	for _, f := range scope.Files {
		covered[set.repoOf(f)] = true
	}
	kept := maps.Clone(updates)
	maps.DeleteFunc(kept, func(repo, _ string) bool { return !covered[repo] })
	if len(kept) == 0 {
		return nil
	}
	return kept
}

// changeSet is what the Changes view lists of a workspace: its repos, and its changed files, deleted
// ones among them, each with its repo. A nil set knows of no repo.
type changeSet struct {
	repos []string          // directories in the workspace, with slashes; "" for its root
	files map[string]string // changed file -> its repo
}

// changesOf reads the change set of a workspace against base, as GET /api/changes does; nil outside
// a project.
func (rv *reviews) changesOf(ctx context.Context, ws, base string) *changeSet {
	p := rv.projectAt(ws)
	if p == nil {
		return nil
	}
	p.startIndexing()
	waitFirstIndex(ctx, p, changesIndexWait)
	pc := p.changes(base)
	set := &changeSet{files: map[string]string{}}
	for _, r := range pc.Repos {
		set.repos = append(set.repos, filepath.ToSlash(r.Path))
	}
	for _, f := range pc.Files {
		set.files[filepath.ToSlash(f.Rel)] = filepath.ToSlash(f.Repo)
	}
	for _, d := range pc.Deleted {
		set.files[filepath.ToSlash(d.Rel)] = filepath.ToSlash(d.Repo)
	}
	return set
}

// repoOf is the repo of a file of the workspace: the deepest repo directory holding it, else the
// root.
func (set *changeSet) repoOf(file string) string {
	if set == nil {
		return ""
	}
	if repo, ok := set.files[file]; ok {
		return repo
	}
	best := ""
	for _, r := range set.repos {
		if r != "" && len(r) > len(best) && strings.HasPrefix(file, r+"/") {
			best = r
		}
	}
	return best
}

// covered lists the changed files a scope covers, deleted ones among them, by repo and then by
// name; none in a nil set.
func (set *changeSet) covered(scope *reviewScope) []string {
	if set == nil {
		return nil
	}
	var files []string
	for file := range set.files {
		if scope.covers(file, set.repoOf) {
			files = append(files, file)
		}
	}
	slices.SortFunc(files, func(a, b string) int {
		return cmp.Or(strings.Compare(set.files[a], set.files[b]), strings.Compare(a, b))
	})
	return files
}

// rest lists the changed files the reviewer is still reviewing, a round with scope going out: those
// neither it covers nor a round with a scope, asking for changes or approving, sent since the last
// that covered all of them, a round without a scope or of all the code; the rounds of PR feedback
// cover none, and are passed over, as are an agent's rounds (byAgent) and the rounds that leave the
// code out. None without a scope
// naming files (a round of captures or docs alone lists no file being reviewed, its file saying the
// code is), or outside a project.
func (r *review) rest(scope *reviewScope, set *changeSet) []string {
	if !scope.namesFiles() || set == nil {
		return nil
	}
	scopes := []*reviewScope{scope}
	for i := len(r.Rounds) - 1; i >= 0 && (r.Rounds[i].Scope != nil && !r.Rounds[i].Scope.Code || r.Rounds[i].fromGitHub() || r.Rounds[i].byAgent()); i-- {
		if r.Rounds[i].Scope != nil && !r.Rounds[i].byAgent() {
			scopes = append(scopes, r.Rounds[i].Scope)
		}
	}
	var out []string
	for file := range set.files {
		if !slices.ContainsFunc(scopes, func(sc *reviewScope) bool { return sc.covers(file, set.repoOf) }) {
			out = append(out, file)
		}
	}
	slices.Sort(out)
	return out
}

// repoName names a repo for the agent: its directory, or the workspace root.
func repoName(repo string) string { return cmp.Or(repo, "the workspace root") }

// coverage words what a scope covers, in the feedback file's order: the plan, then its repos, each
// with its changed files when it has some, and its files, or all of the code, then the screenshots and
// videos, then the QA reports and the hand-off; a prompt names three files at most, and how many
// beyond.
func coverage(sc *reviewScope, set *changeSet, brief bool) string {
	var words []string
	if sc.Plan {
		words = append(words, planCoverage)
	}
	if sc.Code {
		words = append(words, codeCoverage)
	}
	for _, repo := range sc.Repos {
		n := 0
		if set != nil {
			for _, r := range set.files {
				if r == repo {
					n++
				}
			}
		}
		if w := repoName(repo); n > 0 && !brief {
			words = append(words, w+" ("+counted(n, "file")+")")
		} else {
			words = append(words, w)
		}
	}
	switch {
	case brief && len(sc.Files) > 3 && len(sc.Repos) > 0:
		words = append(words, counted(len(sc.Files), "more file"))
	case brief && len(sc.Files) > 3:
		words = append(words, counted(len(sc.Files), "file"))
	default:
		words = append(words, sc.Files...)
	}
	if sc.Media {
		words = append(words, mediaCoverage)
	}
	if sc.Reports {
		words = append(words, reportsCoverage)
	}
	return andList(words)
}

// byRepo words files repo by repo, with how many each holds: "api (3 files) and web (1 file)".
func byRepo(files []string, set *changeSet) string {
	n := map[string]int{}
	for _, f := range files {
		n[set.repoOf(f)]++
	}
	var words []string
	for _, repo := range slices.Sorted(maps.Keys(n)) {
		words = append(words, repoName(repo)+" ("+counted(n[repo], "file")+")")
	}
	return andList(words)
}

// ---- anchoring

// sideLines reads the lines a commented file's side has now: the file in the workspace for the new
// side, its version in the commit the changes are against for the old one. A file the side lacks
// has none; ok is false when the side cannot be read, as outside a repository.
func (rv *reviews) sideLines(ctx context.Context, ws, file, side, base string) ([]string, bool) {
	real, inside := resolveInside(ws, filepath.FromSlash(file))
	if !inside {
		return nil, false
	}
	if side == sideNew {
		fi, err := os.Stat(real)
		switch {
		case errors.Is(err, fs.ErrNotExist):
			return nil, true
		case err != nil || !fi.Mode().IsRegular() || fi.Size() > maxFileSize:
			return nil, false
		}
		data, err := os.ReadFile(real)
		if err != nil {
			return nil, false
		}
		return textLines(string(data)), true
	}
	p := rv.projectAt(ws)
	if p == nil {
		return nil, false
	}
	f, err := resolveToolFile(p, filepath.Join(ws, filepath.FromSlash(file)))
	if err != nil {
		return nil, false
	}
	res, err := fileBaseOf(ctx, f, f.exists, base)
	switch {
	case err != nil || res.Commit == "" || res.Binary:
		return nil, false
	case !res.Exists:
		return nil, true
	}
	return textLines(res.Content), true
}

// textLines splits text into its lines, without their line ends.
func textLines(text string) []string {
	lines := strings.Split(text, "\n")
	for i, l := range lines {
		lines[i] = strings.TrimSuffix(l, "\r")
	}
	return lines
}

// anchorLines are the lines of an anchor; a line end at its end ends its last line.
func anchorLines(anchor string) []string {
	return textLines(strings.TrimSuffix(strings.ReplaceAll(anchor, "\r\n", "\n"), "\n"))
}

// clipAnchor keeps the whole lines of an anchor that fit reviewMaxAnchor, joined by \n; false when
// not even its first line does.
func clipAnchor(anchor string) (string, bool) {
	lines := anchorLines(anchor)
	size, keep := -1, 0
	for _, l := range lines {
		if size += len(l) + 1; size > reviewMaxAnchor {
			break
		}
		keep++
	}
	return strings.Join(lines[:keep], "\n"), keep > 0
}

// locate finds an anchor in lines, a side's text now: at start, else at the nearest place within
// reviewReach lines that holds it, else, likewise, that holds it but for white space around its
// lines. It returns where the anchor starts and its text there; ok is false when it is nowhere near.
func locate(lines []string, start int, anchor string) (at int, text string, ok bool) {
	want := anchorLines(anchor)
	find := func(trim bool) int {
		for d := 0; d <= reviewReach; d++ {
			for _, s := range []int{start + d, start - d} {
				if s >= 1 && s-1+len(want) <= len(lines) && sameLines(lines[s-1:s-1+len(want)], want, trim) {
					return s
				}
			}
		}
		return 0
	}
	if s := find(false); s > 0 {
		return s, anchor, true
	}
	if s := find(true); s > 0 {
		return s, strings.Join(lines[s-1:s-1+len(want)], "\n"), true
	}
	return 0, "", false
}

func sameLines(got, want []string, trim bool) bool {
	for i, w := range want {
		if got[i] != w && !(trim && strings.TrimSpace(got[i]) == strings.TrimSpace(w)) {
			return false
		}
	}
	return true
}

// reanchor anchors a review's comments that are not resolved again (see locate): one found moves
// there and is open again if it was outdated, one found nowhere is outdated. A comment on a capture is
// checked against its capture instead (captureNow), and one on a doc against its doc, each doc read
// once (docNow). The files are read without rv.mu held, and what they say changes only the comments no
// request changed meanwhile.
func (rv *reviews) reanchor(ctx context.Context, ws, base string) error {
	rv.mu.Lock()
	var was []reviewComment
	deliveredAt := map[int]time.Time{} // by round: when it reached the agent
	if r := rv.load(ws); r != nil {
		was = slices.DeleteFunc(slices.Clone(r.Comments), func(c reviewComment) bool { return c.Status == reviewResolved })
		for _, rd := range r.Rounds {
			if rd.Delivered != "" {
				deliveredAt[rd.N] = rd.DeliveredAt
			}
		}
	}
	rv.mu.Unlock()
	type side struct{ file, side string }
	type text struct {
		lines []string
		ok    bool
	}
	texts := map[side]text{}
	docs := map[string]docRead{}       // by key and name
	reports := map[string][]qaReport{} // by key
	now := map[string]reviewComment{}
	for _, c := range was {
		if c.isMedia() {
			if n := captureNow(rv.s.cfg, c); !samePlace(n, c) {
				now[c.ID] = n
			}
			continue
		}
		if c.isDoc() {
			k := c.Doc.Key + "\n" + c.Doc.Name
			d, read := docs[k]
			if !read {
				d = readDoc(rv.s.cfg, c.Doc)
				docs[k] = d
			}
			var qa []qaReport
			if c.Doc.Role == docQA && c.Round > 0 {
				if qa, read = reports[c.Doc.Key]; !read {
					qa = qaReports(rv.s.cfg, c.Doc.Key)
					reports[c.Doc.Key] = qa
				}
			}
			if n, ok := docNow(c, d, qa, deliveredAt[c.Round]); ok && !samePlace(n, c) {
				now[c.ID] = n
			}
			continue
		}
		k := side{c.File, c.Side}
		t, read := texts[k]
		if !read {
			t.lines, t.ok = rv.sideLines(ctx, ws, c.File, c.Side, base)
			texts[k] = t
		}
		if !t.ok {
			continue
		}
		n := c
		if at, anchor, found := locate(t.lines, c.Start, c.Anchor); found {
			n.Start, n.End, n.Anchor = at, c.End+at-c.Start, anchor
			if c.Status == reviewOutdated {
				n.Status = c.reopened()
			}
		} else {
			n.Status = reviewOutdated
		}
		if !samePlace(n, c) {
			now[c.ID] = n
		}
	}
	if len(now) == 0 {
		return nil
	}
	rv.mu.Lock()
	defer rv.mu.Unlock()
	r := rv.load(ws)
	if r == nil {
		return nil
	}
	next, changed := r.clone(), false
	for i, c := range next.Comments {
		n, ok := now[c.ID]
		if ok && samePlace(c, was[slices.IndexFunc(was, func(x reviewComment) bool { return x.ID == c.ID })]) {
			x := &next.Comments[i]
			x.Status, changed = n.Status, true
			switch {
			case x.isMedia():
				x.Media.Path, x.Media.Size, x.Media.Modified, x.Media.Gone = n.Media.Path, n.Media.Size, n.Media.Modified, n.Media.Gone
			case x.isDoc():
				x.Start, x.End, x.Anchor, x.Doc.Path, x.Doc.Heading, x.Doc.Gone = n.Start, n.End, n.Anchor, n.Doc.Path, n.Doc.Heading, n.Doc.Gone
			default:
				x.Start, x.End, x.Anchor = n.Start, n.End, n.Anchor
			}
		}
	}
	if !changed {
		return nil
	}
	return rv.put(next)
}

// samePlace reports whether two versions of a comment are on the same lines with the same text, their
// doc found the same (sameDoc), or on the same spot of a capture found the same (sameSpot), with the
// same status.
func samePlace(a, b reviewComment) bool {
	return a.Start == b.Start && a.End == b.End && a.Anchor == b.Anchor && a.Status == b.Status && a.Media.sameSpot(b.Media) &&
		a.Doc.sameDoc(b.Doc)
}

// ---- requests

// reviewRequest holds the routes' parameters, sent as a JSON body; workspace also as a query or form
// value.
type reviewRequest struct {
	Workspace string            `json:"workspace"`
	ID        string            `json:"id"`
	Kind      string            `json:"kind"`  // commentMedia for a comment on a capture, commentDoc for one on a doc
	Media     *mediaRequest     `json:"media"` // the capture and the spot of one
	Doc       *docRequest       `json:"doc"`   // the doc and the words of one
	File      string            `json:"file"`
	Side      string            `json:"side"`
	Start     *int              `json:"start"`
	End       *int              `json:"end"`
	Anchor    *string           `json:"anchor"`
	Hunk      string            `json:"hunk"`
	Body      *string           `json:"body"`
	Author    string            `json:"author"` // the agent a comment or a round is by (reviewAuthor); "" for the person using Workbench
	Status    string            `json:"status"`
	Verdict   string            `json:"verdict"`
	Summary   string            `json:"summary"`
	Scope     *reviewScope      `json:"scope"`
	Updates   map[string]string `json:"updates"`
	Force     bool              `json:"force"`
	Round     int               `json:"round"`
	Base      string            `json:"base"`
	Cols      int               `json:"cols"`
	Rows      int               `json:"rows"`
	IDs       []string          `json:"ids"`     // the PR feedback items Send to agent sends
	PRs       []string          `json:"prs"`     // the PRs those items are of, which Send to agent reads alone
	Outcome   string            `json:"outcome"` // what came of a round (roundoutcome.go)

	// Rewording's (reviewreword.go): how to reword the draft id names
	Instruction string `json:"instruction"`

	// Submit to GitHub's (reviewgithub.go): the review of each PR; ids then name the drafts it posts
	Reviews []githubReviewAsk `json:"reviews"`

	// Pull in latest main's (pullmain.go): each repo's choice, and Send Now
	Repos map[string]mainChoice `json:"repos"`
	Now   bool                  `json:"now"`
}

func readReviewRequest(r *http.Request) (reviewRequest, error) {
	var req reviewRequest
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt == "application/json" {
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
			return req, fmt.Errorf("bad JSON body: %w", err)
		}
	}
	req.Workspace = cmp.Or(req.Workspace, r.FormValue("workspace"))
	req.Base = cmp.Or(req.Base, r.FormValue("base"))
	return req, nil
}

// request reads a route's parameters and checks their workspace, base and author; else it answers.
func (rv *reviews) request(w http.ResponseWriter, r *http.Request) (reviewRequest, string, bool) {
	req, err := readReviewRequest(r)
	ws := ""
	if err == nil {
		ws, err = rv.workspace(req.Workspace)
	}
	if err == nil {
		req.Base, err = reviewBase(req.Base)
	}
	if err == nil {
		err = reviewAuthor(req.Author)
	}
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return req, "", false
	}
	return req, ws, true
}

// reviewAuthor checks the agent a request is by: a name of reviewAuthorRe, or "" for the person
// using Workbench.
func reviewAuthor(author string) error {
	if author != "" && !reviewAuthorRe.MatchString(author) {
		return fmt.Errorf("bad author %q: an agent's name of lower-case letters, digits and dashes, starting with a letter, at most 32", author)
	}
	return nil
}

// othersComment refuses a change an agent asks for to a comment it did not write: an agent, naming
// itself as author, changes and deletes its own comments alone; the person using Workbench, naming
// none, any.
func othersComment(req reviewRequest, c reviewComment) error {
	if req.Author == "" || req.Author == c.Author {
		return nil
	}
	if c.Author == "" {
		return fmt.Errorf("comment %s is the user's, not %s's", c.ID, req.Author)
	}
	return fmt.Errorf("comment %s is %s's, not %s's", c.ID, c.Author, req.Author)
}

// reviewText checks a comment's or a summary's Markdown: text of at most max bytes once its line
// ends are \n and the white space around it is gone.
func reviewText(s, what string, max int) (string, error) {
	s = strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n"))
	switch {
	case len(s) > max:
		return "", fmt.Errorf("the %s is %d bytes, at most %d", what, len(s), max)
	case !utf8.ValidString(s) || strings.ContainsFunc(s, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }):
		return "", fmt.Errorf("the %s must be text", what)
	}
	return s, nil
}

// commentBody checks a comment's body, which may not be empty.
func commentBody(s string) (string, error) {
	body, err := reviewText(s, "comment", reviewMaxBody)
	if err == nil && body == "" {
		err = errors.New("the comment is empty")
	}
	return body, err
}

// hunkLine is the header of the change a comment is on as it is kept: its first line, without
// control characters, cut at reviewMaxHunk bytes.
func hunkLine(s string) string {
	line, _, _ := strings.Cut(strings.ToValidUTF8(s, "�"), "\n")
	line = strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, line))
	line, _ = clipBytes(line, reviewMaxHunk)
	return line
}

func commentLines(start, end int) error {
	if start < 1 || end < start || end > reviewMaxLines {
		return fmt.Errorf("bad lines %d-%d: want 1 <= start <= end", start, end)
	}
	return nil
}

// commentAnchor is the anchor of a comment on lines start-end: the text sent, else theirs on the
// side now.
func (rv *reviews) commentAnchor(ctx context.Context, ws, file, side, base string, start, end int, sent *string) (string, error) {
	if sent != nil && *sent != "" {
		if anchor, ok := clipAnchor(*sent); ok {
			return anchor, nil
		}
		return "", fmt.Errorf("line %d is longer than %d bytes", start, reviewMaxAnchor)
	}
	lines, ok := rv.sideLines(ctx, ws, file, side, base)
	if !ok || end > len(lines) {
		return "", fmt.Errorf("send the anchor: %s has no lines %d-%d on its %s side to take it from", file, start, end, side)
	}
	if anchor, ok := clipAnchor(strings.Join(lines[start-1:end], "\n")); ok {
		return anchor, nil
	}
	return "", fmt.Errorf("line %d is longer than %d bytes", start, reviewMaxAnchor)
}

// ---- routes

// reviewView is a review as GET /api/reviews answers it.
type reviewView struct {
	Workspace     string          `json:"workspace"`
	Key           string          `json:"key"`
	Round         int             `json:"round"`
	Comments      []reviewComment `json:"comments"`
	Rounds        []reviewRound   `json:"rounds"`
	Edited        []string        `json:"edited"`
	Committed     []string        `json:"committed"`               // the repos whose commit or PR the ticket's ledger records (see committedRepos)
	BeforeHandoff bool            `json:"beforeHandoff,omitempty"` // a ticket's work not handed off for review yet (handedOff), which an approval waits for
}

func (rv *reviews) handleGet(w http.ResponseWriter, r *http.Request) {
	req, ws, ok := rv.request(w, r)
	if !ok {
		return
	}
	if err := rv.reanchor(r.Context(), ws, req.Base); err != nil {
		slog.Warn("cannot keep the comments anchored again", "workspace", ws, "error", err)
	}
	writeJSON(w, rv.view(ws))
}

// view is a workspace's review as GET /api/reviews answers it, its comments in their order (byPlace).
func (rv *reviews) view(ws string) reviewView {
	rv.mu.Lock()
	r := rv.load(ws)
	if r == nil {
		r = rv.fresh(ws)
	}
	v := reviewView{Workspace: ws, Round: r.Round, Comments: slices.Clone(r.Comments), Rounds: slices.Clone(r.Rounds), Edited: slices.Clone(r.Edited),
		Committed: []string{}}
	rv.mu.Unlock()
	slices.SortFunc(v.Comments, byPlace)
	if t, ok, _, _ := rv.ticketOf(ws); ok {
		v.Key, v.Committed, v.BeforeHandoff = t.Key, committedRepos(ws, t), !rv.handedOff(ws, t)
	}
	return v
}

// committedRepos lists the repos of a ticket workspace, as the Changes view groups files ("" for its
// root), whose commit or PR the ticket's ledger records: the commits on their branches that an
// approval may fold its changes into are the ticket's own, where a branch made from another branch
// has that branch's commits on it too. A repo is its worktree's directory in the workspace, else
// its name; one whose worktree is elsewhere is none of the workspace's.
func committedRepos(ws string, t ledgerTicket) []string {
	repos := []string{}
	for name, lr := range t.Repos {
		if lr.Commit == "" && lr.PR == "" {
			continue
		}
		dir := name
		if lr.Worktree != "" {
			rel, err := filepath.Rel(ws, filepath.Clean(lr.Worktree))
			switch {
			case err != nil || rel != "." && !filepath.IsLocal(rel):
				continue
			case rel == ".":
				dir = ""
			default:
				dir = filepath.ToSlash(rel)
			}
		}
		repos = append(repos, dir)
	}
	slices.Sort(repos)
	return slices.Compact(repos)
}

func (rv *reviews) handleCreate(w http.ResponseWriter, r *http.Request) {
	req, ws, ok := rv.request(w, r)
	if !ok {
		return
	}
	switch req.Kind {
	case commentMedia:
		rv.createMedia(w, r, req, ws)
		return
	case commentDoc:
		rv.createDoc(w, req, ws)
		return
	case "":
	default:
		httpErr(w, http.StatusBadRequest, fmt.Errorf("bad kind %q: %s or %s, or none for lines of a file", req.Kind, commentMedia, commentDoc))
		return
	}
	file, err := reviewFile(ws, req.File)
	if err == nil && rv.isSpace(ws) && strings.HasPrefix(file, rv.s.cfg.spaceDocsFolder()+"/") {
		err = fmt.Errorf("%s is among the ticket's documents: comment on the plan in the Plan tab, and on the QA reports and the hand-off in the Artifacts tab's Report", file)
	}
	if err == nil && req.Side != sideNew && req.Side != sideOld {
		err = fmt.Errorf("bad side %q: new or old", req.Side)
	}
	if err == nil && (req.Start == nil || req.End == nil) {
		err = errors.New("start and end are required")
	}
	if err == nil {
		err = commentLines(*req.Start, *req.End)
	}
	var body, anchor string
	if err == nil {
		body, err = commentBody(deref(req.Body))
	}
	if err == nil {
		anchor, err = rv.commentAnchor(r.Context(), ws, file, req.Side, req.Base, *req.Start, *req.End, req.Anchor)
	}
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	now := rv.stamp()
	rv.add(w, ws, reviewComment{File: file, Side: req.Side, Start: *req.Start, End: *req.End, Anchor: anchor, Hunk: hunkLine(req.Hunk), Body: body,
		Author: req.Author, Status: reviewDraft, Created: now, Updated: now})
}

// add keeps a new comment in ws's review, a resolved one going to make room for it, and answers it.
func (rv *reviews) add(w http.ResponseWriter, ws string, c reviewComment) {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	cur := rv.load(ws)
	if cur == nil {
		cur = rv.fresh(ws)
	}
	next := cur.clone()
	if len(next.Comments) >= rv.maxComments && !next.dropResolved() {
		httpErr(w, http.StatusConflict, fmt.Errorf("a review keeps at most %d comments: resolve or delete some", rv.maxComments))
		return
	}
	c.ID = next.newID()
	next.Comments = append(next.Comments, c)
	if err := rv.put(next); err != nil {
		httpErr(w, http.StatusInternalServerError, fmt.Errorf("cannot keep the comment: %w", err))
		return
	}
	writeJSON(w, c)
}

// handleUpdate changes a comment's body, its lines and their text, or the spot of a draft on a
// capture, or its status: resolved, or open again (draft until it was sent). A comment placed anew is
// open; one on a doc keeps its passage, which the reviewer comments on anew to change. The text of its
// new lines is read, and a spot's annotated copy drawn, before rv.mu is taken.
func (rv *reviews) handleUpdate(w http.ResponseWriter, r *http.Request) {
	req, ws, ok := rv.request(w, r)
	if !ok {
		return
	}
	was, ok := rv.find(ws, req.ID)
	if !ok {
		httpErr(w, http.StatusNotFound, errors.New("unknown comment"))
		return
	}
	if err := othersComment(req, was); err != nil {
		httpErr(w, http.StatusForbidden, err)
		return
	}
	var body, anchor string
	var err error
	if req.Body != nil {
		body, err = commentBody(*req.Body)
	}
	start, end, placed := was.Start, was.End, req.Start != nil || req.End != nil || req.Anchor != nil
	if req.Start != nil {
		start = *req.Start
	}
	if req.End != nil {
		end = *req.End
	}
	switch {
	case err == nil && placed && was.isMedia():
		err = errors.New("a comment on a capture has no lines")
	case err == nil && placed && was.isDoc():
		err = errors.New("a comment on a document keeps its passage: comment on the passage anew")
	case err == nil && req.Media != nil && was.isDoc():
		err = errors.New("a comment on a document has no spot")
	case err == nil && req.Media != nil && !was.isMedia():
		err = errors.New("a comment on lines has no spot")
	}
	if err == nil && placed {
		if err = commentLines(start, end); err == nil {
			sent := req.Anchor
			if sent == nil && start == was.Start && end == was.End {
				sent = &was.Anchor
			}
			anchor, err = rv.commentAnchor(r.Context(), ws, was.File, was.Side, req.Base, start, end, sent)
		}
	}
	if err == nil && req.Status != "" && req.Status != reviewResolved && req.Status != "open" {
		err = fmt.Errorf("bad status %q: resolved or open", req.Status)
	}
	if err == nil && req.Status == "open" && was.GitHub != "" {
		err = errors.New("the comment was posted to GitHub with a review: answer it there")
	}
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	var moved reviewMedia
	if req.Media != nil {
		var code int
		if moved, code, err = rv.moveSpot(r.Context(), was, *req.Media); err != nil {
			httpErr(w, code, err)
			return
		}
	}
	rv.mu.Lock()
	defer rv.mu.Unlock()
	cur := rv.load(ws)
	i := -1
	if cur != nil {
		i = cur.comment(req.ID)
	}
	if i < 0 {
		httpErr(w, http.StatusNotFound, errors.New("unknown comment"))
		return
	}
	next := cur.clone()
	c := &next.Comments[i]
	if req.Media != nil {
		if c.Status != reviewDraft || c.Round > 0 {
			httpErr(w, http.StatusConflict, errors.New("the comment was sent, or its capture changed, meanwhile: it keeps its spot"))
			return
		}
		m := c.Media
		m.Shape, m.X, m.Y, m.W, m.H, m.Annotated, m.AnnotatedURL = moved.Shape, moved.X, moved.Y, moved.W, moved.H, moved.Annotated, moved.AnnotatedURL
		c.Media = m
	}
	if req.Body != nil {
		c.Body = body
	}
	if placed {
		c.Start, c.End, c.Anchor = start, end, anchor
		if c.Status == reviewOutdated {
			c.Status = c.reopened()
		}
	}
	switch req.Status {
	case reviewResolved:
		c.Status = reviewResolved
	case "open":
		c.Status = c.reopened()
	}
	c.Updated = rv.stamp()
	if err := rv.put(next); err != nil {
		httpErr(w, http.StatusInternalServerError, fmt.Errorf("cannot keep the comment: %w", err))
		return
	}
	writeJSON(w, *c)
}

// find is the comment id of a workspace's review.
func (rv *reviews) find(ws, id string) (reviewComment, bool) {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	if r := rv.load(ws); r != nil {
		if i := r.comment(id); i >= 0 {
			return r.Comments[i], true
		}
	}
	return reviewComment{}, false
}

func (rv *reviews) handleDelete(w http.ResponseWriter, r *http.Request) {
	req, ws, ok := rv.request(w, r)
	if !ok {
		return
	}
	rv.mu.Lock()
	defer rv.mu.Unlock()
	cur := rv.load(ws)
	i := -1
	if cur != nil {
		i = cur.comment(req.ID)
	}
	if i < 0 {
		httpErr(w, http.StatusNotFound, errors.New("unknown comment"))
		return
	}
	if err := othersComment(req, cur.Comments[i]); err != nil {
		httpErr(w, http.StatusForbidden, err)
		return
	}
	next := cur.clone()
	next.Comments = slices.Delete(next.Comments, i, i+1)
	if err := rv.put(next); err != nil {
		httpErr(w, http.StatusInternalServerError, fmt.Errorf("cannot keep the review: %w", err))
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func deref[T any](p *T) T {
	var zero T
	if p == nil {
		return zero
	}
	return *p
}

// ---- submit

// reviewSent is what POST /api/reviews/submit and POST /api/reviews/deliver answer.
type reviewSent struct {
	OK        bool            `json:"ok"`
	Round     int             `json:"round"`
	Feedback  string          `json:"feedback"`
	Delivered string          `json:"delivered"`         // typed, resumed, started or none
	Working   bool            `json:"working,omitempty"` // typed into a claude at work (Send Now), which runs it once its turn ends
	Session   string          `json:"session"`           // where it went; queued, where it goes, when known
	Conflict  *submitConflict `json:"conflict,omitempty"`
	Queued    bool            `json:"queued,omitempty"`  // the round waits to go out once the agent can take it
	Ahead     []int           `json:"ahead,omitempty"`   // the rounds queued before it, which go first
	Pending   []int           `json:"pending,omitempty"` // an approval held back: the rounds that have not reached the agent
	Prompt    string          `json:"prompt"`
	Status    string          `json:"status"`
	Output    string          `json:"output,omitempty"` // what failed once the prompt went out
}

// deliveredNone is how a round's prompt reached no agent: it waits for the user to paste it.
const deliveredNone = "none"

// conflictFailed is why a round did not reach the agent when the try to send it failed, its detail
// the error: the round stays queued, to be tried again.
const conflictFailed = "failed"

// transientConflicts are the reasons a round cannot reach the agent that pass by themselves: claude
// finishes its turn, gets its answer or registers, the rounds before it go out.
var transientConflicts = []string{"busy", "waiting", "queued"}

// handleSubmit is POST /api/reviews/submit: a round asking for changes, or approving the work or a
// part of it (see sendChanges and approve). A round that cannot reach the agent now, as its claude
// is busy, waits for an answer or runs outside Workbench's terminals, is queued: it comes back with
// ok false, queued and the conflict, as POST /api/tickets/submit's 409 says it, and the dispatcher
// sends it once it can, except to a claude outside Workbench; an approval for that one is left to
// paste there, not queued. While a round asking for changes has not reached the agent, error
// "undelivered" with pending, those rounds, holds an approval of everything back unless force. An
// approval naming a kind (approvalScopeErr), or of a ticket's work not handed off yet
// (approveTooEarly), is refused, 400, nothing recorded. 409 {error: "submitting"} while a submit of the
// workspace or its ticket runs.
func (rv *reviews) handleSubmit(w http.ResponseWriter, r *http.Request) {
	req, ws, ok := rv.request(w, r)
	if !ok {
		return
	}
	summary, err := reviewText(req.Summary, "summary", reviewMaxSummary)
	if err == nil && req.Verdict != verdictChanges && req.Verdict != verdictApprove {
		err = fmt.Errorf("bad verdict %q: changes or approve", req.Verdict)
	}
	var scope *reviewScope
	if err == nil {
		scope, err = scopeOf(ws, req.Scope)
	}
	if err == nil && req.Verdict == verdictApprove {
		err = approvalScopeErr(scope)
	}
	if err == nil && req.Verdict == verdictApprove && req.Author != "" {
		err = fmt.Errorf("%s's round asks for changes: approving is the user's", req.Author)
	}
	var updates map[string]string
	if err == nil {
		updates, err = updatesOf(req.Updates)
	}
	if err == nil && updates != nil && req.Verdict == verdictChanges {
		err = errors.New("updates go with an approval: send a round asking for changes without them")
	}
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	o := rv.ops()
	if o == nil {
		httpErr(w, http.StatusServiceUnavailable, errors.New("the ticket routes are off"))
		return
	}
	t, ticket, code, err := rv.ticketOf(ws)
	if err != nil {
		httpErr(w, code, err)
		return
	}
	if ticket && req.Verdict == verdictApprove && !rv.handedOff(ws, t) {
		httpErr(w, http.StatusBadRequest, approveTooEarly(t))
		return
	}
	release, ok := rv.claimSend(w, o, ws, t, ticket, "a review round of "+t.Key+" is being sent")
	if !ok {
		return
	}
	defer release()
	ctx := context.WithoutCancel(r.Context()) // a round sent goes with its status change
	if err := rv.reanchor(ctx, ws, req.Base); err != nil {
		slog.Warn("cannot keep the comments anchored again", "workspace", ws, "error", err)
	}
	cols, rows := termSize(strconv.Itoa(req.Cols), strconv.Itoa(req.Rows))
	var res reviewSent
	if req.Verdict == verdictApprove {
		res, code, err = rv.approve(ctx, o, ws, t, ticket, summary, scope, updates, req.Force, req.Base, cols, rows)
	} else {
		res, code, err = rv.sendChanges(ctx, o, ws, t, ticket, req.Author, summary, scope, req.Base, cols, rows)
	}
	if err != nil {
		httpErr(w, code, err)
		return
	}
	writeJSON(w, res)
}

// handleDeliver is POST /api/reviews/deliver {workspace, round?, cols?, rows?}, Send Now: the oldest
// queued round of the workspace goes out now as a submit sends it, however lately someone typed
// into its terminal, and into a claude at work too, which runs it once its turn ends (working); given
// round, a round still queued, the rounds before it go first all the same. It answers as POST
// /api/reviews/submit does, the round staying queued while the agent cannot take it, as when its
// claude waits for an answer; 409 {error: "not-queued"} when no round, or not round, is queued.
func (rv *reviews) handleDeliver(w http.ResponseWriter, r *http.Request) {
	req, ws, ok := rv.request(w, r)
	if !ok {
		return
	}
	o := rv.ops()
	if o == nil {
		httpErr(w, http.StatusServiceUnavailable, errors.New("the ticket routes are off"))
		return
	}
	t, ticket, code, err := rv.ticketOf(ws)
	if err != nil {
		httpErr(w, code, err)
		return
	}
	release, ok := rv.claimSend(w, o, ws, t, ticket, "a queued review round of "+t.Key+" is being sent")
	if !ok {
		return
	}
	defer release()
	first, queued := rv.firstQueued(ws)
	switch {
	case req.Round > 0 && !slices.Contains(queued, req.Round):
		writeJSONCode(w, http.StatusConflict, submitConflict{Reason: "not-queued", Detail: fmt.Sprintf("round %d is not queued", req.Round)})
		return
	case len(queued) == 0:
		writeJSONCode(w, http.StatusConflict, submitConflict{Reason: "not-queued", Detail: "no round of this review is queued"})
		return
	}
	cols, rows := termSize(strconv.Itoa(req.Cols), strconv.Itoa(req.Rows))
	res, err := rv.send(context.WithoutCancel(r.Context()), o, ws, t, ticket, first, true, false, cols, rows)
	if err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, res)
}

// claimSend takes what sending a round holds, its ticket's submit slot (tmux being ready) and its
// workspace's, else answers 409 {error: "submitting"}; release gives them back.
func (rv *reviews) claimSend(w http.ResponseWriter, o *ticketOps, ws string, t ledgerTicket, ticket bool, what string) (release func(), ok bool) {
	if ticket {
		if !sessionNameRe.MatchString(t.Key + "-claude") {
			httpErr(w, http.StatusBadRequest, fmt.Errorf("%s cannot name a tmux session", t.Key))
			return nil, false
		}
		if held, free := o.claimSubmit(t.Key, what); !free {
			writeJSONCode(w, http.StatusConflict, submitConflict{Reason: "submitting", Detail: held})
			return nil, false
		}
		if err := o.term.ready(); err != nil {
			o.releaseSubmit(t.Key)
			httpErr(w, http.StatusServiceUnavailable, err)
			return nil, false
		}
	}
	if !rv.claim(ws) {
		if ticket {
			o.releaseSubmit(t.Key)
		}
		writeJSONCode(w, http.StatusConflict, submitConflict{Reason: "submitting", Detail: "a round of this review is being sent"})
		return nil, false
	}
	return func() {
		rv.release(ws)
		if ticket {
			o.releaseSubmit(t.Key)
		}
	}, true
}

func (rv *reviews) claim(ws string) bool {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	if rv.sending[ws] {
		return false
	}
	rv.sending[ws] = true
	return true
}

func (rv *reviews) release(ws string) {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	delete(rv.sending, ws)
}

// sendChanges sends a round asking for changes: it writes the round's feedback file, sends the
// drafts of its scope, and tells the agent to address the feedback (see send). A round whose prompt
// reached no agent is sent again, in place of a new one, while no draft, edit or other summary came
// since in its scope (a retry sends the same summary), unless it is a round of PR feedback, which
// holds GitHub's comments rather than the reviewer's; a queued round older than it goes first. A
// round submitted while others are queued joins them. The change set is read for a scope naming files,
// and for one leaving the code out, whose file says the code is still being reviewed while it has
// changes.
func (rv *reviews) sendChanges(ctx context.Context, o *ticketOps, ws string, t ledgerTicket, ticket bool, author, summary string, scope *reviewScope, base string, cols, rows int) (reviewSent, int, error) {
	var set *changeSet
	if scope.namesFiles() || scope.leavesCode() {
		set = rv.changesOf(ctx, ws, base)
	}
	round, again, code, err := rv.recordChanges(ws, t.Key, ticket && !rv.handedOff(ws, t), author, summary, scope, set)
	if err != nil {
		return reviewSent{}, code, err
	}
	if !again {
		rv.snapRound(ctx, ws, round.N)
	}
	switch first, ahead := rv.firstQueued(ws); {
	case len(ahead) > 0 && again:
		round = first
	case len(ahead) > 0:
		return rv.queueBehind(o, ws, t, ticket, round, ahead), http.StatusOK, nil
	}
	res, err := rv.send(ctx, o, ws, t, ticket, round, true, true, cols, rows)
	if err != nil {
		return res, http.StatusInternalServerError, err
	}
	return res, http.StatusOK, nil
}

// queueBehind queues a round recorded while others are, ahead, to go out after them.
func (rv *reviews) queueBehind(o *ticketOps, ws string, t ledgerTicket, ticket bool, round reviewRound, ahead []int) reviewSent {
	goes := " go first"
	if len(ahead) == 1 {
		goes = " goes first"
	}
	behind := &submitConflict{Reason: "queued", Detail: roundsWord(ahead) + goes}
	if ticket {
		behind.Name = o.claudeSession(t.Key)
	}
	rv.settle(ws, round.N, "", behind, nil)
	return reviewSent{Round: round.N, Feedback: round.Feedback, Delivered: deliveredNone, Session: behind.Name, Conflict: behind, Queued: true,
		Ahead: ahead, Prompt: round.Prompt}
}

// roundsWord names rounds: "round 3", "rounds 3 and 4".
func roundsWord(ns []int) string {
	words := make([]string, len(ns))
	for i, n := range ns {
		words[i] = strconv.Itoa(n)
	}
	if len(ns) == 1 {
		return "round " + words[0]
	}
	return "rounds " + andList(words)
}

// recordChanges records a round asking for changes and writes its feedback file, or finds the round
// to send again (again; see sendChanges). A scope keeps the round to the drafts, the comments still
// open and the reviewer's edits of its files, or of every file with Code, and to the comments on
// captures, on the plan and on the QA reports and the hand-off with Media, Plan and Reports; the
// comments of a queued round go with it. The outdated comments it covers are listed; one never sent
// (round 0), a draft whose passage changed or one saved on a passage gone, is new feedback, as a
// draft is: it makes a round on its own, keeps the last round from being sent again in its place,
// and takes the round's number. early, a ticket's work not handed off yet (handedOff), words the
// first prompt and the file's line saying the code is still being reviewed. A round by an agent,
// author, carries that agent's comments alone, never the reviewer's drafts, open comments or edits,
// which wait for the reviewer's own round, and lists no file as still being reviewed, the reviewer's
// review being none of its own; the reviewer's round carries every author's. It answers the status
// code of its error.
func (rv *reviews) recordChanges(ws, key string, early bool, author, summary string, scope *reviewScope, set *changeSet) (round reviewRound, again bool, code int, err error) {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	cur := rv.load(ws)
	if cur == nil {
		cur = rv.fresh(ws)
	}
	in := func(file string) bool { return author == "" && scope.covers(file, set.repoOf) }
	covered := func(c reviewComment) bool {
		return (author == "" || c.Author == author) && scope.coversComment(c, set.repoOf)
	}
	waiting := map[int]bool{}
	for _, n := range cur.queuedRounds() {
		waiting[n] = true
	}
	fresh := func(c reviewComment) bool { // never sent: this round's
		return c.Status == reviewDraft || c.Status == reviewOutdated && c.Round == 0
	}
	sends := func(c reviewComment) bool {
		return covered(c) && (c.Status == reviewDraft || c.Status == reviewSubmitted && !waiting[c.Round])
	}
	lists := func(c reviewComment) bool { return covered(c) && c.Status == reviewOutdated && !waiting[c.Round] }
	var open []reviewComment
	drafts := false
	for _, c := range cur.Comments {
		if sends(c) || lists(c) && c.Round == 0 {
			open = append(open, c)
		}
		drafts = drafts || covered(c) && fresh(c)
	}
	edited := slices.DeleteFunc(slices.Clone(cur.Edited), func(f string) bool { return !in(f) })
	if n := len(cur.Rounds); n > 0 {
		if last := cur.Rounds[n-1]; last.Verdict == verdictChanges && last.Delivered == "" && !last.fromGitHub() && last.Author == author && !drafts &&
			len(edited) == 0 && (summary == "" || summary == last.Summary) && sameScope(last.Scope, scope) {
			return last, true, 0, nil
		}
	}
	if len(open) == 0 && summary == "" {
		switch {
		case scope.mediaAlone():
			return reviewRound{}, false, http.StatusBadRequest, errors.New("nothing to send for the screenshots and videos: comment on a capture or write a summary")
		case scope.namesFiles():
			return reviewRound{}, false, http.StatusBadRequest, errors.New("nothing to send for these files: leave a comment on them or write a summary")
		case scope != nil:
			return reviewRound{}, false, http.StatusBadRequest, fmt.Errorf("nothing to send for %s: leave a comment there or write a summary", coverage(scope, set, true))
		}
		return reviewRound{}, false, http.StatusBadRequest, errors.New("nothing to send: leave a comment or write a summary")
	}
	stem := rv.feedbackStem(ws)
	dir, err := newDocsDir(rv.s.cfg, stem)
	if err != nil {
		return reviewRound{}, false, http.StatusInternalServerError, err
	}
	n := nextFeedbackRound(rv.roundDirs(ws), stem, cur.Round)
	next := cur.clone()
	doc := feedbackDoc{Round: n, Title: cmp.Or(key, stem), Workspace: ws, Author: author, Summary: summary, Edited: edited,
		CodeLeftOut: scope.leavesCode() && set != nil && len(set.files) > 0, Early: early}
	var ask feedbackAsk
	if scope != nil {
		doc.Covers, ask.Covers = coverage(scope, set, false), coverage(scope, set, true)
		if author == "" {
			doc.Rest = cur.rest(scope, set)
			ask.Rest = byRepo(doc.Rest, set)
		}
	}
	ids := []string{}
	for i, c := range next.Comments {
		switch {
		case sends(c):
			if c.Status == reviewDraft {
				next.Comments[i].Status, next.Comments[i].Round = reviewSubmitted, n
			}
			doc.sent(next.Comments[i])
			ids = append(ids, c.ID)
		case lists(c):
			if c.Round == 0 {
				next.Comments[i].Round = n
				ids = append(ids, c.ID)
			}
			doc.outdated(next.Comments[i])
		}
	}
	all := [][]reviewComment{doc.Plan, doc.Open, doc.Media, doc.Reports, doc.PlanOutdated, doc.Outdated, doc.MediaOutdated, doc.ReportsOutdated}
	for _, comments := range all {
		slices.SortFunc(comments, byPlace)
	}
	if slices.ContainsFunc(slices.Concat(doc.Reports, doc.ReportsOutdated), func(c reviewComment) bool { return c.Doc.Role == docQA }) {
		doc.LatestQA = latestQARun(qaReports(rv.s.cfg, key))
	}
	if scope == nil {
		ask.Carries = carriesOf(slices.Concat(all...))
	}
	path := filepath.Join(dir, stem+feedbackInfix+strconv.Itoa(n)+".md")
	worded := ask
	worded.Early = early
	prompt, err := feedbackPrompt(rv.s.cfg, key, stem, n, path, worded)
	if err != nil {
		return reviewRound{}, false, http.StatusInternalServerError, err
	}
	if err := writeNewFile(path, []byte(feedbackMarkdown(doc))); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return reviewRound{}, false, http.StatusConflict, fmt.Errorf("%s exists already: send the round again", path)
		}
		return reviewRound{}, false, http.StatusInternalServerError, err
	}
	round = reviewRound{N: n, Verdict: verdictChanges, Author: author, Submitted: rv.stamp(), Summary: summary, Comments: ids, Feedback: path,
		Scope: scope, Prompt: prompt, Ask: &ask}
	next.Rounds = append(next.Rounds, round)
	next.Round, next.Edited = n+1, slices.DeleteFunc(next.Edited, in)
	if err := rv.put(next); err != nil {
		_ = os.Remove(path)
		return reviewRound{}, false, http.StatusInternalServerError, fmt.Errorf("cannot keep the review: %w", err)
	}
	return round, false, 0, nil
}

// firstQueued is the workspace's oldest queued round, which goes first, with the numbers of all its
// queued rounds; none when it has none.
func (rv *reviews) firstQueued(ws string) (reviewRound, []int) {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	r := rv.load(ws)
	if r == nil {
		return reviewRound{}, nil
	}
	ns := r.queuedRounds()
	if len(ns) == 0 {
		return reviewRound{}, nil
	}
	return r.Rounds[r.roundAt(ns[0])], ns
}

// send sends a recorded round's prompt now: into a ticket's Claude session as deliverRound reaches
// it (a new conversation only when fresh, or fresh_rounds asks for one), else into the workspace's idle claude terminal. wait (the
// dispatcher and a submit; not Send Now) holds the prompt back while claude works, and passes over a
// terminal someone typed into within rv.quiet, so a prompt never lands in text typed but not sent
// yet; without it a claude at work takes the prompt too (working), Claude Code running it once its
// turn ends, but never one waiting for an answer (see promptable). Once the prompt went out the
// ticket changes as the round says (see advance); else the round is queued, unless a workspace of
// no ticket has no claude terminal to queue it for, when the user pastes its prompt (see settle). An
// error is a try that failed, the answer saying so: the round stays queued, conflict failed, but
// for a prompt typed whose Enter failed (errNotEntered), which waits in claude's input, sent, with
// the error as its output. A ticket's round asking for changes is worded first from what it was
// recorded with (its ask) and the ticket as it stands now, t as the caller just read it: once its work
// is handed off as a round after the hand-off, before it as a round before the hand-off (handedOff),
// so that a round sent before the hand-off and typed after it says what is right then; the round
// keeps the prompt typed. A prompt that cannot be worded, its prompt file broken, is a try that
// failed. A round that reaches a ticket handed off keeps it so once the round sets it implementing
// (keepHandedOff).
func (rv *reviews) send(ctx context.Context, o *ticketOps, ws string, t ledgerTicket, ticket bool, round reviewRound, fresh, wait bool, cols, rows int) (reviewSent, error) {
	handed := ticket && rv.handedOff(ws, t)
	if ticket && round.Verdict == verdictChanges && round.Ask != nil {
		ask := *round.Ask
		ask.Early = !handed
		p, err := feedbackPrompt(rv.s.cfg, t.Key, rv.feedbackStem(ws), round.N, round.Feedback, ask)
		if err != nil {
			return rv.unworded(ws, round, err)
		}
		if p != round.Prompt {
			round.Prompt = p
			rv.setPrompt(ws, round.N, p)
		}
	}
	prompt := round.Prompt
	if prompt == "" {
		var err error
		if prompt, err = feedbackPrompt(rv.s.cfg, t.Key, rv.feedbackStem(ws), round.N, round.Feedback, feedbackAsk{}); err != nil {
			return rv.unworded(ws, round, err)
		}
	}
	res := reviewSent{OK: true, Round: round.N, Feedback: round.Feedback, Delivered: deliveredNone, Prompt: prompt}
	var name, mode string
	var working bool
	var conflict *submitConflict
	var err error
	switch {
	case ticket:
		if wait {
			conflict, err = rv.typedLately(o, t.Key)
		}
		if conflict == nil && err == nil {
			name, mode, working, conflict, err = o.deliverRound(ctx, t, round.N, res.Prompt, fresh, !wait, cols, rows)
		}
	default:
		if name, working, conflict, err = rv.typeIntoIdleClaude(ctx, o, ws, res.Prompt, wait); name != "" {
			mode = submitTyped
		}
	}
	if err != nil && !errors.Is(err, errNotEntered) {
		mode = ""
	}
	rv.settle(ws, round.N, mode, conflict, err)
	switch {
	case err != nil && mode != "":
		res.OK, res.Delivered, res.Working, res.Session, res.Output = false, mode, working, name, err.Error()
		return res, err
	case err != nil:
		res.OK, res.Queued, res.Session = false, true, name
		res.Conflict = &submitConflict{Reason: conflictFailed, Detail: err.Error(), Name: name}
		return res, err
	case conflict != nil:
		res.OK, res.Conflict, res.Queued, res.Session = false, conflict, true, conflict.Name
		return res, nil
	case mode == "":
		return res, nil
	}
	res.Delivered, res.Working, res.Session = mode, working, name
	if ticket {
		if handed {
			rv.keepHandedOff(ws)
		}
		res.Status, res.Output = rv.advance(ctx, o, t.Key, t.Status, round)
		res.OK = res.Output == ""
	}
	return res, nil
}

// unworded settles a round whose prompt could not be worded as a try that failed (settle): it stays
// queued, err its last error, and answers so.
func (rv *reviews) unworded(ws string, round reviewRound, err error) (reviewSent, error) {
	rv.settle(ws, round.N, "", nil, err)
	return reviewSent{Round: round.N, Feedback: round.Feedback, Delivered: deliveredNone, Prompt: round.Prompt, Queued: true,
		Conflict: &submitConflict{Reason: conflictFailed, Detail: err.Error()}}, err
}

// setPrompt keeps the prompt round n of ws's review was worded with as it went out, which the queue
// and Copy Prompt show.
func (rv *reviews) setPrompt(ws string, n int, prompt string) {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	cur := rv.load(ws)
	i := -1
	if cur != nil {
		i = cur.roundAt(n)
	}
	if i < 0 || cur.Rounds[i].Prompt == prompt {
		return
	}
	next := cur.clone()
	next.Rounds[i].Prompt = prompt
	if err := rv.put(next); err != nil {
		slog.Warn("cannot keep a review round's prompt", "workspace", ws, "round", n, "error", err)
	}
}

// settle notes how a try to send round n went: sent by mode, else queued, unless no conflict says
// why it reached nobody, a workspace of no ticket having no claude terminal or an approval left to
// the user (see approve): then its prompt waits for the user to paste it, off the queue. A transient
// conflict is no failed try; any other conflict or error is, and the dispatcher waits longer before
// each next try (retryDelay).
func (rv *reviews) settle(ws string, n int, mode string, conflict *submitConflict, err error) {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	cur := rv.load(ws)
	i := -1
	if cur != nil {
		i = cur.roundAt(n)
	}
	if i < 0 {
		return
	}
	next, now := cur.clone(), rv.stamp()
	rd := &next.Rounds[i]
	failed := err != nil || conflict != nil && !slices.Contains(transientConflicts, conflict.Reason)
	switch {
	case mode != "":
		rd.Delivered, rd.DeliveredAt = mode, now
		delete(rv.retryAt, ws)
	case conflict == nil && err == nil:
		if rd.QueuedAt.IsZero() {
			return
		}
		rd.QueuedAt = time.Time{}
	case rd.QueuedAt.IsZero() || failed:
		if rd.QueuedAt.IsZero() {
			rd.QueuedAt = now
		}
		rv.queued[ws] = true
		if failed {
			rd.Attempts++
			if err != nil {
				rd.LastError = err.Error()
			} else {
				rd.LastError = conflict.Reason + ": " + cmp.Or(conflict.Detail, "the agent cannot take it")
			}
			rv.retryAt[ws] = rv.now().Add(retryDelay(rv.every, rd.Attempts))
		}
	default:
		return
	}
	if err := rv.put(next); err != nil {
		slog.Warn("cannot note how a review round was sent", "workspace", ws, "round", n, "error", err)
	}
}

// retryDelay is how long the dispatcher waits to try again a round that failed to go out attempts
// times: every at first, twice as long after each failure, reviewMaxRetry at most.
func retryDelay(every time.Duration, attempts int) time.Duration {
	d := every
	for i := 1; i < attempts && d < reviewMaxRetry; i++ {
		d *= 2
	}
	return min(d, reviewMaxRetry)
}

// advance changes a ticket as a round that reached its session says, under the CLI lock: a round
// asking for changes sets it implementing with next "address review round N", or, for a ticket in
// research (status as the round's send read it), its next alone, so that Phase 1 stays Phase 1; an
// approval of everything sets it pr-open, and an approval of part of the work implementing with next
// "commit and open draft PRs for round N (covers …)" and review partial, which keeps a refresh from
// taking the PRs opened for that part for the end of the review. It answers the status set, "" for
// none, and what failed. Without a ticket tool it changes nothing, and waits for no CLI lock.
func (rv *reviews) advance(ctx context.Context, o *ticketOps, key, status string, round reviewRound) (set, output string) {
	if o.s.cfg.ticketCLI() == "" {
		return "", ""
	}
	sets := [][2]string{{"status", "implementing"}, {"next", fmt.Sprintf("address review round %d", round.N)}}
	switch {
	case round.Verdict == verdictChanges && status == statusResearch:
		sets = sets[1:]
	case round.Verdict == verdictApproved && round.Scope == nil:
		sets = [][2]string{{"status", "pr-open"}}
	case round.Verdict == verdictApproved:
		sets = [][2]string{{"status", "implementing"},
			{"next", fmt.Sprintf("commit and open draft PRs for round %d (covers %s)", round.N, coverage(round.Scope, nil, true))},
			{"review", "partial"}}
	}
	_ = o.lockCLI(ctx) // waits out a running refresh: ctx does not end
	steps := make([]cliStep, len(sets))
	for i, s := range sets {
		steps[i] = o.runCLI(ctx, "set", key, s[0], s[1])
	}
	o.unlockCLI()
	if sets[0][0] == "status" && steps[0].ok() {
		set = sets[0][1]
	}
	for _, s := range steps {
		if !s.ok() {
			output = joinErrors(output, cliFailure(s))
		}
	}
	return set, output
}

// typedLately is a busy conflict while the ticket's live Claude session got input through Workbench
// within rv.quiet, as from someone typing into its terminal; nil when it got none, or runs nowhere.
func (rv *reviews) typedLately(o *ticketOps, key string) (*submitConflict, error) {
	panes, err := o.panes()
	if err != nil {
		return nil, err
	}
	if pane := ticketPane(panes, key); pane != nil && !pane.Dead {
		return rv.inputConflict(pane.Session), nil
	}
	return nil, nil
}

// inputConflict is a busy conflict while a session got input through Workbench within rv.quiet.
func (rv *reviews) inputConflict(session string) *submitConflict {
	at := inputLogOf(rv.s).at(session)
	if since := rv.now().Sub(at); !at.IsZero() && since < rv.quiet {
		return &submitConflict{Reason: "busy", Detail: fmt.Sprintf("it got input %s ago", max(since, 0).Round(time.Second)), Name: session}
	}
	return nil
}

// undelivered lists the rounds asking for changes that have not reached the agent: those queued,
// and the last round when it is one, the approvals of part of the work since passed over (outside a
// ticket they go to no agent, and one queues behind the rounds queued); round is the number an
// approval would take.
func (rv *reviews) undelivered(ws string) (ns []int, round int) {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	r := rv.load(ws)
	if r == nil {
		return nil, rv.fresh(ws).Round
	}
	for _, rd := range r.Rounds {
		if rd.Verdict == verdictChanges && rd.queued() {
			ns = append(ns, rd.N)
		}
	}
	for i := len(r.Rounds) - 1; i >= 0; i-- {
		last := r.Rounds[i]
		if last.Verdict == verdictApproved && last.Scope != nil {
			continue
		}
		if last.Verdict == verdictChanges && last.Delivered == "" && !slices.Contains(ns, last.N) {
			ns = append(ns, last.N)
		}
		break
	}
	return ns, nextFeedbackRound(rv.roundDirs(ws), rv.feedbackStem(ws), r.Round)
}

// approvalScopeErr refuses what an approval cannot cover: it commits files, so its scope names repos or
// files, or nothing for everything, and the comments on captures and docs go with a round asking for
// changes; nil for a scope it can.
func approvalScopeErr(sc *reviewScope) error {
	switch {
	case sc == nil || !sc.Code && !sc.Media && !sc.Plan && !sc.Reports:
		return nil
	case sc.Media:
		return errors.New("an approval commits files: approve everything, or pick repos or files; comments on captures go with a round asking for changes")
	case sc.Plan || sc.Reports:
		return errors.New("an approval commits files: approve everything, or pick repos or files; comments on the plan, the QA reports and the hand-off go with a round asking for changes")
	}
	return errors.New("an approval of all the code is an approval of everything: send it without a scope")
}

// handedOff reports whether a ticket's work has been handed off for review, which an approval needs
// and a round's prompt says: awaiting review or past it; in another status but research
// (implementing or verifying again during a review round, back in the to-do lane, parked) with its
// hand-off, <KEY>-review.md, in its docs folders, or once a round of its review, ws's, reached its
// session handed off, which then set it implementing (review.HandedOff). A ticket in research is
// being planned, whatever its folders hold.
func (rv *reviews) handedOff(ws string, t ledgerTicket) bool {
	switch t.Status {
	case statusResearch:
		return false
	case statusAwaitingReview, statusPROpen, statusInReview, statusMerged, statusDone:
		return true
	}
	return rv.reachedHandedOff(ws) || findTicketDoc(rv.s.cfg, t.Key, t.Key+"-review.md") != ""
}

// reachedHandedOff reports whether a round of ws's review reached the ticket's session once its work
// was handed off.
func (rv *reviews) reachedHandedOff(ws string) bool {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	r := rv.load(ws)
	return r != nil && r.HandedOff
}

// keepHandedOff notes that a round of ws's review reached the ticket's session once its work was
// handed off: the round sets it implementing, and the work stays handed off, whatever its folders
// hold (handedOff).
func (rv *reviews) keepHandedOff(ws string) {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	cur := rv.load(ws)
	if cur == nil || cur.HandedOff {
		return
	}
	next := cur.clone()
	next.HandedOff = true
	if err := rv.put(next); err != nil {
		slog.Warn("cannot note that a review's work was handed off", "workspace", ws, "error", err)
	}
}

// approveTooEarly is why an approval of a ticket not handed off is refused: it commits the work and
// opens draft PRs, and the plan is approved at the session's gate.
func approveTooEarly(t ledgerTicket) error {
	if t.Status == statusResearch {
		return fmt.Errorf("an approval commits the work and opens draft PRs: %s is still being planned; to approve the plan, answer its session's gate in the terminal", t.Key)
	}
	return fmt.Errorf("an approval commits the work and opens draft PRs: %s has no hand-off yet; approve once the work is handed off for review", t.Key)
}

// approve records a round approving the work, or the part of it a scope covers (see
// recordApproval), and sends it as sendChanges sends a round asking for changes: behind the rounds
// queued, else now. Once recorded it answers as the round stands, never an error: a try that failed
// leaves it queued (conflict failed), for an approval sent again would be recorded twice. One that
// meets a claude outside Workbench is the user's to paste there, and is not queued: once that claude
// exited, Workbench would resume it on the approval again, committing and pushing a second time.
// While a round asking for changes has not reached the agent, an approval of everything needs force,
// which takes every queued round off the queue. Outside a ticket it is only recorded, telling no
// agent.
func (rv *reviews) approve(ctx context.Context, o *ticketOps, ws string, t ledgerTicket, ticket bool, summary string, scope *reviewScope,
	updates map[string]string, force bool, base string, cols, rows int) (reviewSent, int, error) {
	if scope == nil && !force {
		if pending, round := rv.undelivered(ws); len(pending) > 0 {
			have := " have"
			if len(pending) == 1 {
				have = " has"
			}
			return reviewSent{Round: round, Delivered: deliveredNone, Pending: pending,
				Conflict: &submitConflict{Reason: "undelivered", Detail: roundsWord(pending) + have + " not reached the agent yet"}}, http.StatusOK, nil
		}
	}
	var set *changeSet
	if scope != nil {
		set = rv.changesOf(ctx, ws, base)
	}
	round, code, err := rv.recordApproval(ws, t.Key, ticket, summary, scope, set, coveredUpdates(updates, scope, set), force)
	if err != nil {
		return reviewSent{}, code, err
	}
	rv.snapRound(ctx, ws, round.N)
	if !ticket {
		return reviewSent{OK: true, Round: round.N, Delivered: deliveredNone}, http.StatusOK, nil
	}
	if _, ahead := rv.firstQueued(ws); len(ahead) > 0 {
		return rv.queueBehind(o, ws, t, ticket, round, ahead), http.StatusOK, nil
	}
	res, err := rv.send(ctx, o, ws, t, ticket, round, true, true, cols, rows)
	switch {
	case err != nil:
		slog.Warn("an approval was recorded, but sending it failed", "workspace", ws, "round", round.N, "error", err)
	case res.Conflict != nil && res.Conflict.Reason == conflictExternal:
		rv.settle(ws, round.N, "", nil, nil)
		res.Queued = false
	}
	return res, http.StatusOK, nil
}

// recordApproval records a round approving the work, or the part of it a scope covers: it resolves
// the comments it covers (coversComment), those on captures with everything only, drops the
// reviewer's edits of its files and, in a ticket workspace, words the prompt telling the ticket's
// session, writing the approval file the prompt names when there is more to say than that everything
// is approved. An approval of everything with force takes the queued rounds off the queue. It answers
// the status code of its error.
func (rv *reviews) recordApproval(ws, key string, ticket bool, summary string, scope *reviewScope, set *changeSet, updates map[string]string,
	force bool) (reviewRound, int, error) {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	cur := rv.load(ws)
	if cur == nil {
		cur = rv.fresh(ws)
	}
	stem := rv.feedbackStem(ws)
	n := nextFeedbackRound(rv.roundDirs(ws), stem, cur.Round)
	round := reviewRound{N: n, Verdict: verdictApproved, Submitted: rv.stamp(), Summary: summary, Comments: []string{}, Scope: scope, Updates: updates}
	more := scope != nil || updates != nil || summary != ""
	if ticket && !more {
		prompt, err := approvalPrompt(rv.s.cfg, key, 0, "", nil, nil)
		if err != nil {
			return reviewRound{}, http.StatusInternalServerError, err
		}
		round.Prompt = prompt
	}
	if ticket && more {
		dir, err := newDocsDir(rv.s.cfg, stem)
		if err != nil {
			return reviewRound{}, http.StatusInternalServerError, err
		}
		doc := approvalDoc{Round: n, Key: key, Updates: updates, Summary: summary}
		if scope != nil {
			doc.Covers, doc.Rest, doc.Files = coverage(scope, set, false), byRepo(cur.rest(scope, set), set), set.covered(scope)
			if len(doc.Files) == 0 {
				doc.Repos, doc.Files = scope.Repos, scope.Files
			}
		}
		path := filepath.Join(dir, stem+approvalInfix+strconv.Itoa(n)+".md")
		prompt, err := approvalPrompt(rv.s.cfg, key, n, path, scope, set)
		if err != nil {
			return reviewRound{}, http.StatusInternalServerError, err
		}
		if err := writeNewFile(path, []byte(approvalMarkdown(doc))); err != nil {
			if errors.Is(err, fs.ErrExist) {
				return reviewRound{}, http.StatusConflict, fmt.Errorf("%s exists already: approve again", path)
			}
			return reviewRound{}, http.StatusInternalServerError, err
		}
		round.Feedback, round.Prompt = path, prompt
	}
	in := func(file string) bool { return scope.covers(file, set.repoOf) }
	next := cur.clone()
	for i, c := range next.Comments {
		if c.Status != reviewResolved && scope.coversComment(c, set.repoOf) {
			next.Comments[i].Status, next.Comments[i].Updated = reviewResolved, round.Submitted
			round.Comments = append(round.Comments, c.ID)
		}
	}
	if scope == nil && force {
		for i := range next.Rounds {
			if next.Rounds[i].queued() {
				next.Rounds[i].QueuedAt = time.Time{}
			}
		}
		delete(rv.retryAt, ws)
	}
	next.Rounds = append(next.Rounds, round)
	next.Round, next.Edited = n+1, slices.DeleteFunc(next.Edited, in)
	if err := rv.put(next); err != nil {
		if round.Feedback != "" {
			_ = os.Remove(round.Feedback)
		}
		return reviewRound{}, http.StatusInternalServerError, fmt.Errorf("cannot keep the review: %w", err)
	}
	return round, 0, nil
}

// approvalPrompt tells a ticket's session that a round approved the work, or the part of it a scope
// covers, the approval file at path of round n saying more, as the approve operation says
// (operations.go); round 0, of no file, approves everything.
func approvalPrompt(cfg *config, key string, n int, path string, scope *reviewScope, set *changeSet) (string, error) {
	covers := ""
	if scope != nil {
		covers = coverage(scope, set, true)
	}
	return cfg.approvalMessage(key, n, path, covers)
}

// typeIntoIdleClaude types a prompt into the workspace's idle claude terminal that was active last,
// and names its session; wait passes over one that got input through Workbench within rv.quiet,
// and without it (Send Now) a claude at work takes the prompt when none is idle (working; see
// promptable). When none takes it a conflict names one that does not; "" and no conflict when the
// workspace has no claude terminal, or there are no terminals.
func (rv *reviews) typeIntoIdleClaude(ctx context.Context, o *ticketOps, ws, prompt string, wait bool) (name string, working bool, conflict *submitConflict, err error) {
	if o.term.ready() != nil {
		return "", false, nil, nil
	}
	panes, err := o.panes()
	if err != nil {
		return "", false, nil, err
	}
	var reg claudeRegistry
	procs := reg.live(ctx, rv.s.cfg.claudeSessionsDir(), o.now())
	var best *tmuxPane
	for _, p := range panesBySession(panes) {
		if p.Workspace != ws || p.Dead || paneAgent(p) != sessionClaude {
			continue
		}
		works, not := o.promptable(paneProc(procs, p, reg.parent), p, !wait)
		if not == nil && wait {
			not = rv.inputConflict(p.Session)
		}
		if not != nil {
			conflict = cmp.Or(conflict, not)
			continue
		}
		if best == nil || working && !works || working == works && p.Activity > best.Activity {
			best, working = p, works
		}
	}
	if best == nil {
		return "", false, conflict, nil
	}
	return best.Session, working, nil, o.typePrompt(best.Session, prompt)
}

// feedbackPrompt tells the agent to address a round's feedback: a ticket's session as the review_round
// operation says (operations.go), before or after the hand-off (ask.Early); another workspace's
// claude, of stem, in its reply. A round with a scope says what it covers, and what the reviewer is
// still reviewing (rest), which the agent leaves alone; a round of everything what it carries, when
// that is a doc's comments or several kinds (carriesOf).
func feedbackPrompt(cfg *config, key, stem string, n int, path string, ask feedbackAsk) (string, error) {
	if key != "" {
		return cfg.reviewRoundMessage(key, n, path, ask)
	}
	prompt := roundHead(stem, strconv.Itoa(n), path, ask) + " and address every comment, keep the reviewer's own edits, then answer each comment"
	if ask.Rest != "" {
		prompt += "; the reviewer is still reviewing " + ask.Rest + ": leave those files alone unless a fix here needs them, and say so in your answer"
	}
	return prompt + ".", nil
}

// ---- the dispatcher

// dispatch sends the queued rounds every interval until stop closes (see dispatchOnce).
func (rv *reviews) dispatch(every time.Duration, stop <-chan struct{}) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-stop:
			return
		case <-tick.C:
			rv.dispatchOnce(context.Background())
		}
	}
}

// dispatchOnce sends the oldest queued round of each workspace whose agent can take it now, one
// prompt at a time (see dispatchTo).
func (rv *reviews) dispatchOnce(ctx context.Context) {
	wss := rv.queuedWorkspaces()
	if len(wss) == 0 {
		return
	}
	o := rv.ops()
	if o == nil || o.term.ready() != nil {
		return
	}
	for _, ws := range wss {
		rv.dispatchTo(ctx, o, ws)
	}
}

// dispatchTo sends a workspace's oldest queued round once its agent can take it: a ticket's Claude
// session idle and its terminal quiet for rv.quiet, or exited, to be resumed, never a new
// conversation but the round's own under fresh_rounds (deliverRound); outside a ticket, the workspace's idle and quiet claude terminal. A round that
// failed to go out is tried again after retryDelay. A workspace of no ticket whose claude terminals
// are all gone has nowhere to send it: it, and so each queued round in turn, is left for the user
// to paste. It skips a workspace whose round a submit is sending.
func (rv *reviews) dispatchTo(ctx context.Context, o *ticketOps, ws string) {
	rv.mu.Lock()
	wait := rv.now().Before(rv.retryAt[ws])
	rv.mu.Unlock()
	if wait {
		return
	}
	t, ticket, _, err := rv.ticketOf(ws)
	if err != nil {
		return // the ledger cannot tell now: next time
	}
	if ticket {
		if !sessionNameRe.MatchString(t.Key + "-claude") {
			return
		}
		if _, free := o.claimSubmit(t.Key, "a queued review round of "+t.Key+" is being sent"); !free {
			return
		}
		defer o.releaseSubmit(t.Key)
	}
	if !rv.claim(ws) {
		return
	}
	defer rv.release(ws)
	round, queued := rv.firstQueued(ws)
	if len(queued) == 0 {
		rv.mu.Lock()
		delete(rv.queued, ws)
		delete(rv.retryAt, ws)
		rv.mu.Unlock()
		return
	}
	switch res, err := rv.send(ctx, o, ws, t, ticket, round, false, true, defaultCols, defaultRows); {
	case err != nil:
		slog.Warn("cannot send a queued review round", "workspace", ws, "round", round.N, "error", err)
	case res.Output != "":
		slog.Warn("a queued review round went out, but the ticket was not updated", "workspace", ws, "round", round.N, "error", res.Output)
	}
}

// queuedWorkspaces lists the workspaces with queued rounds, sorted: those whose review file had some
// as Workbench started, and those queued since.
func (rv *reviews) queuedWorkspaces() []string {
	rv.scanOnce.Do(func() {
		found := rv.queuedOnDisk()
		rv.mu.Lock()
		defer rv.mu.Unlock()
		for _, ws := range found {
			rv.queued[ws] = true
		}
	})
	rv.mu.Lock()
	defer rv.mu.Unlock()
	return slices.Sorted(maps.Keys(rv.queued))
}

// queuedOnDisk lists the workspaces whose review file holds a queued round, reading the files'
// rounds only.
func (rv *reviews) queuedOnDisk() []string {
	if rv.dir == "" {
		return nil
	}
	ents, _ := os.ReadDir(rv.dir)
	var wss []string
	for _, e := range ents {
		if !reviewNameRe.MatchString(e.Name()) {
			continue
		}
		data, err := os.ReadFile(filepath.Join(rv.dir, e.Name()))
		if err != nil {
			continue
		}
		var r struct {
			Workspace string        `json:"workspace"`
			Rounds    []reviewRound `json:"rounds"`
		}
		if json.Unmarshal(data, &r) == nil && r.Workspace != "" && rv.file(r.Workspace) == filepath.Join(rv.dir, e.Name()) &&
			slices.ContainsFunc(r.Rounds, reviewRound.queued) {
			wss = append(wss, r.Workspace)
		}
	}
	return wss
}

// ---- the feedback file

// feedbackDoc is what a round's feedback file says.
type feedbackDoc struct {
	Round           int
	Title           string // the ticket's key, or the workspace's name
	Workspace       string
	Author          string // the agent whose round it is; "" for the reviewer's
	Covers          string // what a round with a scope covers (coverage)
	CodeLeftOut     bool   // the round leaves the code out while the workspace has changes: the code is still being reviewed
	Early           bool   // recorded before the ticket's work was handed off (handedOff)
	Summary         string
	Plan            []reviewComment // on the plan and an nt- item's brief, sent with the round, by doc and line
	Open            []reviewComment // on lines, sent with the round, in the order of their files and lines
	Media           []reviewComment // on captures, sent with the round, by capture and spot
	Reports         []reviewComment // on the QA reports and the hand-off, sent with the round, by doc and line
	PlanOutdated    []reviewComment
	Outdated        []reviewComment
	MediaOutdated   []reviewComment
	ReportsOutdated []reviewComment
	LatestQA        int // the ticket's latest QA run, for the comments on its QA reports
	Edited          []string
	Rest            []string // the changed files the reviewer has sent no feedback on yet
}

// sent adds a comment the round sends to the section of its kind.
func (f *feedbackDoc) sent(c reviewComment) {
	switch {
	case c.isMedia():
		f.Media = append(f.Media, c)
	case c.isDoc() && c.Doc.onPlan():
		f.Plan = append(f.Plan, c)
	case c.isDoc():
		f.Reports = append(f.Reports, c)
	default:
		f.Open = append(f.Open, c)
	}
}

// outdated adds an outdated comment the round names to the section of its kind.
func (f *feedbackDoc) outdated(c reviewComment) {
	switch {
	case c.isMedia():
		f.MediaOutdated = append(f.MediaOutdated, c)
	case c.isDoc() && c.Doc.onPlan():
		f.PlanOutdated = append(f.PlanOutdated, c)
	case c.isDoc():
		f.ReportsOutdated = append(f.ReportsOutdated, c)
	default:
		f.Outdated = append(f.Outdated, c)
	}
}

// feedbackMarkdown is a round's feedback file: its title, where the files are, what a round with a
// scope covers, that the code is still being reviewed for a round that leaves it out while it has
// changes, the summary, every open comment on the plan by plan and line with the passage it is on,
// every open comment on lines by file and line with the lines it is on, every open comment on a
// capture by capture and spot with the paths the agent opens, every open comment on the QA reports
// and the hand-off as those on the plan, the outdated ones of each kind, the files the reviewer
// changed, and those still being reviewed. An agent's round names the agent under the workspace, and
// each comment an agent wrote names it (authorNote).
func feedbackMarkdown(f feedbackDoc) string {
	parts := []string{fmt.Sprintf("# Review feedback, round %d — %s", f.Round, f.Title),
		"Workspace: `" + f.Workspace + "`; the paths below are relative to it."}
	if f.Author != "" {
		parts = append(parts, "Reviewer: "+f.Author+" (agent). These comments are an agent's review, not the user's.")
	}
	if f.Covers != "" {
		parts = append(parts, "This round covers: "+f.Covers+".")
	}
	switch {
	case f.CodeLeftOut && f.Early:
		parts = append(parts, codeLeftOutEarlyLine)
	case f.CodeLeftOut:
		parts = append(parts, mediaOnlyLine)
	}
	if f.Summary != "" {
		parts = append(parts, demoteHeadings(f.Summary))
	}
	docSection := func(heading, intro string, comments []reviewComment) {
		if len(comments) > 0 {
			parts = append(parts, heading, intro)
			for _, c := range comments {
				parts = append(parts, feedbackDocComment(c, f.Round, f.LatestQA)...)
			}
		}
	}
	docSection("## Comments on the plan", planIntro, f.Plan)
	if len(f.Open) > 0 {
		parts = append(parts, "## Comments")
		for _, c := range f.Open {
			parts = append(parts, feedbackComment(c, f.Round)...)
		}
	}
	if len(f.Media) > 0 {
		intro := mediaIntro
		if f.Early {
			intro = mediaIntroEarly
		}
		parts = append(parts, "## Comments on screenshots and videos", intro)
		for _, c := range f.Media {
			parts = append(parts, feedbackMediaComment(c, f.Round)...)
		}
	}
	docSection("## Comments on the QA reports and the hand-off", reportsIntro, f.Reports)
	docSection("## Outdated comments on the plan", planOutdatedIntro, f.PlanOutdated)
	if len(f.Outdated) > 0 {
		parts = append(parts, "## Outdated comments", "The lines these comments were left on have changed since: check whether they still apply.")
		for _, c := range f.Outdated {
			parts = append(parts, feedbackComment(c, f.Round)...)
		}
	}
	if len(f.MediaOutdated) > 0 {
		parts = append(parts, "## Outdated comments on screenshots and videos", mediaOutdatedIntro)
		for _, c := range f.MediaOutdated {
			parts = append(parts, feedbackMediaComment(c, f.Round)...)
		}
	}
	docSection("## Outdated comments on the QA reports and the hand-off", reportsOutdatedIntro, f.ReportsOutdated)
	if len(f.Edited) > 0 {
		parts = append(parts, editsPart(f.Edited)...)
	}
	if len(f.Rest) > 0 {
		files := make([]string, 0, min(len(f.Rest), reviewMaxRest)+1)
		for _, r := range f.Rest[:min(len(f.Rest), reviewMaxRest)] {
			files = append(files, "- "+r)
		}
		if more := len(f.Rest) - reviewMaxRest; more > 0 {
			files = append(files, "- … and "+counted(more, "more file"))
		}
		parts = append(parts, "## Still being reviewed",
			"The reviewer has sent no feedback on these changed files yet: leave them alone unless a fix for this round needs them, and say so if one does.",
			strings.Join(files, "\n"))
	}
	return strings.Join(parts, "\n\n") + "\n"
}

// feedbackComment is a comment as a feedback file lists it: its file and lines, which version they
// are of and since when it is open when either needs saying, their text, and the comment.
func feedbackComment(c reviewComment, round int) []string {
	out := []string{fmt.Sprintf("### %s:%d-%d", c.File, c.Start, c.End)}
	notes := authorNote(c)
	if c.Side == sideOld {
		notes = append(notes, "On the lines as they were before the change.")
	}
	if c.Round > 0 && c.Round < round {
		notes = append(notes, fmt.Sprintf("Still open from round %d.", c.Round))
	}
	if len(notes) > 0 {
		out = append(out, "_"+strings.Join(notes, " ")+"_")
	}
	return append(out, codeFence(c.Anchor, fenceLang(c.File)), demoteHeadings(c.Body))
}

// authorNote names the agent that wrote a comment, first among the notes under its heading, so that
// the heading keeps naming its place alone; none for the reviewer's.
func authorNote(c reviewComment) []string {
	if c.Author == "" {
		return nil
	}
	return []string{"By " + c.Author + " (agent)."}
}

// fenceLang is the code fence language of a file: its extension, or the language fenceLangs maps it
// to.
func fenceLang(file string) string {
	switch name := path.Base(file); name {
	case "Makefile", "GNUmakefile":
		return "makefile"
	case "Dockerfile":
		return "dockerfile"
	}
	ext := strings.ToLower(strings.TrimPrefix(path.Ext(file), "."))
	return cmp.Or(fenceLangs[ext], ext)
}

// ---- the approval file

// approvalDoc is what a round's approval file says.
type approvalDoc struct {
	Round   int
	Key     string
	Covers  string            // what an approval of part of the work covers (coverage); "" for all of it
	Rest    string            // the changed files still being reviewed, by repo (byRepo)
	Repos   []string          // the repos whose changes an approval of part of the work commits, when it covers no changed file known
	Files   []string          // the files it commits: its changed files, else those its scope names
	Updates map[string]string // repo -> how the changes reach the commits it has on its branch
	Summary string
}

// updateWords tells the agent how the changes reach the commits a repo has on its branch, by update.
var updateWords = map[string]string{
	updateAmend: "amend. Fold these changes into the repo's commit (`git commit --amend`; in a repo with granular commits, fixup commits " +
		"squashed into the commits they belong to with `git rebase --autosquash --autostash $(git merge-base HEAD origin/main)`), then push " +
		"with `git push --force-with-lease --force-if-includes`. This approval is the reviewer's go-ahead for that force push.",
	updateFollowUp: "follow-up. Add new commits on top and push normally; no force push.",
}

// approvalMarkdown is a round's approval file: its title, what it approves and what is still being
// reviewed, the files an approval of part of the work commits, how the changes reach the commits
// each repo has on its branch already, and the summary.
func approvalMarkdown(f approvalDoc) string {
	verdict := "Approved: everything."
	if f.Covers != "" {
		verdict = "Approved in part: " + f.Covers + "."
		if f.Rest != "" {
			verdict += "  \nStill being reviewed: " + f.Rest + "."
		}
	}
	parts := []string{fmt.Sprintf("# %s approval, round %d", f.Key, f.Round), verdict}
	if f.Covers != "" {
		intro := "Commit these files only; leave every other change uncommitted:"
		switch {
		case len(f.Repos) > 0 && len(f.Files) > 0:
			intro = "Commit the changes of these repos and files only; leave every other change uncommitted:"
		case len(f.Repos) > 0:
			intro = "Commit the changes of these repos only; leave every other change uncommitted:"
		}
		lines := []string{intro}
		for _, repo := range f.Repos {
			lines = append(lines, "- "+repoName(repo))
		}
		for _, file := range f.Files {
			lines = append(lines, "- "+file)
		}
		parts = append(parts, "## Files", strings.Join(lines, "\n"))
	}
	if len(f.Updates) > 0 {
		lines := make([]string, 0, len(f.Updates))
		for _, repo := range slices.Sorted(maps.Keys(f.Updates)) {
			lines = append(lines, "- "+repoName(repo)+": "+updateWords[f.Updates[repo]])
		}
		parts = append(parts, "## Commits already on the branch", strings.Join(lines, "\n"))
	}
	if f.Summary != "" {
		parts = append(parts, "## Summary", demoteHeadings(f.Summary))
	}
	return strings.Join(parts, "\n\n") + "\n"
}

// ---- the dashboard and the editor

// summary sums up a workspace's review for its ticket's card; nil when it has none.
func (rv *reviews) summary(ws string) *reviewSummary {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	r := rv.load(filepath.Clean(ws))
	if r == nil {
		return nil
	}
	s := &reviewSummary{Round: r.Round}
	for _, c := range r.Comments {
		switch c.Status {
		case reviewDraft:
			s.Open++
			s.Drafts++
		case reviewSubmitted:
			s.Open++
		case reviewOutdated:
			s.Outdated++
		}
	}
	if n := len(r.Rounds); n > 0 {
		last := r.Rounds[n-1]
		s.Verdict, s.Submitted, s.Partial = last.Verdict, rfc3339(last.Submitted), last.Verdict == verdictApproved && last.Scope != nil
	}
	if s.Queued = r.queuedRounds(); len(s.Queued) > 0 {
		s.QueueError = r.Rounds[r.roundAt(s.Queued[0])].LastError
	}
	return s
}

// edited records that the reviewer saved path, a file of the project at root, in the review of root
// until its next round: a ticket workspace gets a review for it, another workspace only keeps it in
// a review it has. A doc of a ticket workspace's docs folder, its plan or hand-off, is none of the
// changes, as it was none while the docs were kept in docs_dir only.
func (rv *reviews) edited(root, file string) {
	ws := filepath.Clean(root)
	rel, err := filepath.Rel(ws, file)
	if err != nil || rel == "." || !filepath.IsLocal(rel) {
		return
	}
	rel = filepath.ToSlash(rel)
	if rv.isSpace(ws) && strings.HasPrefix(rel, rv.s.cfg.spaceDocsFolder()+"/") {
		return
	}
	rv.mu.Lock()
	defer rv.mu.Unlock()
	cur := rv.load(ws)
	switch {
	case cur == nil && !rv.isSpace(ws):
		return
	case cur == nil:
		cur = rv.fresh(ws)
	case slices.Contains(cur.Edited, rel) || len(cur.Edited) >= reviewMaxEdited:
		return
	}
	next := cur.clone()
	next.Edited = append(next.Edited, rel)
	slices.Sort(next.Edited)
	if err := rv.put(next); err != nil {
		slog.Warn("cannot note the reviewer's edit in the review", "workspace", ws, "file", rel, "error", err)
	}
}

// cliFailure says how a CLI command failed: the command and its first line of output.
func cliFailure(st cliStep) string {
	return fmt.Sprintf("%s failed: %s", st.Cmd, cmp.Or(headLine(st.Output), "exit status "+strconv.Itoa(st.ExitCode)))
}

func joinErrors(a, b string) string {
	if a == "" {
		return b
	}
	return a + "; " + b
}

// paneAgent is what Workbench started in a pane, by its tags: claude (a ticket session runs claude),
// codex or shell.
func paneAgent(p *tmuxPane) string {
	switch {
	case p.Kind == "claude" || p.Kind == "ticket" || p.Kind == "" && p.Role == "ticket":
		return "claude"
	case p.Kind == "":
		return "shell"
	}
	return p.Kind
}

// paneProc is the live Claude process of a pane: the pane's own process or its child, else the one
// whose tmux field names the pane.
func paneProc(procs []claudeProc, pane *tmuxPane, parent func(int) int) *claudeProc {
	for i, p := range procs {
		if pane.PanePID > 1 && (p.PID == pane.PanePID || parent(p.PID) == pane.PanePID) {
			return &procs[i]
		}
	}
	for i, p := range procs {
		if session, id, ok := tmuxPaneOf(p.Tmux); ok && session == pane.Session && id == pane.PaneID {
			return &procs[i]
		}
	}
	return nil
}

// panesBySession picks one pane per tmux session: the active pane of its active window.
func panesBySession(panes []tmuxPane) []*tmuxPane {
	var out []*tmuxPane
	at := map[string]int{}
	for i := range panes {
		p := &panes[i]
		if j, ok := at[p.Session]; !ok {
			at[p.Session] = len(out)
			out = append(out, p)
		} else if p.active && !out[j].active {
			out[j] = p
		}
	}
	return out
}

// ticketPane is the active pane of the ticket's Claude session in the terminals: a claude session
// tagged with its key, its own session (ownsTicket) first, then the one active last.
func ticketPane(panes []tmuxPane, key string) *tmuxPane {
	rank := func(p *tmuxPane) int {
		if ownsTicket(key, p.Session, p.Kind, p.Role, p.Ticket) {
			return 1
		}
		return 0
	}
	var best *tmuxPane
	for _, p := range panesBySession(panes) {
		if p.Ticket == key && paneAgent(p) == sessionClaude &&
			(best == nil || rank(p) > rank(best) || rank(p) == rank(best) && p.Activity > best.Activity) {
			best = p
		}
	}
	return best
}

// unsentPRFeedback is the newest round of PR feedback that has not reached the agent, queued or not,
// whose items include every item of prs.
func (r *review) unsentPRFeedback(prs []prFeedback) (reviewRound, bool) {
	for i := len(r.Rounds) - 1; i >= 0; i-- {
		rd := r.Rounds[i]
		if !rd.fromGitHub() || rd.Delivered != "" {
			continue
		}
		if !slices.ContainsFunc(prs, func(pr prFeedback) bool {
			return slices.ContainsFunc(pr.Items, func(it prItem) bool { return !slices.Contains(rd.PRFeedback, it.ID) })
		}) {
			return rd, true
		}
	}
	return reviewRound{}, false
}

// handlePRFeedback is POST /api/reviews/pr-feedback {workspace, ids?, prs?, cols?, rows?}, Send to
// agent: the feedback of the PRs of a ticket's space, or of those prs names, each one of them
// (workspaceFeedback, what is kept of it; 400 for one it does not list), its
// unresolved items of ids (the page sends those its confirm counted) or else all of others'
// (pickPRFeedback), becomes a round asking for changes (recordPRFeedback; a round of them that has
// not reached the agent yet goes again instead) sent as a submit sends one: behind the rounds queued
// before it, else into the ticket's session as deliverPrompt reaches it (a new conversation only
// when the ticket has none), queued while it cannot take it. It answers as POST /api/reviews/submit
// does (prFeedbackSent). 400 outside a ticket's space, for bad ids and with nothing to send; 502,
// sending nothing, when gh could not read a PR whose items it would send (feedbackUnread); 409
// {error: "submitting"} while a round of the workspace or a submit of its ticket is being sent; 503
// while GitHub is off.
func (rv *reviews) handlePRFeedback(w http.ResponseWriter, r *http.Request) {
	req, ws, ok := rv.request(w, r)
	if !ok {
		return
	}
	if !rv.s.cfg.githubOn() {
		httpErr(w, http.StatusServiceUnavailable, errGitHubOff)
		return
	}
	if err := feedbackIDs(req.IDs); err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	if len(req.PRs) > maxWorkspacePRs {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("name at most %d pull requests", maxWorkspacePRs))
		return
	}
	o := rv.ops()
	if o == nil {
		httpErr(w, http.StatusServiceUnavailable, errors.New("the ticket routes are off"))
		return
	}
	t, ticket, code, err := rv.ticketOf(ws)
	switch {
	case err != nil:
		httpErr(w, code, err)
		return
	case !ticket:
		httpErr(w, http.StatusBadRequest, fmt.Errorf("%s is no ticket's workspace: PR feedback goes to a ticket's Claude session", ws))
		return
	}
	ctx := context.WithoutCancel(r.Context()) // a round sent goes with its status change
	fb, err := o.prs.workspaceFeedback(ctx, ws, req.PRs, false)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	if err := feedbackUnread(fb.PRs, req.IDs); err != nil {
		httpErr(w, http.StatusBadGateway, err)
		return
	}
	picked, skipped := pickPRFeedback(fb.PRs, req.IDs)
	if len(picked) == 0 {
		httpErr(w, http.StatusBadRequest, nothingToSend(t.Key, fb.PRs, req.IDs))
		return
	}
	release, ok := rv.claimSend(w, o, ws, t, ticket, "PR feedback of "+t.Key+" is being sent")
	if !ok {
		return
	}
	defer release()
	round, code, err := rv.recordPRFeedback(ws, t.Key, picked)
	if err != nil {
		httpErr(w, code, err)
		return
	}
	rv.snapRound(context.WithoutCancel(r.Context()), ws, round.N)
	res := prFeedbackSent{Items: len(round.PRFeedback), Skipped: skipped}
	_, queued := rv.firstQueued(ws)
	if ahead := slices.DeleteFunc(queued, func(n int) bool { return n >= round.N }); len(ahead) > 0 {
		res.reviewSent = rv.queueBehind(o, ws, t, ticket, round, ahead)
		writeJSON(w, res)
		return
	}
	cols, rows := termSize(strconv.Itoa(req.Cols), strconv.Itoa(req.Rows))
	if res.reviewSent, err = rv.send(ctx, o, ws, t, ticket, round, true, true, cols, rows); err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, res)
}

// keepMarks adds marks to what the watch saw of ws's PRs.
func (rv *reviews) keepMarks(ws string, marks map[string]string) error {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	cur := rv.load(ws)
	if cur == nil {
		cur = rv.fresh(ws)
	}
	if cur.PRSeen != nil && !watchChanges(cur.PRSeen, marks) {
		return nil
	}
	next := cur.clone()
	next.PRSeen = maps.Clone(cur.PRSeen)
	if next.PRSeen == nil {
		next.PRSeen = map[string]string{}
	}
	maps.Copy(next.PRSeen, marks)
	return rv.put(next)
}

// recordPRFeedback records a round of PR feedback, asking for changes, and writes its feedback file,
// <KEY>-feedback-<N>.md where the review's other rounds go (newDocsDir: the ticket's space's docs
// folder, else docs_dir), numbered as they are (nextFeedbackRound): the items it sends
// (prFeedbackMarkdown), and the files the reviewer changed since the last round, which stay for a
// round of the reviewer's own. A round of PR feedback that has not reached the agent and holds every
// item of prs (unsentPRFeedback), one whose send failed, say, is the round instead: it goes again
// rather than a second round of the same comments. It answers the status code of its error.
func (rv *reviews) recordPRFeedback(ws, key string, prs []prFeedback) (reviewRound, int, error) {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	cur := rv.load(ws)
	if cur == nil {
		cur = rv.fresh(ws)
	}
	if round, ok := cur.unsentPRFeedback(prs); ok {
		return round, 0, nil
	}
	stem := rv.feedbackStem(ws)
	dir, err := newDocsDir(rv.s.cfg, stem)
	if err != nil {
		return reviewRound{}, http.StatusInternalServerError, err
	}
	n := nextFeedbackRound(rv.roundDirs(ws), stem, cur.Round)
	path := filepath.Join(dir, stem+feedbackInfix+strconv.Itoa(n)+".md")
	prompt, err := prFeedbackPrompt(rv.s.cfg, key, n, path, prs)
	if err != nil {
		return reviewRound{}, http.StatusInternalServerError, err
	}
	doc := prFeedbackDoc{Round: n, Key: key, Workspace: ws, PRs: prs, Edited: cur.Edited}
	if err := writeNewFile(path, []byte(prFeedbackMarkdown(doc))); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return reviewRound{}, http.StatusConflict, fmt.Errorf("%s exists already: send the feedback again", path)
		}
		return reviewRound{}, http.StatusInternalServerError, err
	}
	ids := []string{}
	for _, pr := range prs {
		for _, it := range pr.Items {
			ids = append(ids, it.ID)
		}
	}
	round := reviewRound{N: n, Verdict: verdictChanges, Submitted: rv.stamp(), Comments: []string{}, Feedback: path, PRFeedback: ids, Prompt: prompt}
	next := cur.clone()
	next.Rounds = append(next.Rounds, round)
	next.Round = n + 1
	if err := rv.put(next); err != nil {
		_ = os.Remove(path)
		return reviewRound{}, http.StatusInternalServerError, fmt.Errorf("cannot keep the review: %w", err)
	}
	return round, 0, nil
}

// watchPRFeedback runs the watch every interval until stop closes.
func (rv *reviews) watchPRFeedback(every time.Duration, stop <-chan struct{}) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-stop:
			return
		case <-tick.C:
			rv.watchPRFeedbackOnce(context.Background())
		}
	}
}

// watchPRFeedbackOnce reads the PRs of each ticket in review once, queuing what is new as a round.
func (rv *reviews) watchPRFeedbackOnce(ctx context.Context) {
	o := rv.ops()
	if o == nil || o.prs == nil || !rv.s.cfg.githubOn() {
		return
	}
	tickets := rv.watched.read(rv.s.cfg.ticketsDir())
	rv.watched.sweep()
	for _, t := range tickets {
		ws := filepath.Join(rv.s.cfg.spacesDir(), t.Key)
		if t.Status != statusPROpen && t.Status != statusInReview || !isDir(ws) {
			continue
		}
		fb, err := o.prs.workspaceFeedback(ctx, ws, nil, true)
		if err != nil {
			slog.Warn("the PR feedback watch cannot read a ticket's PRs", "ticket", t.Key, "error", err)
			continue
		}
		switch n, err := rv.watchTicket(ctx, ws, t.Key, fb.PRs); {
		case err != nil:
			slog.Warn("the PR feedback watch cannot queue a round", "ticket", t.Key, "error", err)
		case n > 0:
			slog.Info("the PR feedback watch queued a round", "ticket", t.Key, "round", n)
		}
	}
}

// watchTicket queues the items of prs new since the watch last read ws's PRs as a round of PR
// feedback, answering its number (0 for none), and keeps the marks of what it saw.
func (rv *reviews) watchTicket(ctx context.Context, ws, key string, prs []prFeedback) (int, error) {
	marks := watchMarks(prs)
	rv.mu.Lock()
	cur := rv.load(ws)
	var seen map[string]string
	var rounds []reviewRound
	if cur != nil {
		seen, rounds = cur.PRSeen, cur.Rounds
	}
	var fresh []string
	if seen != nil {
		for id, mark := range marks {
			if seen[id] != mark && !sentSince(rounds, id, mark) {
				fresh = append(fresh, id)
			}
		}
	}
	rv.mu.Unlock()
	n := 0
	if len(fresh) > 0 {
		slices.Sort(fresh)
		picked, _ := pickPRFeedback(prs, fresh[:min(len(fresh), maxFeedbackSend)])
		round, _, err := rv.recordPRFeedback(ws, key, picked)
		if err != nil {
			return 0, err
		}
		rv.snapRound(ctx, ws, round.N)
		rv.settle(ws, round.N, "", &submitConflict{Reason: "queued", Detail: watchQueued}, nil)
		n = round.N
	}
	return n, rv.keepMarks(ws, marks)
}

// mainChoice is a repo's row of the dialog as the user left it: a strategy offered it, and Push when
// done.
type mainChoice struct {
	Strategy string `json:"strategy"`
	Push     bool   `json:"push,omitempty"`
}

// reviewCount is what a workspace's review holds: its comments, the drafts never sent among them, its
// rounds and the queued among those.
type reviewCount struct {
	comments, drafts, rounds, queued int
}

// what words a review's count as a thing the workspace holds: "a review of 3 comments (1 draft) and 2
// rounds (1 queued)", or "a review of 2 rounds" for a review whose comments all went.
func (c reviewCount) what() string {
	var parts []string
	if c.comments > 0 {
		p := counted(c.comments, "comment")
		if c.drafts > 0 {
			p += " (" + counted(c.drafts, "draft") + ")"
		}
		parts = append(parts, p)
	}
	if c.rounds > 0 {
		r := counted(c.rounds, "round")
		if c.queued > 0 {
			r += " (" + strconv.Itoa(c.queued) + " queued)"
		}
		parts = append(parts, r)
	}
	return "a review of " + strings.Join(parts, " and ")
}

// reviewNotes is what the reviews of a server tell others and hear from them. reviewsOf finds a
// server's; there are none where terminals are off, or on systems without them.
type reviewNotes interface {
	summary(workspace string) *reviewSummary // nil without a review
	edited(root, path string)                // the reviewer saved path, a file of the project at root
}

// reviewSummary sums up a workspace's review (reviews.go) for its ticket's card: the round being
// drafted, its open comments (drafts and those sent, unresolved), drafts and outdated ones, the
// verdict of the last round sent and when, whether it approved part of the work, and the rounds
// queued to reach the agent.
type reviewSummary struct {
	Round      int    `json:"round"`
	Open       int    `json:"open"`
	Drafts     int    `json:"drafts"`
	Outdated   int    `json:"outdated"`
	Verdict    string `json:"verdict"`              // changes or approved; "" before a round was sent
	Submitted  string `json:"submitted"`            // when the last round was sent
	Partial    bool   `json:"partial,omitempty"`    // the last round approved part of the work, its scope
	Queued     []int  `json:"queued,omitempty"`     // the rounds queued, oldest first
	QueueError string `json:"queueError,omitempty"` // why the oldest of them failed to go out last
}

// submitConflict is why POST /api/tickets/submit cannot reach the ticket's Claude session now.
type submitConflict struct {
	Reason string `json:"error"` // busy, waiting, external, no-session, no-directory or submitting
	Detail string `json:"detail,omitempty"`
	Name   string `json:"name,omitempty"` // the tmux session
}

// conflictExternal is the conflict of a ticket whose claude runs outside Workbench's terminals,
// where the user pastes the prompt.
const conflictExternal = "external"

// errNotEntered is a prompt typed into a claude whose Enter failed: the text waits in its input, and
// typing it again would double it.
var errNotEntered = errors.New("the prompt was typed, but its Enter failed")

var reviewsOf = func(*server) reviewNotes { return nil }

const submitTyped = "typed" // typed into its idle claude

// ticketsBySrv holds each server's ticket routes, which its dashboard reports on.
var ticketsBySrv sync.Map // *server -> *ticketOps
