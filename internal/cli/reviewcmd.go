//go:build darwin || linux

package cli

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

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

const (
	reviewCmdUsage   = "usage: workbench review <KEY or workspace path> [--author <name>] [--comments <file or ->] [--submit] [--summary <text> | --summary-file <path>] [--open] [--resolve <id>[,<id>...] [--did <text> [--evidence <text>]... [--verified] [--declined]]] [--delete <id>[,<id>...] | --delete all] [--round <N> [--outcome <file or ->] [--results <file or ->]] [--checks <file or ->] [--verdicts <file or ->] [--rereview-note <file or ->] [--rounds] [--rereview]"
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
	agentrun.Subcommands[config.ReviewCmdName] = func(args []string) int {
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
	rereview                 bool     // print GET /api/reviews/rereview: each published comment's thread, replies and pushes since
	round                    int      // the round --outcome is of
	outcome                  string   // a file, or - for stdin
	results                  string   // a file, or - for stdin: a JSON array of {name, kind, state, summary, took, output}, the round's tests, QA and CI
	rereviewNote             string   // a file, or - for stdin: the reviewer's re-review note of the last review posted, Markdown
	checks                   string   // a file, or - for stdin: a JSON array of {id, verdict, note} on published drafts
	verdicts                 string   // a file, or - for stdin: a JSON array of {url, event, body}, a review space's suggested verdict per PR
	resolve, remove          []string // remove: --delete's ids, or all
	did                      string   // what the agent did with each --resolve comment, which may be the user's
	evidence                 []string
	verified, declined       bool
}

// reviewCmdOut is what the command prints: the workspace and its ticket's key, the comments it
// posted and resolved, the round it sent (its number, feedback file, how it reached the agent or why
// it waits, as POST /api/reviews/submit answers), the comments still open with --open, and why it
// stopped, with the index of the --comments element refused.
type reviewCmdOut struct {
	Workspace string                     `json:"workspace,omitempty"`
	Key       string                     `json:"key,omitempty"`
	Author    string                     `json:"author"`
	Created   []string                   `json:"created,omitempty"`
	Resolved  []string                   `json:"resolved,omitempty"`
	Deleted   []string                   `json:"deleted,omitempty"`
	Round     int                        `json:"round,omitempty"`
	Feedback  string                     `json:"feedback,omitempty"`
	Delivered string                     `json:"delivered,omitempty"` // typed, resumed, started or none
	Queued    bool                       `json:"queued,omitempty"`    // waits to go out once the agent can take it
	Ahead     []int                      `json:"ahead,omitempty"`
	Session   string                     `json:"session,omitempty"`
	Conflict  *tickettool.SubmitConflict `json:"conflict,omitempty"`
	Status    string                     `json:"status,omitempty"` // the ticket's, once the round went out
	Prompt    string                     `json:"prompt,omitempty"`
	Open      *[]reviewCmdComment        `json:"open,omitempty"`
	Outcome   int                        `json:"outcome,omitempty"`  // the round whose outcome it kept
	Checked   int                        `json:"checked,omitempty"`  // the published drafts --checks checked
	Verdicts  int                        `json:"verdicts,omitempty"` // the PRs --verdicts suggested a verdict for
	Results   int                        `json:"results,omitempty"`  // the results --results kept with the round
	Noted     bool                       `json:"noted,omitempty"`    // --rereview-note kept the note
	Rounds    *[]reviewCmdRound          `json:"rounds,omitempty"`
	Rereview  json.RawMessage            `json:"rereview,omitempty"` // GET /api/reviews/rereview's answer
	Error     string                     `json:"error,omitempty"`
	Index     *int                       `json:"index,omitempty"` // the --comments element refused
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
	N         int                  `json:"n"`
	Verdict   string               `json:"verdict"`
	Author    string               `json:"author"`
	Submitted time.Time            `json:"submitted"`
	Summary   string               `json:"summary,omitempty"`
	Feedback  string               `json:"feedback,omitempty"`
	Delivered string               `json:"delivered,omitempty"`
	Outcome   *review.RoundOutcome `json:"outcome,omitempty"`
	// Head is the outcome's head as one line, for a conversation that reads the rounds before its
	// own: the summary, each check with pass or fail, the QA verdict and the commits (roundHead).
	Head string `json:"head,omitempty"`
}

// parseReviewCmd reads the command's arguments, its options before or after the target, as `--name
// value` or `--name=value`, with one dash or two.
func parseReviewCmd(args []string) (reviewCmdArgs, error) {
	a := reviewCmdArgs{author: config.ReviewCmdAuthor}
	var targets []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		name, value, joined := strings.Cut(strings.TrimPrefix(strings.TrimPrefix(arg, "-"), "-"), "=")
		if arg == "-" || !strings.HasPrefix(arg, "-") {
			targets = append(targets, arg)
			continue
		}
		switch name {
		case "h", "help", "submit", "open", "rounds", "rereview", "verified", "declined":
			if joined {
				return a, fmt.Errorf("--%s takes no value", name)
			}
		case "author", "comments", "summary", "summary-file", "resolve", "delete", "round", "outcome", "results", "rereview-note", "did", "evidence", "checks", "verdicts":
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
		case "rereview":
			a.rereview = true
		case "verified":
			a.verified = true
		case "declined":
			a.declined = true
		case "did":
			a.did = value
		case "evidence":
			a.evidence = append(a.evidence, value)
		case "round":
			n, err := strconv.Atoi(value)
			if err != nil || n <= 0 {
				return a, fmt.Errorf("bad --round %q: a round's number", value)
			}
			a.round = n
		case "outcome":
			a.outcome = value
		case "results":
			a.results = value
		case "rereview-note":
			a.rereviewNote = value
		case "checks":
			a.checks = value
		case "verdicts":
			a.verdicts = value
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
	case a.author == "" || !review.ReviewAuthorRe.MatchString(a.author):
		return a, fmt.Errorf("bad --author %q: lower-case letters, digits and dashes, starting with a letter, at most 32", a.author)
	case a.hasSummary && a.summaryFile != "":
		return a, errors.New("--summary or --summary-file, not both")
	case (a.hasSummary || a.summaryFile != "") && !a.submit:
		return a, errors.New("a summary goes with --submit")
	case (a.round > 0) != (a.outcome != "" || a.results != ""):
		return a, errors.New("--round and --outcome go together (--results may stand in for --outcome)")
	case (a.did != "" || len(a.evidence) > 0 || a.verified || a.declined) && (a.did == "" || len(a.resolve) == 0):
		return a, errors.New("--did goes with --resolve, and --evidence, --verified and --declined with --did")
	case a.outcome == "-" && a.comments == "-":
		return a, errors.New("--comments and --outcome cannot both read stdin")
	case stdinReaders(a) > 1:
		return a, errors.New("one option at a time reads stdin")
	}
	a.target = targets[0]
	return a, nil
}

// stdinReaders counts the options reading stdin.
func stdinReaders(a reviewCmdArgs) int {
	n := 0
	for _, v := range []string{a.comments, a.outcome, a.results, a.rereviewNote, a.checks, a.verdicts} {
		if v == "-" {
			n++
		}
	}
	return n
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
	results, err := c.readArray(a.results, "--results")
	if err != nil {
		return c.stop(out, reviewExitRefused, err)
	}
	note := ""
	if a.rereviewNote != "" {
		if note, err = readCmdInput(a.rereviewNote, c.in); err != nil {
			return c.stop(out, reviewExitRefused, fmt.Errorf("--rereview-note: %w", err))
		}
	}
	checks, err := c.readArray(a.checks, "--checks")
	if err != nil {
		return c.stop(out, reviewExitRefused, err)
	}
	verdicts, err := c.readArray(a.verdicts, "--verdicts")
	if err != nil {
		return c.stop(out, reviewExitRefused, err)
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
	if a.did == "" {
		if err := resolvable(view, a.resolve, a.author, "--resolve"); err != nil {
			return c.stop(out, reviewExitRefused, err)
		}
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
		body := map[string]any{"workspace": ws, "id": id, "author": a.author, "status": review.ReviewResolved}
		if a.did != "" {
			delete(body, "author")
			body["resolution"] = review.DraftResolution{Did: a.did, Evidence: a.evidence, Verified: a.verified, Declined: a.declined}
		}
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
		if len(results) > 0 {
			body["results"] = results
			out.Results = len(results)
		}
		if code, data, err := wc.call(ctx, http.MethodPost, "/api/reviews/rounds/outcome", body); err != nil || code != http.StatusOK {
			return c.stop(out, reviewExitRefused, answerErr(fmt.Sprintf("the outcome of round %d", a.round), code, data, err))
		}
		out.Outcome = a.round
	}
	if len(checks) > 0 {
		body := map[string]any{"workspace": ws, "author": a.author, "checks": checks}
		if code, data, err := wc.call(ctx, http.MethodPost, "/api/reviews/checks", body); err != nil || code != http.StatusOK {
			return c.stop(out, reviewExitRefused, answerErr("the checks", code, data, err))
		}
		out.Checked = len(checks)
	}
	if note != "" {
		body := map[string]any{"workspace": ws, "author": a.author, "text": note}
		if code, data, err := wc.call(ctx, http.MethodPost, "/api/reviews/rereview/note", body); err != nil || code != http.StatusOK {
			return c.stop(out, reviewExitRefused, answerErr("the re-review note", code, data, err))
		}
		out.Noted = true
	}
	if len(verdicts) > 0 {
		body := map[string]any{"workspace": ws, "author": a.author, "verdicts": verdicts}
		if code, data, err := wc.call(ctx, http.MethodPost, "/api/reviews/verdicts", body); err != nil || code != http.StatusOK {
			return c.stop(out, reviewExitRefused, answerErr("the verdicts", code, data, err))
		}
		out.Verdicts = len(verdicts)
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
	if a.rereview {
		code, data, err := wc.call(ctx, http.MethodGet, "/api/reviews/rereview?"+url.Values{"workspace": {ws}}.Encode(), nil)
		if err != nil || code != http.StatusOK {
			return c.stop(out, reviewExitRefused, answerErr("the re-review", code, data, err))
		}
		out.Rereview = json.RawMessage(data)
	}
	c.print(out)
	return reviewExitOK
}

// readArray reads an option's JSON array from its file or stdin; none for an option not given.
func (c reviewCmd) readArray(path, flag string) ([]map[string]any, error) {
	if path == "" {
		return nil, nil
	}
	var v []map[string]any
	text, err := readCmdInput(path, c.in)
	if err == nil {
		err = json.Unmarshal([]byte(text), &v)
	}
	if err != nil {
		return nil, fmt.Errorf("%s: %w", flag, err)
	}
	return v, nil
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
		f, err := os.Open(fsx.ExpandHome(path))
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
	path := cmp.Or(c.getenv(config.AgentConfigEnv), config.DefaultConfigPath(c.getenv))
	cfg, err := config.ReadConfig(path)
	switch {
	case err != nil:
		return nil, "", fmt.Errorf("cannot read the config %s: %w", path, err)
	case cfg.Password == "":
		return nil, "", fmt.Errorf("%s has no password: Workbench writes one as it first starts", path)
	}
	_, space, spaceErr := walkCmdSpace(cfg, target)
	if spaceErr != nil && spaces.ArtifactKey(target) {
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
	abs, err := filepath.Abs(fsx.ExpandHome(target))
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
		return "", fmt.Errorf("Workbench at %s did not list its projects: %d %s", wc.addr, code, textx.HeadLine(string(data)))
	}
	best := ""
	for _, p := range projects {
		for _, at := range []string{abs, real} {
			if at != "" && fsx.PathInside(p.Path, at) && len(p.Path) > len(best) {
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
func reviewCmdView(ctx context.Context, wc *walkClient, ws string) (review.ReviewView, int, error) {
	var v review.ReviewView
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
func resolvable(v review.ReviewView, ids []string, author, flag string) error {
	for _, id := range ids {
		i := slices.IndexFunc(v.Comments, func(c review.ReviewComment) bool { return c.ID == id })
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
		var made review.ReviewComment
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
	if !slices.ContainsFunc(view.Comments, func(cm review.ReviewComment) bool {
		return cm.Author == a.author && (cm.Status == review.ReviewDraft || cm.Status == review.ReviewOutdated && cm.Round == 0)
	}) {
		return reviewExitRefused, fmt.Errorf("nothing to submit: %s has no draft comments", a.author)
	}
	body := map[string]any{"workspace": ws, "verdict": journal.VerdictChanges, "author": a.author, "summary": a.summary}
	code, data, err := wc.call(ctx, http.MethodPost, "/api/reviews/submit", body)
	if err != nil || code != http.StatusOK {
		return reviewExitRefused, answerErr("submit", code, data, err)
	}
	var sent github.ReviewSent
	if err := json.Unmarshal(data, &sent); err != nil {
		return reviewExitRefused, fmt.Errorf("submit: the answer does not parse: %w", err)
	}
	out.Round, out.Feedback, out.Delivered, out.Queued, out.Ahead = sent.Round, sent.Feedback, sent.Delivered, sent.Queued, sent.Ahead
	out.Session, out.Conflict, out.Status, out.Prompt = sent.Session, sent.Conflict, sent.Status, sent.Prompt
	return reviewExitOK, nil
}

func conflictWords(c *tickettool.SubmitConflict) string {
	if c == nil {
		return "no reason given"
	}
	return strings.TrimSuffix(c.Reason+": "+c.Detail, ": ")
}

// roundList lists a review's rounds, oldest first, as --rounds prints them.
func roundList(v review.ReviewView) []reviewCmdRound {
	rounds := make([]reviewCmdRound, len(v.Rounds))
	for i, r := range v.Rounds {
		rounds[i] = reviewCmdRound{N: r.N, Verdict: r.Verdict, Author: r.Author, Submitted: r.Submitted, Summary: r.Summary,
			Feedback: r.Feedback, Delivered: r.Delivered, Outcome: r.Outcome, Head: roundHead(r.Outcome)}
	}
	return rounds
}

// roundHead says a round's outcome head on one line: its summary, its checks each with its state
// and what it said (a failing one's names the test), the QA verdict, and the commits. "" for an
// outcome that recorded none of them, as every one written before the head existed.
func roundHead(o *review.RoundOutcome) string {
	if o == nil {
		return ""
	}
	var parts, checks []string
	if o.Summary != "" {
		parts = append(parts, o.Summary)
	}
	qa := ""
	for _, r := range o.Results {
		said := r.State
		if r.Summary != "" {
			said += " (" + r.Summary + ")"
		}
		if r.Kind == "qa" {
			qa = "QA: " + said
			continue
		}
		checks = append(checks, r.Name+" "+said)
	}
	if len(checks) > 0 {
		parts = append(parts, "checks: "+strings.Join(checks, ", "))
	}
	if qa != "" {
		parts = append(parts, qa)
	}
	if o.Commits != "" {
		parts = append(parts, "commits: "+o.Commits)
	}
	return strings.Join(parts, " · ")
}

// openComments lists a review's comments not resolved, every author's, in the review's order.
func openComments(v review.ReviewView) []reviewCmdComment {
	open := []reviewCmdComment{}
	for _, cm := range v.Comments {
		if cm.Status == review.ReviewResolved {
			continue
		}
		o := reviewCmdComment{ID: cm.ID, Author: cm.Author, Kind: cmp.Or(cm.Kind, "line"), File: cm.File, Side: cm.Side, Start: cm.Start, End: cm.End,
			Status: cm.Status, Round: cm.Round, Body: cm.Body}
		switch {
		case cm.IsMedia():
			o.Media = cm.Media.Name
		case cm.IsDoc():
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
	var conflict tickettool.SubmitConflict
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
