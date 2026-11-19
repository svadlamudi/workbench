//go:build darwin || linux

package main

// reviewcmd.go: `workbench review <KEY or workspace path> [--author <name>] [--comments <file or ->]
// [--submit] [--summary <text> | --summary-file <path>] [--open] [--resolve <id>[,<id>...]]
// [--delete <id>[,<id>...] | --delete all] [--round <N> --outcome <file or ->] [--rounds]`, through
// which an agent reviewing a workspace's changes, a reviewer running in a ticket's Claude session say,
// leaves its comments in the running Workbench's review of the workspace, as the user leaves theirs,
// and sends them to the agent at work as a round of its own (reviews.go): the same feedback files,
// queue and delivery as the user's rounds. It reads the config, finds Workbench and signs in as
// `workbench walkthrough` does (walkcmd.go), never printing the password; takes a ticket's key, a path
// in a ticket's workspace, or a path in another of Workbench's projects; then, in this order, checks
// the comments --resolve and --delete name are the author's, posts the comments of --comments as the author's
// drafts (POST /api/reviews/comments), deleting those it posted when one is refused, so a round never
// carries half a set; resolves the comments --resolve names; deletes those --delete names, or every one
// of the author's, open or resolved, with all, so a fresh review starts clean; sends the author's drafts as a round
// asking for changes (--submit, POST /api/reviews/submit with the author), refused while the author
// has none; keeps what came of round N, --outcome's Markdown, with the round (--round, POST
// /api/reviews/rounds/outcome); lists the workspace's comments not resolved, every author's (--open);
// and lists its rounds with what came of each (--rounds), which a conversation started for a later
// round reads to know where the ticket stands.
//
// It prints one JSON object (reviewCmdOut) and exits 0 once all it was asked went through, a round
// queued for an agent at work included; 1 when Workbench refused a request, or for bad input; 2 when
// it is refused before any (no workspace, no Workbench answering, a password Workbench refuses).

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	reviewCmdName    = "review"
	reviewCmdUsage   = "usage: workbench review <KEY or workspace path> [--author <name>] [--comments <file or ->] [--submit] [--summary <text> | --summary-file <path>] [--open] [--resolve <id>[,<id>...]] [--delete <id>[,<id>...] | --delete all] [--round <N> --outcome <file or ->] [--rounds]"
	reviewCmdAuthor  = "reviewer"      // --author's default
	reviewCmdTimeout = 5 * time.Minute // of a whole run: a submit waits for the workspace's first index
	reviewCmdInput   = 4 << 20         // of --comments and --summary-file
)

// The exit codes of `workbench review`.
const (
	reviewExitOK      = 0
	reviewExitRefused = 1 // a request refused, or bad input
	reviewExitSetup   = 2 // no workspace, no Workbench, a password refused
)

func init() {
	subcommands[reviewCmdName] = func(args []string) int {
		return reviewCmd{getenv: os.Getenv, in: os.Stdin, out: os.Stdout, errOut: os.Stderr}.run(args)
	}
}

// reviewCmd is a run of the command: where it reads its environment and --comments -, and writes.
type reviewCmd struct {
	getenv      func(string) string
	in          io.Reader
	out, errOut io.Writer
}

// reviewCmdArgs are the command's arguments.
type reviewCmdArgs struct {
	target, author           string
	comments                 string // a file, or - for stdin
	summary, summaryFile     string
	submit, open, hasSummary bool // hasSummary: --summary given, empty or not
	rounds                   bool
	round                    int      // the round --outcome is of
	outcome                  string   // a file, or - for stdin
	resolve, remove          []string // remove: --delete's ids, or all
}

// reviewCmdOut is what the command prints: the workspace and its ticket's key, the comments it
// posted and resolved, the round it sent (its number, feedback file, how it reached the agent or why
// it waits, as POST /api/reviews/submit answers), the comments still open with --open, and why it
// stopped, with the index of the --comments element refused.
type reviewCmdOut struct {
	Workspace string              `json:"workspace,omitempty"`
	Key       string              `json:"key,omitempty"`
	Author    string              `json:"author"`
	Created   []string            `json:"created,omitempty"`
	Resolved  []string            `json:"resolved,omitempty"`
	Deleted   []string            `json:"deleted,omitempty"`
	Round     int                 `json:"round,omitempty"`
	Feedback  string              `json:"feedback,omitempty"`
	Delivered string              `json:"delivered,omitempty"` // typed, resumed, started or none
	Queued    bool                `json:"queued,omitempty"`    // waits to go out once the agent can take it
	Ahead     []int               `json:"ahead,omitempty"`
	Session   string              `json:"session,omitempty"`
	Conflict  *submitConflict     `json:"conflict,omitempty"`
	Status    string              `json:"status,omitempty"` // the ticket's, once the round went out
	Prompt    string              `json:"prompt,omitempty"`
	Open      *[]reviewCmdComment `json:"open,omitempty"`
	Outcome   int                 `json:"outcome,omitempty"` // the round whose outcome it kept
	Rounds    *[]reviewCmdRound   `json:"rounds,omitempty"`
	Error     string              `json:"error,omitempty"`
	Index     *int                `json:"index,omitempty"` // the --comments element refused
}

// reviewCmdComment is a comment as --open lists it: kind line, media or doc, the media's and the
// doc's names, author "" for the user's.
type reviewCmdComment struct {
	ID     string `json:"id"`
	Author string `json:"author"`
	Kind   string `json:"kind"`
	File   string `json:"file,omitempty"`
	Side   string `json:"side,omitempty"`
	Start  int    `json:"start,omitempty"`
	End    int    `json:"end,omitempty"`
	Status string `json:"status"`
	Round  int    `json:"round"`
	Body   string `json:"body"`
	Media  string `json:"media,omitempty"`
	Doc    string `json:"doc,omitempty"`
}

// reviewCmdRound is a round as --rounds lists it: its number, verdict, author ("" for the user's),
// when it was sent, summary, feedback file, how it reached the agent, and what came of it.
type reviewCmdRound struct {
	N         int           `json:"n"`
	Verdict   string        `json:"verdict"`
	Author    string        `json:"author"`
	Submitted time.Time     `json:"submitted"`
	Summary   string        `json:"summary,omitempty"`
	Feedback  string        `json:"feedback,omitempty"`
	Delivered string        `json:"delivered,omitempty"`
	Outcome   *roundOutcome `json:"outcome,omitempty"`
}

// parseReviewCmd reads the command's arguments, its options before or after the target, as `--name
// value` or `--name=value`, with one dash or two.
func parseReviewCmd(args []string) (reviewCmdArgs, error) {
	a := reviewCmdArgs{author: reviewCmdAuthor}
	var targets []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		name, value, joined := strings.Cut(strings.TrimPrefix(strings.TrimPrefix(arg, "-"), "-"), "=")
		if arg == "-" || !strings.HasPrefix(arg, "-") {
			targets = append(targets, arg)
			continue
		}
		switch name {
		case "h", "help", "submit", "open", "rounds":
			if joined {
				return a, fmt.Errorf("--%s takes no value", name)
			}
		case "author", "comments", "summary", "summary-file", "resolve", "delete", "round", "outcome":
			if !joined {
				if i+1 == len(args) {
					return a, fmt.Errorf("--%s needs a value", name)
				}
				i++
				value = args[i]
			}
		default:
			return a, fmt.Errorf("unknown option %s", arg)
		}
		switch name {
		case "h", "help":
			return a, errWalkHelp
		case "submit":
			a.submit = true
		case "open":
			a.open = true
		case "rounds":
			a.rounds = true
		case "round":
			n, err := strconv.Atoi(value)
			if err != nil || n <= 0 {
				return a, fmt.Errorf("bad --round %q: a round's number", value)
			}
			a.round = n
		case "outcome":
			a.outcome = value
		case "author":
			a.author = value
		case "comments":
			a.comments = value
		case "summary":
			a.summary, a.hasSummary = value, true
		case "summary-file":
			a.summaryFile = value
		case "resolve":
			a.resolve = appendIDs(a.resolve, value)
		case "delete":
			a.remove = appendIDs(a.remove, value)
		}
	}
	switch {
	case len(targets) == 0:
		return a, errors.New("name the workspace, by its ticket's key or a path in it")
	case len(targets) > 1:
		return a, fmt.Errorf("one workspace at a time, not %s", strings.Join(targets, " and "))
	case a.author == "" || !reviewAuthorRe.MatchString(a.author):
		return a, fmt.Errorf("bad --author %q: lower-case letters, digits and dashes, starting with a letter, at most 32", a.author)
	case a.hasSummary && a.summaryFile != "":
		return a, errors.New("--summary or --summary-file, not both")
	case (a.hasSummary || a.summaryFile != "") && !a.submit:
		return a, errors.New("a summary goes with --submit")
	case (a.round > 0) != (a.outcome != ""):
		return a, errors.New("--round and --outcome go together")
	case a.outcome == "-" && a.comments == "-":
		return a, errors.New("--comments and --outcome cannot both read stdin")
	}
	a.target = targets[0]
	return a, nil
}

// appendIDs adds value's comma-separated ids to ids, each once.
func appendIDs(ids []string, value string) []string {
	for id := range strings.SplitSeq(value, ",") {
		if id = strings.TrimSpace(id); id != "" && !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	return ids
}

// run runs the command, returning its exit code.
func (c reviewCmd) run(args []string) int {
	a, err := parseReviewCmd(args)
	if errors.Is(err, errWalkHelp) {
		fmt.Fprintln(c.out, reviewCmdUsage)
		return reviewExitOK
	}
	out := &reviewCmdOut{Author: a.author}
	if err != nil {
		fmt.Fprintln(c.errOut, reviewCmdUsage)
		return c.stop(out, reviewExitRefused, err)
	}
	comments, err := c.readComments(a)
	if err != nil {
		return c.stop(out, reviewExitRefused, err)
	}
	if a.summaryFile != "" {
		if a.summary, err = readCmdInput(a.summaryFile, nil); err != nil {
			return c.stop(out, reviewExitRefused, fmt.Errorf("--summary-file: %w", err))
		}
	}
	outcome := ""
	if a.outcome != "" {
		if outcome, err = readCmdInput(a.outcome, c.in); err != nil {
			return c.stop(out, reviewExitRefused, fmt.Errorf("--outcome: %w", err))
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), reviewCmdTimeout)
	defer cancel()
	wc, ws, err := c.connect(ctx, a.target)
	if err != nil {
		return c.stop(out, reviewExitSetup, err)
	}
	out.Workspace = ws
	view, code, err := reviewCmdView(ctx, wc, ws)
	if err != nil {
		return c.stop(out, cmp.Or(code, reviewExitSetup), err)
	}
	out.Key = view.Key
	if slices.Contains(a.remove, "all") {
		a.remove = nil
		for _, cm := range view.Comments {
			if cm.Author == a.author {
				a.remove = append(a.remove, cm.ID)
			}
		}
	}
	if err := resolvable(view, a.resolve, a.author, "--resolve"); err != nil {
		return c.stop(out, reviewExitRefused, err)
	}
	if err := resolvable(view, a.remove, a.author, "--delete"); err != nil {
		return c.stop(out, reviewExitRefused, err)
	}
	if len(comments) > 0 {
		if i, err := c.post(ctx, wc, ws, a.author, comments, out); err != nil {
			out.Index = &i
			return c.stop(out, reviewExitRefused, err)
		}
	}
	for _, id := range a.resolve {
		body := map[string]any{"workspace": ws, "id": id, "author": a.author, "status": reviewResolved}
		if code, data, err := wc.call(ctx, http.MethodPost, "/api/reviews/comments/update", body); err != nil || code != http.StatusOK {
			return c.stop(out, reviewExitRefused, answerErr("resolve "+id, code, data, err))
		}
		out.Resolved = append(out.Resolved, id)
	}
	for _, id := range a.remove {
		body := map[string]any{"workspace": ws, "id": id, "author": a.author}
		if code, data, err := wc.call(ctx, http.MethodPost, "/api/reviews/comments/delete", body); err != nil || code != http.StatusOK {
			return c.stop(out, reviewExitRefused, answerErr("delete "+id, code, data, err))
		}
		out.Deleted = append(out.Deleted, id)
	}
	if a.round > 0 {
		body := map[string]any{"workspace": ws, "round": a.round, "outcome": outcome, "author": a.author}
		if code, data, err := wc.call(ctx, http.MethodPost, "/api/reviews/rounds/outcome", body); err != nil || code != http.StatusOK {
			return c.stop(out, reviewExitRefused, answerErr(fmt.Sprintf("the outcome of round %d", a.round), code, data, err))
		}
		out.Outcome = a.round
	}
	if a.submit {
		if exit, err := c.submit(ctx, wc, ws, a, out); err != nil {
			return c.stop(out, exit, err)
		}
	}
	if a.open || a.rounds {
		view, code, err := reviewCmdView(ctx, wc, ws)
		if err != nil {
			return c.stop(out, cmp.Or(code, reviewExitRefused), err)
		}
		if a.open {
			open := openComments(view)
			out.Open = &open
		}
		if a.rounds {
			rounds := roundList(view)
			out.Rounds = &rounds
		}
	}
	c.print(out)
	return reviewExitOK
}

// readComments reads --comments, a JSON array of what POST /api/reviews/comments takes but the
// workspace and the author, which the command sets: an element naming either otherwise is refused.
func (c reviewCmd) readComments(a reviewCmdArgs) ([]map[string]any, error) {
	if a.comments == "" {
		return nil, nil
	}
	text, err := readCmdInput(a.comments, c.in)
	if err != nil {
		return nil, fmt.Errorf("--comments: %w", err)
	}
	var raw []json.RawMessage
	if err := json.Unmarshal([]byte(text), &raw); err != nil {
		return nil, fmt.Errorf("--comments is no JSON array: %w", err)
	}
	comments := make([]map[string]any, len(raw))
	for i, r := range raw {
		if err := json.Unmarshal(r, &comments[i]); err != nil || comments[i] == nil {
			return nil, fmt.Errorf("--comments element %d is no JSON object", i)
		}
		if w, ok := comments[i]["author"]; ok && w != a.author {
			return nil, fmt.Errorf("--comments element %d names author %v: --author sets it", i, w)
		}
		if _, ok := comments[i]["workspace"]; ok {
			return nil, fmt.Errorf("--comments element %d names a workspace: the command's target sets it", i)
		}
	}
	return comments, nil
}

// readCmdInput reads a file the command is given, or stdin for -, of reviewCmdInput bytes at most.
func readCmdInput(path string, stdin io.Reader) (string, error) {
	var r io.Reader
	if path == "-" && stdin != nil {
		r = stdin
	} else {
		f, err := os.Open(expandHome(path))
		if err != nil {
			return "", err
		}
		defer f.Close()
		r = f
	}
	data, err := io.ReadAll(io.LimitReader(r, reviewCmdInput+1))
	switch {
	case err != nil:
		return "", err
	case len(data) > reviewCmdInput:
		return "", fmt.Errorf("over %d bytes", reviewCmdInput)
	}
	return string(data), nil
}

// connect reads the config, as `workbench walkthrough` does, signs in to Workbench and finds the
// workspace the target names: a ticket's key or a path in a ticket's workspace (walkCmdSpace), else a
// path in one of Workbench's projects, the deepest holding it.
func (c reviewCmd) connect(ctx context.Context, target string) (*walkClient, string, error) {
	path := cmp.Or(c.getenv(agentConfigEnv), defaultConfigPath(c.getenv))
	cfg, err := readConfig(path)
	switch {
	case err != nil:
		return nil, "", fmt.Errorf("cannot read the config %s: %w", path, err)
	case cfg.Password == "":
		return nil, "", fmt.Errorf("%s has no password: Workbench writes one as it first starts", path)
	}
	_, space, spaceErr := walkCmdSpace(cfg, target)
	if spaceErr != nil && artifactKey(target) {
		return nil, "", spaceErr
	}
	wc, err := walkSignIn(ctx, cfg, path)
	if err != nil {
		return nil, "", err
	}
	if spaceErr == nil {
		return wc, space, nil
	}
	ws, err := wc.projectHolding(ctx, target)
	if err != nil {
		return nil, "", fmt.Errorf("%v; nor is it in a workspace of Workbench's", spaceErr)
	}
	return wc, ws, nil
}

// projectHolding is the directory of Workbench's project that holds a path, the deepest one.
func (wc *walkClient) projectHolding(ctx context.Context, target string) (string, error) {
	abs, err := filepath.Abs(expandHome(target))
	if err != nil {
		return "", err
	}
	real, _ := filepath.EvalSymlinks(abs)
	code, data, err := wc.call(ctx, http.MethodGet, "/api/projects", nil)
	if err != nil {
		return "", err
	}
	var projects []struct {
		Path string `json:"path"`
	}
	if code != http.StatusOK || json.Unmarshal(data, &projects) != nil {
		return "", fmt.Errorf("Workbench at %s did not list its projects: %d %s", wc.addr, code, headLine(string(data)))
	}
	best := ""
	for _, p := range projects {
		for _, at := range []string{abs, real} {
			if at != "" && pathInside(p.Path, at) && len(p.Path) > len(best) {
				best = p.Path
			}
		}
	}
	if best == "" {
		return "", fmt.Errorf("no project of Workbench's holds %s", abs)
	}
	return best, nil
}

// reviewCmdView is the workspace's review, GET /api/reviews; code the exit code of an error.
func reviewCmdView(ctx context.Context, wc *walkClient, ws string) (reviewView, int, error) {
	var v reviewView
	code, data, err := wc.call(ctx, http.MethodGet, "/api/reviews?"+url.Values{"workspace": {ws}}.Encode(), nil)
	switch {
	case err != nil:
		return v, reviewExitSetup, err
	case code == http.StatusNotFound:
		return v, reviewExitSetup, fmt.Errorf("Workbench at %s keeps no reviews: it listens beyond this machine without allow_remote_terminals", wc.addr)
	case code != http.StatusOK:
		return v, reviewExitSetup, answerErr("the review of "+ws, code, data, nil)
	}
	if err := json.Unmarshal(data, &v); err != nil {
		return v, reviewExitSetup, fmt.Errorf("the review of %s does not parse: %w", ws, err)
	}
	return v, 0, nil
}

// resolvable refuses ids that are not the author's comments, naming flag: an agent resolves or deletes
// its own alone.
func resolvable(v reviewView, ids []string, author, flag string) error {
	for _, id := range ids {
		i := slices.IndexFunc(v.Comments, func(c reviewComment) bool { return c.ID == id })
		switch {
		case i < 0:
			return fmt.Errorf("%s %s: no such comment", flag, id)
		case v.Comments[i].Author == "":
			return fmt.Errorf("%s %s: the comment is the user's, not %s's", flag, id, author)
		case v.Comments[i].Author != author:
			return fmt.Errorf("%s %s: the comment is %s's, not %s's", flag, id, v.Comments[i].Author, author)
		}
	}
	return nil
}

// post posts the comments in order as the author's drafts, noting each in out.Created; once one is
// refused it deletes those it posted and returns the index of the one refused.
func (c reviewCmd) post(ctx context.Context, wc *walkClient, ws, author string, comments []map[string]any, out *reviewCmdOut) (int, error) {
	for i, body := range comments {
		body["workspace"], body["author"] = ws, author
		code, data, err := wc.call(ctx, http.MethodPost, "/api/reviews/comments", body)
		var made reviewComment
		if err == nil && code == http.StatusOK && json.Unmarshal(data, &made) == nil && made.ID != "" {
			out.Created = append(out.Created, made.ID)
			continue
		}
		refused := answerErr(fmt.Sprintf("--comments element %d", i), code, data, err)
		var left []string
		for _, id := range out.Created {
			del := map[string]any{"workspace": ws, "id": id, "author": author}
			if code, _, err := wc.call(context.WithoutCancel(ctx), http.MethodPost, "/api/reviews/comments/delete", del); err != nil || code != http.StatusOK {
				left = append(left, id)
			}
		}
		out.Created = left
		if len(left) > 0 {
			refused = fmt.Errorf("%w; comments %s could not be deleted again", refused, strings.Join(left, ", "))
		}
		return i, refused
	}
	return 0, nil
}

// submit sends the author's drafts as a round asking for changes, refused while the author has none:
// drafts, or comments never sent kept outdated.
func (c reviewCmd) submit(ctx context.Context, wc *walkClient, ws string, a reviewCmdArgs, out *reviewCmdOut) (int, error) {
	view, code, err := reviewCmdView(ctx, wc, ws)
	if err != nil {
		return cmp.Or(code, reviewExitRefused), err
	}
	if !slices.ContainsFunc(view.Comments, func(cm reviewComment) bool {
		return cm.Author == a.author && (cm.Status == reviewDraft || cm.Status == reviewOutdated && cm.Round == 0)
	}) {
		return reviewExitRefused, fmt.Errorf("nothing to submit: %s has no draft comments", a.author)
	}
	body := map[string]any{"workspace": ws, "verdict": verdictChanges, "author": a.author, "summary": a.summary}
	code, data, err := wc.call(ctx, http.MethodPost, "/api/reviews/submit", body)
	if err != nil || code != http.StatusOK {
		return reviewExitRefused, answerErr("submit", code, data, err)
	}
	var sent reviewSent
	if err := json.Unmarshal(data, &sent); err != nil {
		return reviewExitRefused, fmt.Errorf("submit: the answer does not parse: %w", err)
	}
	out.Round, out.Feedback, out.Delivered, out.Queued, out.Ahead = sent.Round, sent.Feedback, sent.Delivered, sent.Queued, sent.Ahead
	out.Session, out.Conflict, out.Status, out.Prompt = sent.Session, sent.Conflict, sent.Status, sent.Prompt
	return reviewExitOK, nil
}

func conflictWords(c *submitConflict) string {
	if c == nil {
		return "no reason given"
	}
	return strings.TrimSuffix(c.Reason+": "+c.Detail, ": ")
}

// roundList lists a review's rounds, oldest first, as --rounds prints them.
func roundList(v reviewView) []reviewCmdRound {
	rounds := make([]reviewCmdRound, len(v.Rounds))
	for i, r := range v.Rounds {
		rounds[i] = reviewCmdRound{N: r.N, Verdict: r.Verdict, Author: r.Author, Submitted: r.Submitted, Summary: r.Summary,
			Feedback: r.Feedback, Delivered: r.Delivered, Outcome: r.Outcome}
	}
	return rounds
}

// openComments lists a review's comments not resolved, every author's, in the review's order.
func openComments(v reviewView) []reviewCmdComment {
	open := []reviewCmdComment{}
	for _, cm := range v.Comments {
		if cm.Status == reviewResolved {
			continue
		}
		o := reviewCmdComment{ID: cm.ID, Author: cm.Author, Kind: cmp.Or(cm.Kind, "line"), File: cm.File, Side: cm.Side, Start: cm.Start, End: cm.End,
			Status: cm.Status, Round: cm.Round, Body: cm.Body}
		switch {
		case cm.isMedia():
			o.Media = cm.Media.Name
		case cm.isDoc():
			o.Doc = cm.Doc.Name
		}
		open = append(open, o)
	}
	return open
}

// answerErr words a request that failed: its error, else Workbench's answer, a JSON conflict's or
// the text of a refusal.
func answerErr(what string, code int, data []byte, err error) error {
	if err != nil {
		return fmt.Errorf("%s: %w", what, err)
	}
	var conflict submitConflict
	if json.Unmarshal(data, &conflict) == nil && conflict.Reason != "" {
		return fmt.Errorf("%s: refused (%d): %s", what, code, conflictWords(&conflict))
	}
	return fmt.Errorf("%s: refused (%d): %s", what, code, cmp.Or(strings.TrimSpace(string(data)), http.StatusText(code)))
}

// stop prints how far the command got and why it stopped, and returns its exit code.
func (c reviewCmd) stop(out *reviewCmdOut, exit int, err error) int {
	out.Error = err.Error()
	fmt.Fprintln(c.errOut, "review: "+out.Error)
	c.print(out)
	return exit
}

func (c reviewCmd) print(out *reviewCmdOut) {
	data, _ := json.MarshalIndent(out, "", "  ")
	fmt.Fprintln(c.out, string(data))
}
