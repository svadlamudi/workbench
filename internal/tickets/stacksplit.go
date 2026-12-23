//go:build darwin || linux

package tickets

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/askspace"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/review"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/walkthrough"
	"github.com/svadlamudi/workbench/internal/writes"
)

// POST /api/stacks/split {ws, group, key, title?, force?, create?} splits a group of a ticket's stack
// (<spaces_dir>/<KEY>-stack/<group>, stacks.go) off into a workspace and a ticket of its own,
// <spaces_dir>/<key>, ws being the ticket's space or a path in the stack. key is a Jira key or an
// nt- key; with create, JiraCreateRequest's fields, key stays empty and the split makes a Jira issue
// for it (JiraOps.CreateIssue) once everything else checks out, 503 while Jira is off.
//
// It is refused before anything changes: 400 for a bad request, 404 for a group the stack lacks, 409
// while a split of the group or into the key runs, for a repo of the group that is no linked worktree,
// for a repo name the target folder holds already or the key's ledger entry records for another
// worktree and branch (collisions), and while a Workbench terminal's cwd or space, an agent's answer
// or a walkthrough run is inside the group (busy, with terminals and runs) unless force, which ends
// those terminals and leaves the runs. Then:
//  1. each repo's worktree moves to <spaces_dir>/<key>/<repo> (git worktree move in its clone, through
//     the login shell with hooks off, as the ask spaces run git), stopping at the first that fails;
//  2. the group's go.work goes along, the use paths of the repos moved pointing at their new place,
//     merged into a go.work the target has; go.work.sum likewise;
//  3. the ledger, through the ticket tool: a new ticket started (with its Jira page when known; a new
//     nt- item with its brief, written as POST /api/sessions/local writes one, and brief_ref), each
//     repo moved recorded with its branch, worktree, PR (gh pr list of its branch, else the parent's
//     ledger) and commit, a new ticket's notes saying where it came from and its status pr-open when
//     a PR is open; the parent's repos whose worktree moved repointed at the parent's own worktree of
//     the repo, <spaces_dir>/<KEY>/<repo>, else left as they are with a note. Without a ticket tool the
//     ledger stays as it is, which a note says;
//  4. the group's folder goes once only its go.work and go.work.sum are left, and the stack's once
//     empty; discovery makes the target a workspace.
//
// Every refusal above is answered at once, in the form; then the route answers 202 {job}, and steps 1
// to 4 run as a job (stacksplitjob.go). The job's result is {key, path, project, moved, ledger, notes,
// created?}; a move that failed ends it failed with the same and error. A refusal after create made
// the issue names its key, created true.

var (
	// stackSplitNtKeyRe is a no-ticket item's key a split takes.
	stackSplitNtKeyRe = regexp.MustCompile(`^nt-[a-z0-9]+(?:-[a-z0-9]+)*$`)
	// stackGroupNameRe is a group's folder name: one path element.
	stackGroupNameRe = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$`)
)

// stackSplitLeftOver are the files a group's folder may keep once its worktrees moved, which go with it.
var stackSplitLeftOver = []string{"go.work", "go.work.sum"}

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerStackSplit) }

// registerStackSplit adds the split route where terminals are allowed: it runs git and the ticket tool
// through the login shell, as the ticket routes do.
func registerStackSplit(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	sp := &stackSplits{s: s, spaces: askspace.NewAskspaces(s), jobs: activity.JobsOf(s)}
	sp.jobs.Kind(splitJobName, activity.JobKind{Again: sp.again})
	mux.HandleFunc("POST /api/stacks/split", sp.spaces.Handle(sp.handleSplit))
}

// stackSplits splits a server's stack groups off; spaces runs their git and claims a group, and the
// key it goes to, for one split at a time.
type stackSplits struct {
	s      *serverpkg.Server
	spaces *askspace.Askspaces
	jobs   *activity.Jobs
}

type stackSplitRequest struct {
	WS     string                  `json:"ws"`
	Group  string                  `json:"group"`
	Key    string                  `json:"key"`
	Title  string                  `json:"title"`
	Force  bool                    `json:"force"`
	Create *jira.JiraCreateRequest `json:"create"`
}

type stackSplitAnswer struct {
	Key     string   `json:"key"`
	Path    string   `json:"path"`
	Project string   `json:"project"`
	Moved   []string `json:"moved"`
	Ledger  bool     `json:"ledger"`
	Notes   []string `json:"notes"`
	Created bool     `json:"created,omitempty"`
	Error   string   `json:"error,omitempty"`
}

// stackSplitRefused is a refusal (409) that says what stands in the way.
type stackSplitRefused struct {
	Key        string   `json:"key,omitempty"`
	Created    bool     `json:"created,omitempty"` // the split made the key's issue before it was refused
	Error      string   `json:"error"`
	Collisions []string `json:"collisions,omitempty"`
	Busy       bool     `json:"busy,omitempty"`
	Terminals  []string `json:"terminals,omitempty"`
	Runs       []string `json:"runs,omitempty"`
}

// stackSplitRepo is a repo of the group: its worktree, clone, branch ("" when detached), commit and
// PR, and where it goes.
type stackSplitRepo struct {
	name, worktree, clone, branch, commit, target, pr, state string
}

// stackSplit is a split checked: the group, the ticket it goes to and the ledger entries of both.
type stackSplit struct {
	spaces, parentKey, group, groupPath, key, title, target, jiraURL string
	repos                                                            []stackSplitRepo
	existing, parent                                                 *ledger.LedgerTicket // nil when the ledger has none
	created                                                          bool                 // the split made the key's Jira issue
}

func (sp *stackSplits) handleSplit(w http.ResponseWriter, r *http.Request) {
	o := TicketOpsOf(sp.s)
	if o == nil {
		writes.WriteFailure(w, http.StatusServiceUnavailable, "", errors.New("splitting a stack runs git with the ticket routes, which this server lacks"))
		return
	}
	var in stackSplitRequest
	if err := httpx.AskspaceDecode(r, &in); err != nil {
		writes.WriteFailure(w, http.StatusBadRequest, "", err)
		return
	}
	rec, no := sp.start(context.WithoutCancel(r.Context()), o, in)
	if no != nil {
		no.write(w)
		return
	}
	httpx.WriteJSONCode(w, http.StatusAccepted, map[string]any{"job": rec})
}

// splitRefusal is a split refused before anything moved, as the dialog shows it: its status and
// either a refusal naming what stands in the way (body) or a failure's words (err).
type splitRefusal struct {
	code int
	err  error
	body *stackSplitRefused
}

func (no *splitRefusal) Error() string {
	if no.body != nil {
		return no.body.Error
	}
	return no.err.Error()
}

func (no *splitRefusal) write(w http.ResponseWriter) {
	if no.body != nil {
		httpx.WriteJSONCode(w, no.code, *no.body)
		return
	}
	writes.WriteFailure(w, no.code, "", no.err)
}

// start checks a split and starts it as a job (stack.split): everything that refuses it is checked
// first, holding the group and the key for the job's while, and the Jira issue a create asks for is
// made here, so that a refusal after it can name the key in the form; then the job ends the terminals
// inside the group, finds the PRs and moves the worktrees (split). Its request is kept resolved (the
// key, never create), so that Retry does not make a second issue.
func (sp *stackSplits) start(ctx context.Context, o *TicketOps, in stackSplitRequest) (activity.Record, *splitRefusal) {
	p, terminals, runs, release, no := sp.prepare(ctx, o, in)
	if no != nil {
		return activity.Record{}, no
	}
	rec, _, err := sp.jobs.Start(activity.Spec{
		Name: splitJobName, Key: p.key, Place: &activity.Place{View: "stack", Ref: p.groupPath}, Text: splitWhat(p), Usually: splitUsually,
		Go:      &activity.Go{Label: "Open workspace", View: "workspace", Args: splitArgs(p.target)},
		Request: &activity.Request{Method: http.MethodPost, URL: "/api/stacks/split", Body: splitKept(in, p)},
	}, sp.runFor(o, p, terminals, runs, release))
	if err != nil {
		release()
		return activity.Record{}, &splitRefusal{code: http.StatusConflict, err: err}
	}
	return rec, nil
}

// prepare is a split's checks, in the order they refuse it, and the claims on its group and key that
// release lets go of.
func (sp *stackSplits) prepare(ctx context.Context, o *TicketOps, in stackSplitRequest) (p *stackSplit, terminals, runs []string, release func(), no *splitRefusal) {
	p, code, err := sp.check(in)
	if err != nil {
		return nil, nil, nil, nil, &splitRefusal{code: code, err: err}
	}
	group := "stack-split\x00" + p.groupPath
	if !sp.spaces.Claim(group) {
		return nil, nil, nil, nil, &splitRefusal{code: http.StatusConflict, err: fmt.Errorf("%s's stack group %s is being split already", p.parentKey, p.group)}
	}
	held := []string{group}
	release = func() {
		for _, c := range held {
			sp.spaces.Release(c)
		}
	}
	fail := func(no *splitRefusal) (*stackSplit, []string, []string, func(), *splitRefusal) {
		release()
		return nil, nil, nil, nil, no
	}
	refused := func(code int, refusal stackSplitRefused) *splitRefusal {
		refusal.Key, refusal.Created = p.key, p.created
		return &splitRefusal{code: code, body: &refusal}
	}
	if code, err := sp.inspect(ctx, p); err != nil {
		return fail(&splitRefusal{code: code, err: err})
	}
	if p.parent, err = sp.entry(o, p.parentKey); err != nil {
		return fail(&splitRefusal{code: http.StatusConflict, err: err})
	}
	if terminals, runs, err = sp.busy(o, p.groupPath); err != nil {
		return fail(&splitRefusal{code: http.StatusBadGateway, err: fmt.Errorf("cannot list the terminals: %w", err)})
	}
	if (len(terminals) > 0 || len(runs) > 0) && !in.Force {
		return fail(&splitRefusal{code: http.StatusConflict, body: &stackSplitRefused{Busy: true, Terminals: terminals, Runs: runs,
			Error: fmt.Sprintf("%s is in use: %s", p.group, strings.Join(append(slices.Clone(terminals), runs...), ", "))}})
	}
	if in.Create != nil {
		c, code, err := o.Jira.CreateIssue(ctx, *in.Create)
		if err != nil {
			return fail(&splitRefusal{code: code, err: err})
		}
		p.key, p.title, p.jiraURL, p.created = c.Key, cmp.Or(p.title, c.Summary), c.URL, true
	} else if keys.JiraKeyRe.MatchString(p.key) {
		p.jiraURL = sp.jiraURL(o, p.key)
	}
	key := "stack-split-key\x00" + p.key
	if !sp.spaces.Claim(key) {
		return fail(refused(http.StatusConflict, stackSplitRefused{Error: fmt.Sprintf("a stack group is being split into %s already", p.key)}))
	}
	held = append(held, key)
	if code, refusal := sp.target(o, p); code != 0 {
		return fail(refused(code, refusal))
	}
	return p, terminals, runs, release, nil
}

// runFor is a checked split's job: the terminals inside the group ended (force), the PRs found and
// the worktrees moved; its answer, as the route answered it before it was a job, is the record's
// result. A move that failed fails the job with what moved already. The group and key are let go of
// at its end.
func (sp *stackSplits) runFor(o *TicketOps, p *stackSplit, terminals, runs []string, release func()) activity.RunFunc {
	return func(ctx context.Context, j *activity.Run) (activity.Result, error) {
		defer release()
		ctx = context.WithoutCancel(ctx) // a split is not stopped halfway: a worktree half moved is worse than one moved
		ans := stackSplitAnswer{Key: p.key, Path: p.target, Moved: []string{}, Notes: []string{}, Created: p.created}
		if len(terminals) > 0 {
			j.Step("ending the terminals inside it")
			var res tickettool.CleanResult
			if !o.KillNamed(terminals, &res) {
				ans.Error = fmt.Sprintf("cannot end the terminals in %s: %s", p.group, res.Steps[len(res.Steps)-1].Output)
				return splitResult(p, ans), errors.New(ans.Error)
			}
			ans.Notes = append(ans.Notes, "ended the terminals "+strings.Join(terminals, ", "))
		}
		if len(runs) > 0 {
			ans.Notes = append(ans.Notes, "left running: "+strings.Join(runs, ", "))
		}
		j.Step("looking up the PRs")
		ans.Notes = append(ans.Notes, sp.findPRs(ctx, o, p)...)
		j.Step("moving the worktrees")
		sp.split(ctx, o, p, &ans)
		if ans.Error != "" {
			return splitResult(p, ans), errors.New(ans.Error)
		}
		return splitResult(p, ans), nil
	}
}

// check reads a request: the key or the issue to create, the title, and the group of the stack ws
// names, with its repos.
func (sp *stackSplits) check(in stackSplitRequest) (*stackSplit, int, error) {
	p := &stackSplit{key: strings.TrimSpace(in.Key)}
	switch {
	case in.Create != nil && p.key != "":
		return nil, http.StatusBadRequest, errors.New("send a key or an issue to create, not both")
	case in.Create != nil:
		if _, err := in.Create.Check(sp.s.Cfg); err != nil {
			return nil, http.StatusBadRequest, err
		}
		if !sp.s.Cfg.JiraOn() {
			return nil, http.StatusServiceUnavailable, jira.ErrJiraOff
		}
	case !stackSplitKey(p.key):
		return nil, http.StatusBadRequest, fmt.Errorf("bad key %q: a Jira key such as %s, or nt-<words>", p.key, sp.s.Cfg.EffectiveExamples().IssueKey)
	}
	if in.Title != "" {
		title, err := writes.WriteLine("title", in.Title, jira.MaxJiraSummary)
		if err != nil {
			return nil, http.StatusBadRequest, err
		}
		p.title = title
	}
	if !stackGroupNameRe.MatchString(in.Group) {
		return nil, http.StatusBadRequest, fmt.Errorf("bad group %q", in.Group)
	}
	spaces := filepath.Clean(sp.s.Cfg.EffectiveSpacesDir())
	if !filepath.IsAbs(spaces) || !fsx.IsDir(spaces) {
		return nil, http.StatusBadGateway, fmt.Errorf("spaces_dir %s is not a directory", spaces)
	}
	ws := filepath.Clean(in.WS)
	if !filepath.IsAbs(ws) {
		return nil, http.StatusBadRequest, fmt.Errorf("%q is not a ticket's space in %s", in.WS, spaces)
	}
	parent, ok := stackParentKey(spaces, ws)
	if !ok {
		return nil, http.StatusBadRequest, fmt.Errorf("%q is not a ticket's space in %s", in.WS, spaces)
	}
	groups := ledger.StackGroups(spaces, parent)
	if len(groups) == 0 {
		return nil, http.StatusNotFound, fmt.Errorf("%s has no stack", parent)
	}
	i := slices.IndexFunc(groups, func(g ledger.StackGroupDir) bool { return g.Group == in.Group })
	if i < 0 {
		return nil, http.StatusNotFound, fmt.Errorf("%s's stack has no group %s", parent, in.Group)
	}
	g := groups[i]
	p.spaces, p.parentKey, p.group, p.groupPath = spaces, parent, g.Group, g.Path
	for _, name := range slices.Sorted(slices.Values(g.Repos)) {
		p.repos = append(p.repos, stackSplitRepo{name: name, worktree: filepath.Join(g.Path, name)})
	}
	return p, 0, nil
}

// stackSplitKey reports whether a split takes key: a Jira key, or an nt- key the ledger can name.
func stackSplitKey(key string) bool {
	return keys.TicketKeyRe.MatchString(key) && (keys.JiraKeyRe.MatchString(key) || stackSplitNtKeyRe.MatchString(key))
}

// stackParentKey is the key of the ticket whose space or stack path is in: <spaces>/<KEY>[/…] or
// <spaces>/<KEY>-stack[/…].
func stackParentKey(spaces, path string) (string, bool) {
	if st, ok := ledger.StackOf(spaces, path); ok {
		return st.Key, true
	}
	rel, err := filepath.Rel(spaces, path)
	if err != nil || rel == "." || !terminal.Within(spaces, path) {
		return "", false
	}
	first, _, _ := strings.Cut(rel, string(filepath.Separator))
	if key, ok := strings.CutSuffix(first, "-stack"); ok && key != "" {
		return key, true
	}
	return first, true
}

// inspect reads each repo of the group: its clone, which must be another folder than its worktree
// (a linked worktree, which git can move), its branch and its commit.
func (sp *stackSplits) inspect(ctx context.Context, p *stackSplit) (int, error) {
	for i := range p.repos {
		r := &p.repos[i]
		common := askspace.AskspaceCommonDir(ctx, r.worktree)
		if common == "" {
			return http.StatusConflict, fmt.Errorf("%s in %s is no git worktree", r.name, p.group)
		}
		if r.clone = filepath.Dir(common); r.clone == askspace.AskspaceReal(r.worktree) {
			return http.StatusConflict, fmt.Errorf("%s in %s is a clone, not a worktree of one: git cannot move it", r.name, p.group)
		}
		r.branch, _ = tickettool.GitRead(ctx, r.worktree, "symbolic-ref", "-q", "--short", "HEAD")
		r.commit, _ = tickettool.GitRead(ctx, r.worktree, "rev-parse", "HEAD")
	}
	return 0, nil
}

// target checks the key's folder and ledger entry against the group's repos, reading the key's ledger
// entry; a refusal comes with its HTTP status, 0 for none.
func (sp *stackSplits) target(o *TicketOps, p *stackSplit) (int, stackSplitRefused) {
	p.target = filepath.Join(p.spaces, p.key)
	if fi, err := os.Stat(p.target); err == nil && !fi.IsDir() {
		return http.StatusConflict, stackSplitRefused{Error: p.target + " is no folder"}
	}
	var err error
	if p.existing, err = sp.entry(o, p.key); err != nil {
		return http.StatusConflict, stackSplitRefused{Error: err.Error()}
	}
	var collisions []string
	for _, r := range p.repos {
		_, err := os.Lstat(filepath.Join(p.target, r.name))
		recorded, ok := ledger.LedgerRepo{}, false
		if p.existing != nil {
			recorded, ok = p.existing.Repos[r.name]
		}
		other := ok && recorded.Branch != r.branch && !sp.inside(p.groupPath, fsx.ExpandHome(recorded.Worktree))
		if err == nil || other {
			collisions = append(collisions, r.name)
		}
	}
	if len(collisions) > 0 {
		return http.StatusConflict, stackSplitRefused{Collisions: collisions, Error: fmt.Sprintf("%s has %s already", p.key, strings.Join(collisions, ", "))}
	}
	return 0, stackSplitRefused{}
}

// entry is a ticket's ledger entry, nil when the ledger has none.
func (sp *stackSplits) entry(o *TicketOps, key string) (*ledger.LedgerTicket, error) {
	t, code, err := o.LedgerEntry(key)
	switch {
	case code == http.StatusNotFound:
		return nil, nil
	case err != nil:
		return nil, err
	}
	return &t, nil
}

// inside reports whether path is dir or in it, either as given or with symlinks resolved, as tmux
// reports a pane's directory.
func (sp *stackSplits) inside(dir, path string) bool {
	if path == "" {
		return false
	}
	return terminal.Within(dir, path) || terminal.Within(askspace.AskspaceReal(dir), askspace.AskspaceReal(path))
}

// busy lists what works in dir: the terminals whose cwd or space is in it, and the agent's answers
// and the walkthrough runs of a workspace in it.
func (sp *stackSplits) busy(o *TicketOps, dir string) (terminals, runs []string, err error) {
	if o.Term.Tmux.Bin != "" {
		list, err := o.Term.Sessions()
		if err != nil {
			return nil, nil, err
		}
		for _, s := range list {
			if sp.inside(dir, s.Cwd) || sp.inside(dir, s.Workspace) {
				terminals = append(terminals, s.Name)
			}
		}
	}
	if v, ok := walkthrough.WalksBySrv.Load(sp.s); ok {
		wt := v.(*walkthrough.Walkthroughs)
		for _, pid := range sp.projectsIn(dir) {
			for _, j := range wt.JobsOf(pid) {
				runs = append(runs, "a walkthrough's "+j.Kind+" in "+pid)
			}
		}
	}
	if a := agentrun.AgentHostOf(sp.s); a != nil {
		for _, title := range a.RunningIn(func(root string) bool { return sp.inside(dir, root) }) {
			runs = append(runs, fmt.Sprintf("the agent's answer in %q", title))
		}
	}
	slices.Sort(terminals)
	slices.Sort(runs)
	return terminals, runs, nil
}

// projectsIn are the ids of the projects at dir or in it.
func (sp *stackSplits) projectsIn(dir string) []string {
	sp.s.Mu.Lock()
	defer sp.s.Mu.Unlock()
	var ids []string
	for id, p := range sp.s.Projects {
		if sp.inside(dir, p.Cfg.Path) {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids
}

// jiraURL is a Jira issue's page as Workbench knows it, read or on jira_rest's site; "" when it does
// not, which asks Jira nothing.
func (sp *stackSplits) jiraURL(o *TicketOps, key string) string {
	if u := o.Jira.KnownURL(key); u != "" {
		return u
	}
	if rc := sp.s.Cfg.EffectiveJiraREST(); rc != nil {
		return "https://" + rc.Site + "/browse/" + key
	}
	return ""
}

// findPRs looks up the PR of each repo's branch on GitHub, a few at a time, else takes the one the
// parent's ledger records for that branch; a lookup that failed is a note.
func (sp *stackSplits) findPRs(ctx context.Context, o *TicketOps, p *stackSplit) []string {
	errs := make([]error, len(p.repos))
	if sp.s.Cfg.GithubOn() {
		ctx, cancel := context.WithTimeout(ctx, tickettool.TicketCLITimeout)
		defer cancel()
		slots := make(chan struct{}, lookupWorkers)
		var wg sync.WaitGroup
		for i := range p.repos {
			r := &p.repos[i]
			if r.branch == "" {
				continue
			}
			wg.Go(func() {
				slots <- struct{}{}
				defer func() { <-slots }()
				pr, err := o.lookupPR(ctx, prCandidate{key: p.key, repo: r.name, branch: r.branch, worktree: r.worktree})
				if errs[i] = err; pr != nil {
					r.pr, r.state = pr.URL, pr.State
				}
			})
		}
		wg.Wait()
	}
	var notes []string
	for i := range p.repos {
		r := &p.repos[i]
		if errs[i] != nil {
			notes = append(notes, fmt.Sprintf("%s: its PR was not looked up: %v", r.name, errs[i]))
		}
		if r.pr != "" || p.parent == nil {
			continue
		}
		if rec, ok := p.parent.Repos[r.name]; ok && rec.PR != "" && r.branch != "" && rec.Branch == r.branch {
			r.pr, r.state = rec.PR, rec.State
		}
	}
	return notes
}

// split moves the worktrees, their go.work, records the split in the ledger and tidies the stack up,
// filling ans in.
func (sp *stackSplits) split(ctx context.Context, o *TicketOps, p *stackSplit, ans *stackSplitAnswer) {
	made := !fsx.IsDir(p.target)
	if err := os.MkdirAll(p.target, 0o755); err != nil {
		ans.Error = fmt.Sprintf("cannot make %s: %v", p.target, err)
		return
	}
	var moved []stackSplitRepo
	for _, r := range p.repos {
		r.target = filepath.Join(p.target, r.name)
		if err := sp.spaces.Git(ctx, r.clone, "worktree", "move", r.worktree, r.target); err != nil {
			ans.Error = fmt.Sprintf("%s did not move: %v", r.name, err)
			if len(moved) > 0 {
				ans.Error += "; " + strings.Join(ans.Moved, ", ") + " did"
			}
			break
		}
		moved = append(moved, r)
		ans.Moved = append(ans.Moved, r.name)
	}
	if len(moved) == 0 {
		if made {
			_ = os.Remove(p.target)
		}
		ans.Notes = append(ans.Notes, "nothing moved, so the ledger was left as it is")
		return
	}
	names := map[string]bool{}
	for _, r := range moved {
		names[r.name] = true
	}
	if err := stackSplitGoWork(p.groupPath, p.target, names); err != nil {
		ans.Notes = append(ans.Notes, "go.work: "+err.Error())
	}
	var notes []string
	ans.Ledger, notes = sp.record(ctx, o, p, moved, names)
	ans.Notes = append(ans.Notes, notes...)
	ans.Notes = append(ans.Notes, stackSplitTidy(p.groupPath)...)
	sp.s.Discover()
	ans.Project = sp.spaces.ProjectOf(p.target)
}

// record writes the split to the ledger through the ticket tool, under its lock: the key's ticket
// started when the ledger lacks it, each repo moved, a new ticket's notes and status, and the parent's
// repos whose worktree moved repointed at the parent's own (stackParentWorktree). ok when every
// command went through.
func (sp *stackSplits) record(ctx context.Context, o *TicketOps, p *stackSplit, moved []stackSplitRepo, names map[string]bool) (ok bool, notes []string) {
	if sp.s.Cfg.EffectiveTicketCLI() == "" {
		return false, []string{"no ticket tool (ticket_cli) is set, so the ledger was left as it is"}
	}
	if err := o.LockCLI(ctx); err != nil {
		return false, []string{"the ledger was left as it is: " + err.Error()}
	}
	defer o.UnlockCLI()
	run := func(args ...string) bool {
		st := o.RunCLI(ctx, args...)
		if !st.OK() {
			notes = append(notes, review.CLIFailure(st))
		}
		return st.OK()
	}
	fresh := p.existing == nil
	ok = true
	if fresh {
		start := []string{"start", p.key}
		if p.title != "" {
			start = append(start, "--title", p.title)
		}
		brief, wrote := "", false
		if stackSplitNtKeyRe.MatchString(p.key) {
			var err error
			if brief, wrote, err = sp.writeBrief(p, moved); err != nil {
				return false, append(notes, "the ledger was left as it is: "+err.Error())
			}
			p.jiraURL = sp.s.Cfg.EffectiveBriefRef(p.key)
		}
		if p.jiraURL != "" {
			start = append(start, "--jira", p.jiraURL)
		}
		if ok = run(start...); ok {
			if _, _, err := o.LedgerEntry(p.key); err != nil {
				ok, notes = false, append(notes, fmt.Sprintf("ticket start ran, but the ledger has no entry for %s: %v", p.key, err))
			}
		} else if wrote {
			_ = os.Remove(brief)
		}
	}
	open := false
	for _, r := range moved {
		open = open || r.state == ledgerPROpen
		if !ok {
			continue
		}
		args := []string{"repo", p.key, r.name}
		if r.branch != "" {
			args = append(args, "--branch", r.branch)
		}
		args = append(args, "--worktree", r.target)
		if r.pr != "" {
			args = append(args, "--pr", r.pr)
		}
		if r.commit != "" {
			args = append(args, "--commit", r.commit)
		}
		ok = run(args...)
	}
	if ok && fresh {
		ok = run("set", p.key, "notes", "Split off from "+p.parentKey+"'s stack "+p.group)
	}
	if ok && fresh && open {
		ok = run("set", p.key, "status", keys.StatusPROpen)
	}
	if p.parent != nil {
		for _, name := range slices.Sorted(maps.Keys(p.parent.Repos)) {
			was := p.parent.Repos[name].Worktree
			moved := stackMovedPath(p.groupPath, p.target, names, fsx.ExpandHome(was))
			if moved == "" {
				continue
			}
			if own := stackParentWorktree(p, moved); own != "" {
				ok = run("repo", p.parentKey, name, "--worktree", own) && ok
			} else {
				notes = append(notes, fmt.Sprintf("%s's ledger still names %s for %s", p.parentKey, was, name))
			}
		}
	}
	return ok, notes
}

// stackParentWorktree is the parent's own worktree of the repo whose worktree moved to moved:
// <spaces>/<KEY>/<repo>, "" when that holds no worktree. The parent's ledger never names the new
// ticket's worktree, which would have two tickets claim it.
func stackParentWorktree(p *stackSplit, moved string) string {
	rel, err := filepath.Rel(p.target, moved)
	if err != nil {
		return ""
	}
	repo, _, _ := strings.Cut(rel, string(filepath.Separator))
	own := filepath.Join(p.spaces, p.parentKey, repo)
	if _, err := os.Lstat(filepath.Join(own, ".git")); err != nil || !fsx.IsDir(own) {
		return ""
	}
	return own
}

// writeBrief writes a new no-ticket item's brief as POST /api/sessions/local does (briefMarkdown), its
// guidance saying where the item came from and naming each repo moved with its branch and PR; one
// there already is kept (wrote false).
func (sp *stackSplits) writeBrief(p *stackSplit, moved []stackSplitRepo) (path string, wrote bool, err error) {
	dir, err := briefFolder(sp.s.Cfg)
	if err != nil {
		return "", false, err
	}
	lines := []string{"Split off from " + p.parentKey + "'s stack " + p.group + ".\n"}
	for _, r := range moved {
		line := "- " + r.name + ": branch " + cmp.Or(r.branch, "(detached at "+r.commit+")")
		if r.pr != "" {
			line += ", PR " + r.pr
		}
		lines = append(lines, line)
	}
	path = filepath.Join(dir, spacespkg.BriefName(p.key))
	md := briefMarkdown(p.key, localInput{title: cmp.Or(p.title, p.key), guidance: strings.Join(lines, "\n")})
	switch err := fsx.WriteNewFile(path, []byte(md)); {
	case errors.Is(err, fs.ErrExist):
		return path, false, nil
	case err != nil:
		return "", false, fmt.Errorf("cannot write the brief %s: %w", path, err)
	}
	return path, true, nil
}

// stackMovedPath is where path went when it was in the worktree of a repo moved from group to target;
// "" when it was not.
func stackMovedPath(group, target string, moved map[string]bool, path string) string {
	for _, dir := range []string{group, askspace.AskspaceReal(group)} {
		for _, at := range []string{path, askspace.AskspaceReal(path)} {
			rel, err := filepath.Rel(dir, at)
			if err != nil || !terminal.Within(dir, at) || rel == "." {
				continue
			}
			if repo, _, _ := strings.Cut(rel, string(filepath.Separator)); moved[repo] {
				return filepath.Join(target, rel)
			}
		}
	}
	return ""
}

// stackSplitTidy removes the group's folder once only its go.work and go.work.sum are left, then the
// stack's folder once empty; notes say what stays and why.
func stackSplitTidy(group string) []string {
	ents, err := os.ReadDir(group)
	if err != nil {
		return []string{fmt.Sprintf("%s stays: %v", group, err)}
	}
	var rest []string
	for _, e := range ents {
		if !slices.Contains(stackSplitLeftOver, e.Name()) {
			rest = append(rest, e.Name())
		}
	}
	if len(rest) > 0 {
		return []string{fmt.Sprintf("%s stays, holding %s", group, strings.Join(rest, ", "))}
	}
	if err := os.RemoveAll(group); err != nil {
		return []string{fmt.Sprintf("%s stays: %v", group, err)}
	}
	root := filepath.Dir(group)
	if ents, err := os.ReadDir(root); err == nil && len(ents) == 0 {
		if err := os.Remove(root); err != nil {
			return []string{fmt.Sprintf("%s stays: %v", root, err)}
		}
	}
	return nil
}

// ---- go.work ----

// stackSplitGoWork writes target's go.work from group's: the use paths of the repos moved pointing
// into target (stackGoWorkPath), the rest as it is; merged into the use paths of a go.work target
// has. go.work.sum goes along likewise, its lines added to target's. A group without go.work has
// nothing to write.
func stackSplitGoWork(group, target string, moved map[string]bool) error {
	data, err := os.ReadFile(filepath.Join(group, "go.work"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	text, uses := goWorkMap(string(data), func(p string) string { return stackGoWorkPath(group, target, moved, p) })
	dst := filepath.Join(target, "go.work")
	have, err := os.ReadFile(dst)
	switch {
	case errors.Is(err, fs.ErrNotExist):
	case err != nil:
		return err
	default:
		text = goWorkMerge(string(have), target, uses)
	}
	if err := os.WriteFile(dst, []byte(text), 0o644); err != nil {
		return err
	}
	sum, err := os.ReadFile(filepath.Join(group, "go.work.sum"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	dst = filepath.Join(target, "go.work.sum")
	have, err = os.ReadFile(dst)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return os.WriteFile(dst, mergeLines(have, sum), 0o644)
}

// stackGoWorkPath is a use path of group's go.work as target's go.work names it: one in a repo moved
// points at its new place (a relative one stays relative, the repo keeping its name), any other
// relative one becomes absolute, as it would name another folder from target, and an absolute one
// outside the moved repos stays as it is.
func stackGoWorkPath(group, target string, moved map[string]bool, p string) string {
	abs := p
	if !filepath.IsAbs(p) {
		abs = filepath.Join(group, p)
	}
	if to := stackMovedPath(group, target, moved, abs); to != "" {
		if filepath.IsAbs(p) {
			return to
		}
		return p
	}
	return abs
}

// goWorkMap rewrites the use paths of a go.work's text with f, keeping the rest of it as it is, and
// lists the use paths it then has.
func goWorkMap(text string, f func(string) string) (string, []string) {
	lines := strings.SplitAfter(text, "\n")
	var uses []string
	block := false
	for i, line := range lines {
		code, _, _ := strings.Cut(line, "//")
		code = strings.TrimSpace(code)
		var arg string
		switch {
		case block && code == ")":
			block = false
		case block:
			arg = code
		case code == "use" || strings.HasPrefix(code, "use ") || strings.HasPrefix(code, "use\t") || strings.HasPrefix(code, "use("):
			arg = strings.TrimSpace(code[len("use"):])
			if rest, ok := strings.CutPrefix(arg, "("); ok {
				arg, block = strings.TrimSpace(rest), true
				if inner, ok := strings.CutSuffix(arg, ")"); ok {
					arg, block = strings.TrimSpace(inner), false
				}
			}
		}
		tok := goWorkToken(arg)
		path, ok := goWorkPath(tok)
		if !ok {
			continue
		}
		to := f(path)
		uses = append(uses, to)
		if to != path {
			at := strings.Index(line, tok)
			lines[i] = line[:at] + goWorkQuote(to) + line[at+len(tok):]
		}
	}
	return strings.Join(lines, ""), uses
}

// goWorkMerge adds to a go.work's text the use paths it lacks, read from dir, in a use block of their own.
func goWorkMerge(text, dir string, uses []string) string {
	_, have := goWorkMap(text, func(p string) string { return p })
	known := map[string]bool{}
	for _, p := range have {
		known[goWorkAbs(dir, p)] = true
	}
	var add []string
	for _, p := range uses {
		if abs := goWorkAbs(dir, p); !known[abs] {
			known[abs], add = true, append(add, "\t"+goWorkQuote(p)+"\n")
		}
	}
	if len(add) == 0 {
		return text
	}
	if text != "" && !strings.HasSuffix(text, "\n") {
		text += "\n"
	}
	return text + "\nuse (\n" + strings.Join(add, "") + ")\n"
}

func goWorkAbs(dir, p string) string {
	if filepath.IsAbs(p) {
		return filepath.Clean(p)
	}
	return filepath.Join(dir, p)
}

// goWorkToken is the first token of a directive's argument: a quoted string whole, else up to white space.
func goWorkToken(arg string) string {
	if q, err := strconv.QuotedPrefix(arg); err == nil {
		return q
	}
	if f := strings.Fields(arg); len(f) > 0 {
		return f[0]
	}
	return ""
}

// goWorkPath is the path a token names, unquoted.
func goWorkPath(tok string) (string, bool) {
	if tok == "" || tok == "(" || tok == ")" {
		return "", false
	}
	if tok[0] == '"' || tok[0] == '`' {
		p, err := strconv.Unquote(tok)
		return p, err == nil && p != ""
	}
	return tok, true
}

// goWorkQuote writes a path as go.work takes it, quoted when it holds white space or quotes.
func goWorkQuote(p string) string {
	if strings.ContainsAny(p, " \t\"'`") {
		return strconv.Quote(p)
	}
	return p
}

// mergeLines is have with the lines of add it lacks appended, in add's order.
func mergeLines(have, add []byte) []byte {
	seen := map[string]bool{}
	out := bytes.Clone(have)
	if len(out) > 0 && out[len(out)-1] != '\n' {
		out = append(out, '\n')
	}
	for sc := bufio.NewScanner(bytes.NewReader(have)); sc.Scan(); {
		seen[sc.Text()] = true
	}
	for sc := bufio.NewScanner(bytes.NewReader(add)); sc.Scan(); {
		if line := sc.Text(); line != "" && !seen[line] {
			seen[line], out = true, append(append(out, line...), '\n')
		}
	}
	return out
}
