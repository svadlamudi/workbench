//go:build darwin || linux

package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"
)

// The Jira routes read and move Jira issues for the dashboard through the twg CLI (cfg.twgCLI()),
// run through the login shell like the ticket tool. The statuses they move issues to are
// jira_workflow's, the fields they read jira_fields' (cfg.jiraWorkflow(), cfg.jiraFields()):
//   - GET /api/dashboard's todo, the To Do lane, named after the workflow's first reopen status: the
//     issues jira_todo_jql finds, without the ones on the board. It is fetched in the background
//     every 10 minutes, as the first step of POST /api/dashboard/refresh, and after a start; the last
//     good list stays in memory and in ~/.cache/workbench/todo.json. The epics are read with it
//     (epics.go), and the dashboard's untracked, the Jira work the board does not track, is its issues
//     Jira has in progress, epics and the merged status aside (untrackedIn), so that the chip and the
//     lane never disagree.
//   - POST /api/jira/start starts a ticket session exactly as POST /api/sessions/ticket does. Asked
//     to move the issue to the start status, it first reads the issue and readies it in Jira,
//     stopping at the first step that fails: assigned to you (and given jira_team's team when it has
//     none), moved onto its project's board from the backlog, then moved to the start status; an
//     issue past Jira's new category is left as it is, and someone else's is left alone unless you
//     take it over. The session starts only once they all succeeded. It refuses nt- keys, which name
//     no Jira issue. twg has no command that moves an issue onto a board since 1.3.8, so that move goes
//     over Jira's REST API itself, with jira_rest, signed in with an API token from the macOS Keychain
//     or jira_rest.token_command (jiraAPI); without jira_rest, an issue in its board's backlog stops
//     the start at that step.
//   - POST /api/jira/assign is Assign to me: the start's assign step alone (assignToMe), the issue's
//     status and its place on its board left as they are, someone else's left alone unless you take
//     it over. The To Do lane is fetched again, as after a start, so that the issue shows there.
//   - GET /api/jira/search is the Board's search of Jira, for a query no card matches: a Jira key, or
//     a link to an issue, finds that issue, else, as for utf-8, the issues whose text has the key;
//     other words the issues whose text has them, held to the projects jira_todo_jql names, else to
//     those of the issues Jira answered for the board (searchScope); each marked yours or on the
//     board. An answer is kept searchTTL, and the same search asked meanwhile waits for it.
//   - POST /api/tickets/todo (tickettodo.go) moves a Jira ticket's issue back to a reopen status as
//     it takes the ticket back to the To Do lane (toOpen), going by what Jira says of the issue then:
//     one in the new category already is left as it is and one done is not moved back; its assignee
//     and its board stay, and the To Do lane lists it in its new status until it is fetched again.
//     Its dry run reads the issue's status (openPreview).
//   - POST /api/tickets/status (tickets.go) moves a Jira ticket's issue to the merged status before
//     it moves the ticket to merged (toMergedStatus), and to the review status before it moves one
//     to in-review (toReviewStatus), going by what Jira says of the issue then: one there already, or
//     past it, is left as it is, and one on its way walks forward along the workflow's path, never
//     back; the board shows the status it read until the ledger reads Jira again (withReads). A
//     refresh takes the issues of the tickets Jira lags behind there the same way, and Move Jira to
//     the merged status one merged ticket's (ticketmerge.go).
//   - GET /api/jira/issue is an issue for the ticket drawer, its description and comments turned
//     from Atlassian Document Format into Markdown.
//   - GET /api/tickets/docs is the ticket's review hand-off, review feedback, QA reports and plans,
//     and a no-ticket item's brief, read from its space's docs folder, then docs_dir (ticketdocs.go).
//   - GET /api/tickets/plans is what the right panel's Plan tab shows of a ticket: its plans and a
//     no-ticket item's brief as those folders list them, cheap enough to poll, and one of them read
//     whole.
//
// Only a server whose Jira is on runs twg (cfg.jiraOn()): one given twg_cli, or configured from a
// file whose start found twg on the login PATH. A server a test builds never reaches the user's Jira.

const (
	twgTimeout    = time.Minute      // one twg call
	todoInterval  = 10 * time.Minute // the To Do lane is fetched again after this
	issueTTL      = 2 * time.Minute  // an issue is fetched again after this
	maxTwgResult  = 32 << 20         // the largest twg result read
	maxTicketDoc  = 256 << 10        // the most of a plan or hand-off returned
	maxTicketDocs = 20               // plans returned
	maxPlanDoc    = 2 << 20          // the most of a plan the Plan tab reads whole; it opens a larger one in the editor
	todoLimit     = "100"            // issues the To Do lane's query asks for
	todoFields    = "summary,status,priority,issuetype,created,updated,parent"
	issueFields   = "summary,status,description,assignee,reporter,priority,issuetype,labels,parent,issuelinks,created,updated"
	maxADFDepth   = 48       // deeper ADF nodes become plain text
	openFields    = "status" // what toOpen reads of an issue before it changes anything
	mergeFields   = "status" // what a walk (walkTo) reads of an issue at each step, after listing its transitions
)

// withField is a list of fields, as twg's --fields takes one, with a custom field of jira_fields when
// it is set.
func withField(fields, id string) string {
	if id == "" {
		return fields
	}
	return fields + "," + id
}

// A search of Jira from the Board (GET /api/jira/search).
const (
	searchTTL      = 30 * time.Second // a query's answer is kept this long
	searchLimit    = 20               // issues a search answers at most
	maxSearchQuery = 100              // the longest words searched, in runes
	searchFields   = "summary,status,issuetype,assignee"
	searchOrder    = " ORDER BY updated DESC"
	// jiraNoIssue is how Jira answers a read of an issue that does not exist, or that you may not see.
	jiraNoIssue = "does not exist or you do not have permission"
)

// accountRetry is how long a failed read of your Jira account stands: marking issues yours reads it
// no sooner again, so that a search or the drawer runs no failing twg on every request.
const accountRetry = 30 * time.Second

var errJiraOff = errors.New("Jira is off: set twg_cli or put twg on the login PATH")

// jiraOps runs twg for a server's ticket routes and keeps what it read: the To Do lane, the epics,
// the issues the drawer asked for lately, the searches made lately, the board of each project a
// start went through and the status of each issue a move to the merged or the in-review lane left,
// until the ledger has it.
type jiraOps struct {
	o         *ticketOps
	cachePath string // the last good To Do lane; "" keeps it in memory only
	treePath  string // the hierarchy and the epics, alike
	timeout   time.Duration
	interval  time.Duration
	now       func() time.Time
	autoFetch bool // fetch the To Do lane in the background

	once     sync.Once
	kick     chan struct{} // asks the background fetcher to fetch now
	treeKick chan struct{} // asks it to read the ledger keys the board showed unread
	fetch    sync.Mutex    // held while the To Do lane or the hierarchy is fetched

	mu       sync.Mutex
	todo     *jiraTodo       // nil before the first fetch
	tree     *jiraTree       // nil before the first read
	pending  map[string]bool // ledger keys the board showed unread, for the background fetcher
	tried    map[string]bool // ledger keys a read asked for since the last refresh
	treeErr  string          // the background read's last failures, as logged
	issues   map[string]cachedIssue
	searches map[string]cachedSearch // by query, as cacheKey names it
	running  map[string]*searchRun   // the searches on their way, alike
	boards   map[string]jiraBoard    // by project key, as projectBoard found them
	reads    map[string]issueRead    // by key: the status a move to the merged or the in-review lane read last, until the ledger reads Jira after it
	names    map[string]jiraNameKept // by kind and ID: the names the cards of writes show (jiranames.go)
	me       string                  // your Jira account ID, once myAccount read it
	meFailed time.Time               // when accountFor last failed to read it
	meErr    string                  // why, as logged

	rest *jiraAPI // the moves onto a board, with jira_rest
}

type cachedIssue struct {
	at    time.Time
	issue *jiraIssue
}

func newJiraOps(o *ticketOps) *jiraOps {
	j := &jiraOps{o: o, timeout: twgTimeout, interval: todoInterval, now: time.Now, autoFetch: true,
		kick: make(chan struct{}, 1), treeKick: make(chan struct{}, 1), pending: map[string]bool{}, tried: map[string]bool{},
		issues: map[string]cachedIssue{}, searches: map[string]cachedSearch{}, running: map[string]*searchRun{}, boards: map[string]jiraBoard{},
		reads: map[string]issueRead{}, names: map[string]jiraNameKept{}, rest: newJiraAPI()}
	if o.s.cfg.path != "" {
		j.cachePath, j.treePath = todoCachePath(os.Getenv), epicsCachePath(os.Getenv)
	}
	return j
}

// todoCachePath is ~/.cache/workbench/todo.json, or under $XDG_CACHE_HOME when that is set.
func todoCachePath(getenv func(string) string) string {
	cache := cmp.Or(getenv("XDG_CACHE_HOME"), filepath.Join(getenv("HOME"), ".cache"))
	return filepath.Join(cache, "workbench", "todo.json")
}

// epicsCachePath is epics.json beside it.
func epicsCachePath(getenv func(string) string) string {
	return filepath.Join(filepath.Dir(todoCachePath(getenv)), "epics.json")
}

func (j *jiraOps) routes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/jira/start", j.o.handle(j.handleStart))
	mux.HandleFunc("POST /api/jira/assign", j.o.handle(j.handleAssign))
	mux.HandleFunc("GET /api/jira/issue", j.o.handle(j.handleIssue))
	mux.HandleFunc("GET /api/jira/search", j.o.handle(j.handleSearch))
	mux.HandleFunc("GET /api/tickets/docs", j.o.handle(j.handleDocs))
	mux.HandleFunc("GET /api/tickets/plans", j.o.handle(j.handlePlans))
	j.writeRoutes(mux)
}

// enabled reports whether this server may run twg: whether its Jira is on.
func (j *jiraOps) enabled() bool { return j.o.s.cfg.jiraOn() }

// ---- twg ----

// twg runs the twg CLI with args and returns what it printed.
func (j *jiraOps) twg(ctx context.Context, args ...string) ([]byte, error) {
	if !j.enabled() {
		return nil, errJiraOff
	}
	ctx, cancel := context.WithTimeout(ctx, j.timeout)
	defer cancel()
	var stdout, stderr bytes.Buffer
	cmd := j.o.command(ctx, append([]string{j.o.s.cfg.twgCLI()}, args...)...)
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	name := twgName(args)
	switch {
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		return nil, fmt.Errorf("%s: timed out after %s", name, j.timeout)
	case ctx.Err() != nil:
		return nil, fmt.Errorf("%s: %w", name, ctx.Err())
	case err != nil:
		return nil, fmt.Errorf("%s: %s", name, textSnippet(twgFailure(stdout.String(), stderr.String(), err)))
	}
	return stdout.Bytes(), nil
}

// twgWordRe matches a word of a twg command, as jira, board and backlog-view are: never an option,
// nor an issue key, which is in upper case.
var twgWordRe = regexp.MustCompile(`^[a-z][a-z-]*$`)

// twgName names a twg call in its errors: its command, the words before its first option or other
// argument, as in "twg jira workitem get" and "twg jira board backlog query".
func twgName(args []string) string {
	n := 0
	for n < len(args) && twgWordRe.MatchString(args[n]) {
		n++
	}
	return "twg " + strings.Join(args[:n], " ")
}

// twgFailure is why a twg command failed: the message of the error its YAML wrapper reports, else
// an error of Jira's REST API it printed, else the first line it printed.
func twgFailure(stdout, stderr string, err error) string {
	inError := false
	for line := range strings.SplitSeq(stdout, "\n") {
		line = strings.TrimRight(line, "\r")
		switch {
		case line == "error:":
			inError = true
		case !strings.HasPrefix(line, " "):
			inError = false
		case inError && strings.HasPrefix(line, "  message: "):
			msg := strings.TrimPrefix(line, "  message: ")
			if unquoted, err := strconv.Unquote(msg); err == nil {
				msg = unquoted
			}
			if msg != "" {
				return msg
			}
		}
	}
	return cmp.Or(restFailure(stdout), headLine(stderr), headLine(stdout), err.Error())
}

// restFailure is the message of an error Jira's REST API answered, as jira_rest's calls get it and
// twg may print it: Jira's {errorMessages, errors}, the messages then the field errors by field, else
// the API gateway's {code, message}, as it refuses a call its credentials' scopes do not cover; ""
// for anything else.
func restFailure(stdout string) string {
	res, err := decodeLoose[struct {
		ErrorMessages []string          `json:"errorMessages"`
		Errors        map[string]string `json:"errors"`
		Message       string            `json:"message"`
	}]([]byte(strings.TrimSpace(stdout)))
	if err != nil {
		return ""
	}
	var msgs []string
	for _, m := range res.ErrorMessages {
		if m = strings.TrimSpace(m); m != "" {
			msgs = append(msgs, m)
		}
	}
	for _, field := range slices.Sorted(maps.Keys(res.Errors)) {
		if m := strings.TrimSpace(res.Errors[field]); m != "" {
			msgs = append(msgs, m)
		}
	}
	return cmp.Or(strings.Join(msgs, "; "), strings.TrimSpace(res.Message))
}

// twgJSON runs twg with args and returns its JSON result.
func (j *jiraOps) twgJSON(ctx context.Context, args ...string) ([]byte, error) {
	out, err := j.twg(ctx, args...)
	if err != nil {
		return nil, err
	}
	res, err := twgResult(out)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", twgName(args), err)
	}
	return res, nil
}

// twgResult is the JSON result of a twg command, which prints it, or for a large one a YAML wrapper
// whose output_files.stdout names the file holding it.
func twgResult(out []byte) ([]byte, error) {
	if trimmed := bytes.TrimSpace(out); len(trimmed) > 0 && (trimmed[0] == '{' || trimmed[0] == '[') {
		return trimmed, nil
	}
	for line := range strings.SplitSeq(string(out), "\n") {
		rest, ok := strings.CutPrefix(strings.TrimRight(line, "\r"), `  stdout: "`)
		if !ok || !strings.HasSuffix(rest, `"`) {
			continue
		}
		path, err := strconv.Unquote(`"` + rest)
		if err != nil {
			path = strings.TrimSuffix(rest, `"`)
		}
		return readTwgFile(path)
	}
	return nil, errors.New("printed no JSON result")
}

func readTwgFile(path string) ([]byte, error) {
	fi, err := os.Stat(path)
	switch {
	case !filepath.IsAbs(path) || err != nil || !fi.Mode().IsRegular():
		return nil, fmt.Errorf("no result file at %q", path)
	case fi.Size() > maxTwgResult:
		return nil, fmt.Errorf("result file %s is larger than %d bytes", path, maxTwgResult)
	}
	return os.ReadFile(path)
}

// twgIssue is a Jira issue as twg prints it: its fields at the top level, beside its key. A fields
// object, as Jira's REST API nests them, is read too. Its custom fields are kept by ID, as Jira Cloud
// numbers them per site: jira_fields names the ones Workbench reads (field).
type twgIssue struct {
	Key         string          `json:"key"`
	Self        string          `json:"self"`
	URL         string          `json:"url"`
	Summary     string          `json:"summary"`
	Status      *twgStatus      `json:"status"`
	Priority    *twgNamed       `json:"priority"`
	IssueType   *twgType        `json:"issuetype"`
	Assignee    *twgUser        `json:"assignee"`
	Reporter    *twgUser        `json:"reporter"`
	Labels      []string        `json:"labels"`
	Parent      *twgRef         `json:"parent"`
	IssueLinks  []twgLink       `json:"issuelinks"`
	Created     string          `json:"created"`
	Updated     string          `json:"updated"`
	Description json.RawMessage `json:"description"`
	Comments    []twgComment    `json:"comments"`
	Comment     *struct {
		Comments []twgComment `json:"comments"`
	} `json:"comment"`
	Fields *twgIssue `json:"fields"`

	custom map[string]json.RawMessage // its custom fields, customfield_<number>, by ID
}

// UnmarshalJSON reads an issue loosely, as decodeLoose reads one, a field of another shape left
// empty, and keeps its custom fields by ID.
func (i *twgIssue) UnmarshalJSON(data []byte) error {
	type fields twgIssue
	f, err := decodeLoose[fields](data)
	if err != nil {
		return err
	}
	raw, _ := decodeLoose[map[string]json.RawMessage](data)
	for id, value := range raw {
		if customFieldRe.MatchString(id) {
			if f.custom == nil {
				f.custom = map[string]json.RawMessage{}
			}
			f.custom[id] = value
		}
	}
	*i = twgIssue(f)
	return nil
}

// field is the value of the issue's custom field id, a field jira_fields names; nil for none, or for
// a field jira_fields leaves out ("").
func (i twgIssue) field(id string) json.RawMessage {
	if id == "" {
		return nil
	}
	return i.custom[id]
}

type twgStatus struct {
	Name           string `json:"name"`
	StatusCategory *struct {
		Key string `json:"key"`
	} `json:"statusCategory"`
}

type twgNamed struct {
	Name string `json:"name"`
}

// twgType is an issue's type: its name and its level in the hierarchy, 1 for an epic whatever its
// type is named, 0 for a story, task or bug, -1 for a sub-task.
type twgType struct {
	Name           string `json:"name"`
	HierarchyLevel *int   `json:"hierarchyLevel"`
}

type twgUser struct {
	AccountID   string `json:"accountId"`
	DisplayName string `json:"displayName"`
}

// twgRef is an issue another one points at: its parent, or the other end of a link.
type twgRef struct {
	Key       string     `json:"key"`
	Summary   string     `json:"summary"`
	Status    *twgStatus `json:"status"`
	IssueType *twgType   `json:"issuetype"`
	Fields    *struct {
		Summary   string     `json:"summary"`
		Status    *twgStatus `json:"status"`
		IssueType *twgType   `json:"issuetype"`
	} `json:"fields"`
}

type twgLink struct {
	Type *struct {
		Name    string `json:"name"`
		Inward  string `json:"inward"`
		Outward string `json:"outward"`
	} `json:"type"`
	InwardIssue  *twgRef `json:"inwardIssue"`
	OutwardIssue *twgRef `json:"outwardIssue"`
}

type twgComment struct {
	Author  *twgUser        `json:"author"`
	Created string          `json:"created"`
	Body    json.RawMessage `json:"body"`
}

func (s *twgStatus) name() string {
	if s == nil {
		return ""
	}
	return s.Name
}

func (s *twgStatus) category() string {
	if s == nil || s.StatusCategory == nil {
		return ""
	}
	return s.StatusCategory.Key
}

func (n *twgNamed) name() string {
	if n == nil {
		return ""
	}
	return n.Name
}

func (t *twgType) name() string {
	if t == nil {
		return ""
	}
	return t.Name
}

// epic reports an epic: by its level, else, where the level is left out, by its name.
func (t *twgType) epic() bool {
	switch {
	case t == nil:
		return false
	case t.HierarchyLevel != nil:
		return *t.HierarchyLevel == 1
	}
	return strings.EqualFold(strings.TrimSpace(t.Name), "Epic")
}

func (u *twgUser) name() string {
	if u == nil {
		return ""
	}
	return u.DisplayName
}

func (u *twgUser) account() string {
	if u == nil {
		return ""
	}
	return u.AccountID
}

// flat moves the fields of REST's shape to the top level.
func (i twgIssue) flat() twgIssue {
	f := i.Fields
	if f == nil {
		return i
	}
	f.Key, f.Self, f.URL, f.Fields = i.Key, i.Self, i.URL, nil
	return *f
}

func (r *twgRef) ref() *jiraRef {
	if r == nil || r.Key == "" {
		return nil
	}
	out := &jiraRef{Key: r.Key, Summary: r.Summary, Status: r.Status.name()}
	if r.Fields != nil {
		out.Summary, out.Status = cmp.Or(out.Summary, r.Fields.Summary), cmp.Or(out.Status, r.Fields.Status.name())
	}
	return out
}

// twgIssues finds the issues in a twg result: data.issues of a query, data as a list or data itself
// for a get, data.items[].data for a get of several keys.
func twgIssues(raw []byte) ([]twgIssue, error) {
	var res struct {
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return nil, fmt.Errorf("bad JSON: %w", err)
	}
	data := bytes.TrimSpace(res.Data)
	var out []twgIssue
	switch {
	case len(data) == 0 || string(data) == "null":
		return nil, errors.New("no data in the result")
	case data[0] == '[':
		list, err := decodeLoose[[]twgIssue](data)
		if err != nil {
			return nil, fmt.Errorf("bad issue list: %w", err)
		}
		out = list
	default:
		obj, err := decodeLoose[struct {
			Issues []twgIssue `json:"issues"`
			Items  []struct {
				Data twgIssue `json:"data"`
			} `json:"items"`
		}](data)
		if err != nil {
			return nil, fmt.Errorf("bad data: %w", err)
		}
		out = obj.Issues
		for _, it := range obj.Items {
			out = append(out, it.Data)
		}
		if obj.Issues == nil && obj.Items == nil {
			one, _ := decodeLoose[twgIssue](data)
			out = []twgIssue{one}
		}
	}
	for k := range out {
		out[k] = out[k].flat()
	}
	return out, nil
}

// jiraTime turns Jira's time stamps (2026-10-14T10:27:13.671-0400) into RFC 3339 in UTC; anything
// else is kept as it is.
func jiraTime(s string) string {
	for _, layout := range []string{"2006-01-02T15:04:05.000-0700", "2006-01-02T15:04:05-0700", time.RFC3339Nano} {
		if t, err := time.Parse(layout, s); err == nil {
			return rfc3339(t)
		}
	}
	return s
}

// issueURL is the issue's web page: twg's url, else /browse/<KEY> on the host of its API link.
func issueURL(i twgIssue) string {
	if u, err := url.Parse(i.URL); err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host != "" {
		return u.String()
	}
	if u, err := url.Parse(i.Self); err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host != "" && jiraKeyRe.MatchString(i.Key) {
		return u.Scheme + "://" + u.Host + "/browse/" + i.Key
	}
	return ""
}

// ---- the To Do lane ----

// todo is the To Do lane without the tickets in the ledger or on the board. Asking for it starts
// the background fetches.
func (o *ticketOps) todo(ledger []ledgerTicket, board []*dashTicket) *jiraTodo {
	onBoard := map[string]bool{}
	for _, t := range ledger {
		onBoard[t.Key] = true
	}
	for _, t := range board {
		onBoard[t.Key] = true
	}
	o.jira.start()
	return o.jira.todoWithout(onBoard)
}

func (j *jiraOps) todoWithout(onBoard map[string]bool) *jiraTodo {
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.todo == nil {
		return nil
	}
	t := *j.todo
	t.Issues = slices.DeleteFunc(slices.Clone(t.Issues), func(i todoIssue) bool { return onBoard[i.Key] })
	return &t
}

// start loads the cached To Do lane and epics and starts fetching them in the background, once.
func (j *jiraOps) start() {
	if !j.enabled() {
		return
	}
	j.once.Do(func() {
		j.loadTodo()
		j.loadTree()
		if j.autoFetch {
			go j.fetchLoop()
		}
	})
}

// fetchLoop fetches the To Do lane and the epics now, then every interval, and whenever kicked; in
// between it reads the ledger keys the board showed unread.
func (j *jiraOps) fetchLoop() {
	ctx := context.Background()
	for {
		_ = j.fetchTodo(ctx)
		j.logTree(j.fetchTree(ctx, treeTodo))
		due := time.After(j.interval)
		for waiting := true; waiting; {
			select {
			case <-due:
				waiting = false
			case <-j.kick:
				waiting = false
			case <-j.treeKick:
				j.logTree(j.fetchTree(ctx, treeShown))
			}
		}
	}
}

// refetch has the background fetcher fetch the To Do lane soon.
func (j *jiraOps) refetch() {
	select {
	case j.kick <- struct{}{}:
	default:
	}
}

// refreshTodo fetches the To Do lane and reads the whole hierarchy now, for POST
// /api/dashboard/refresh, which shows what it could not read among its warnings.
func (j *jiraOps) refreshTodo(ctx context.Context) []string {
	if !j.enabled() {
		return nil
	}
	j.start()
	_ = j.fetchTodo(ctx)
	ctx, cancel := context.WithTimeout(ctx, treeTimeout)
	defer cancel()
	return j.fetchTree(ctx, treeRefresh)
}

// fetchTodo fetches the To Do lane, and notes where in Jira's hierarchy its issues are. A failure
// keeps the last good issues, marked with the error.
func (j *jiraOps) fetchTodo(ctx context.Context) error {
	j.fetch.Lock()
	defer j.fetch.Unlock()
	issues, found, err := j.queryTodo(ctx)
	j.mu.Lock()
	if err != nil {
		t := jiraTodo{Issues: []todoIssue{}}
		if j.todo != nil {
			t = *j.todo
		}
		t.OK, t.Error = false, err.Error()
		j.todo = &t
		j.mu.Unlock()
		return err
	}
	t := &jiraTodo{Checked: rfc3339(j.now()), OK: true, Issues: issues}
	j.todo = t
	j.tree = j.tree.learned(found, j.o.s.cfg.jiraFields().EpicLink)
	j.mu.Unlock()
	j.saveTodo(t)
	return nil
}

func (j *jiraOps) queryTodo(ctx context.Context) ([]todoIssue, []twgIssue, error) {
	raw, err := j.twgJSON(ctx, "jira", "workitem", "query", "--jql", j.o.s.cfg.jiraTodoJQL(), "--fields", withField(todoFields, j.o.s.cfg.jiraFields().EpicLink), "-n", todoLimit, "-o", "json")
	if err != nil {
		return nil, nil, err
	}
	found, err := twgIssues(raw)
	if err != nil {
		return nil, nil, fmt.Errorf("twg jira workitem query: %w", err)
	}
	out := []todoIssue{}
	for _, i := range found {
		if jiraKeyRe.MatchString(i.Key) {
			out = append(out, todoIssue{Key: i.Key, Summary: i.Summary, Status: i.Status.name(), Category: i.Status.category(),
				Priority: i.Priority.name(), Type: i.IssueType.name(), Created: jiraTime(i.Created), Updated: jiraTime(i.Updated), URL: issueURL(i)})
		}
	}
	return out, found, nil
}

// dropTodo takes an issue off the To Do lane until the next fetch.
func (j *jiraOps) dropTodo(key string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.todo != nil {
		t := *j.todo
		t.Issues = slices.DeleteFunc(slices.Clone(t.Issues), func(i todoIssue) bool { return i.Key == key })
		j.todo = &t
	}
}

// loadTodo reads the cached To Do lane, if there is one and nothing newer was fetched.
func (j *jiraOps) loadTodo() {
	if j.cachePath == "" {
		return
	}
	data, err := os.ReadFile(j.cachePath)
	if err != nil {
		return
	}
	t, err := decodeLoose[jiraTodo](data)
	if err != nil || t.Checked == "" {
		return
	}
	t.OK, t.Error = true, ""
	if t.Issues == nil {
		t.Issues = []todoIssue{}
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.todo == nil {
		j.todo = &t
	}
}

// saveTodo writes the To Do lane to the cache, through a temporary file so that a reader never sees
// half of it.
func (j *jiraOps) saveTodo(t *jiraTodo) {
	if j.cachePath == "" {
		return
	}
	data, err := json.Marshal(t)
	if err == nil {
		err = writeFileAtomic(j.cachePath, data)
	}
	if err != nil {
		slog.Warn("cannot cache the To Do lane", "path", j.cachePath, "error", err)
	}
}

func writeFileAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, filepath.Base(path)+".*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name()) // fails harmlessly once renamed
	_, err = f.Write(data)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// ---- start ----

// The steps readyIssue takes, in order, as jiraStep's failed names the one that failed.
const (
	stepRead       = "read"
	stepAssign     = "assign"
	stepBoard      = "board"
	stepTransition = "transition"
)

// What the board step found, as jiraStep's board says it.
const (
	boardMoved = "moved"        // moved onto the board from its backlog
	boardOn    = "on the board" // not in the backlog, so left where it is
)

// jiraStep is what POST /api/jira/start did in Jira before starting the session (readyIssue): each
// step, in order, up to the one that failed, if one did.
type jiraStep struct {
	Assigned     bool   `json:"assigned"`        // assigned to you
	Team         string `json:"team,omitempty"`  // the team given too: jira_team, for an issue that had none
	Board        string `json:"board,omitempty"` // boardMoved or boardOn
	Transitioned bool   `json:"transitioned"`
	Transition   string `json:"transition,omitempty"` // the transition made
	Status       string `json:"status,omitempty"`     // the issue's status before
	Assignee     string `json:"assignee,omitempty"`   // who has the issue in Jira, when someone else having it stopped the start
	Failed       string `json:"failed,omitempty"`     // the step that failed: stepRead, stepAssign, stepBoard or stepTransition
	Reason       string `json:"reason,omitempty"`     // why it failed
	Error        string `json:"error,omitempty"`      // what was done, which step failed and why, in one sentence

	start string // the status the transition step moves the issue to, jira_workflow.start_status
}

// jiraStarted is POST /api/jira/start's answer: the session, as POST /api/sessions/ticket answers
// it, and what was done in Jira first.
type jiraStarted struct {
	ticketStarted
	Jira jiraStep `json:"jira"`
}

// jiraNotStarted is POST /api/jira/start's answer when a step in Jira failed, so that no session
// started.
type jiraNotStarted struct {
	Key   string   `json:"key"`
	Error string   `json:"error"`
	Jira  jiraStep `json:"jira"`
}

// handleStart is POST /api/jira/start {key, model?, effort?, review?, extra?, transition, reassign?,
// cols, rows, replace?}: the ticket session, started and refused as POST /api/sessions/ticket starts and
// refuses it. With transition the issue is readied in Jira first (readyIssue), reassign saying you
// agreed to take it over from someone else: a start the session would refuse is refused before Jira
// is touched, and when a step in Jira fails no session starts and it answers 502 {key, error, jira},
// so that the card stays in the To Do lane and starting again takes up where it failed. It answers
// {name, key, sessionId, workspace, jira: {assigned, team?, board?, transitioned, transition?,
// status?}}.
func (j *jiraOps) handleStart(w http.ResponseWriter, r *http.Request) {
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	transition, err := boolValue(v, "transition")
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	reassign, err := boolValue(v, "reassign")
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	if key := strings.TrimSpace(v.Get("key")); isNoTicketKey(key) {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("%s has no Jira issue; POST /api/sessions/local starts it", key))
		return
	}
	if err := j.o.term.ready(); err != nil {
		httpErr(w, http.StatusServiceUnavailable, err)
		return
	}
	in := ticketInput{Ticket: v.Get("key"), Model: v.Get("model"), Effort: v.Get("effort"), Review: v.Get("review"), Extra: v.Get("extra")}
	replace, _ := strconv.ParseBool(v.Get("replace"))
	cols, rows := termSize(v.Get("cols"), v.Get("rows"))
	ctx := context.WithoutCancel(r.Context()) // a client that leaves does not stop a start halfway
	key, _ := parseJiraKey(in.Ticket)
	step := jiraStep{}
	if transition {
		if code, err := j.o.term.checkTicket(in, replace, cols, rows); err != nil {
			writeStartError(w, code, err)
			return
		}
		if step = j.readyIssue(ctx, key, reassign); step.Failed != "" {
			j.changed(key)
			writeJSONCode(w, http.StatusBadGateway, jiraNotStarted{Key: key, Error: step.Error + "; the session was not started", Jira: step})
			return
		}
	}
	started, code, err := j.o.term.startTicket(in, replace, cols, rows)
	if err != nil {
		if transition {
			j.changed(key)
		}
		writeStartError(w, code, err)
		return
	}
	j.dropTodo(started.Key)
	j.changed(started.Key)
	writeJSON(w, jiraStarted{ticketStarted: started, Jira: step})
}

// changed forgets what was read of an issue a start or Assign to me changed, in Jira or by starting
// its session, or that went back to the To Do lane, and has that lane fetched again soon.
func (j *jiraOps) changed(key string) {
	j.forget(key)
	if j.enabled() {
		j.start()
		j.refetch()
	}
}

// readyIssue readies an issue in Jira for the session about to start on it, deciding from what Jira
// says of the issue now rather than from what the board read of it last. An issue past the new
// category is left as it is. Else it takes these steps, stopping at the first that fails: the issue
// is assigned to you, and given jira_team's team when it has none, unless it is someone else's and
// reassign does not say you agreed to take it over (assignToMe); it is moved onto its project's board
// when it is in the board's backlog (toBoard), which on a Kanban board with a backlog can put it in
// the board's first column, hence before the transition; and it is moved to the workflow's start
// status (toInProgress). Starting again after a failure takes up where that one failed: assigning
// again changes nothing, and an issue on the board already stays where it is.
func (j *jiraOps) readyIssue(ctx context.Context, key string, reassign bool) jiraStep {
	issue, err := j.getIssue(ctx, key, j.startFields())
	if err != nil {
		return jiraStep{}.failed(key, stepRead, "", err.Error())
	}
	step := jiraStep{Status: issue.Status.name(), start: j.o.s.cfg.jiraWorkflow().start}
	if issue.Status.category() != categoryNew {
		return step
	}
	if step = j.assignToMe(ctx, key, issue, reassign, step); step.Failed != "" {
		return step
	}
	board, err := j.toBoard(ctx, key)
	if err != nil {
		return step.failed(key, stepBoard, step.Team, err.Error())
	}
	step.Board = board
	status := issue.Status
	if board == boardMoved { // a Kanban board with a backlog moves the issue to its first column's status
		moved, err := j.getIssue(ctx, key, "status")
		if err != nil {
			return step.failed(key, stepTransition, step.Team, err.Error())
		}
		status = moved.Status
	}
	t := j.toInProgress(ctx, key, status)
	step.Transitioned, step.Transition, step.Status = t.Transitioned, t.Transition, t.Status
	if t.Error != "" {
		return step.failed(key, stepTransition, step.Team, t.Error)
	}
	return step
}

// startFields is what readyIssue and Assign to me read of an issue before they change anything: its
// status, its assignee, and its team in the Team field jira_fields names.
func (j *jiraOps) startFields() string {
	return withField("status,assignee", j.o.s.cfg.jiraFields().Team)
}

// assignToMe is the assign step of a start (readyIssue), and the whole of Assign to me (POST
// /api/jira/assign), going by issue, what Jira said of it just now (startFields): an issue assigned
// to someone else is left alone, which fails the step, unless reassign says you agreed to take it
// over; else it is assigned to you, and given jira_team's team when it has none in the Team field
// jira_fields names; without that field, its team is left as it is. It returns step, what was done
// before, with the assignment, or stopped at it.
func (j *jiraOps) assignToMe(ctx context.Context, key string, issue twgIssue, reassign bool, step jiraStep) jiraStep {
	if !reassign {
		who, err := j.someoneElse(ctx, issue.Assignee)
		if err != nil {
			return step.failed(key, stepAssign, "", err.Error())
		}
		if who != "" {
			step.Assignee = who
			return step.failed(key, stepAssign, "", "it is assigned to "+who+" in Jira")
		}
	}
	team, field := j.o.s.cfg.jiraTeam(), j.o.s.cfg.jiraFields().Team
	if field == "" || hasTeam(issue.field(field)) {
		team = ""
	}
	args := []string{"jira", "workitem", "update", "--id", key, "--assignee", "me"}
	if team != "" {
		args = append(args, "--team", team)
	}
	if _, err := j.twg(ctx, args...); err != nil {
		return step.failed(key, stepAssign, team, err.Error())
	}
	step.Assigned, step.Team = true, team
	return step
}

// jiraAssigned is POST /api/jira/assign's answer: the issue assigned to you, and the team it was
// given, when it had none and jira_team is set.
type jiraAssigned struct {
	Key      string `json:"key"`
	Assigned bool   `json:"assigned"`
	Team     string `json:"team,omitempty"`
}

// jiraNotAssigned is its answer when the issue was left as it is: someone else's (assignee), or a
// read or an update of it failed; error says which, and why, in one sentence.
type jiraNotAssigned struct {
	Key      string `json:"key"`
	Error    string `json:"error"`
	Assignee string `json:"assignee,omitempty"`
}

// handleAssign is POST /api/jira/assign {key, reassign?}: Assign to me, going by what Jira says of
// the issue now (assignToMe), its status and its place on its board left as they are. Someone else's
// issue answers 409 {key, error, assignee} unless reassign says you agreed to take it over; a read
// or an update that fails answers 502 {key, error}. It answers {key, assigned, team?}, and the To Do
// lane is fetched again, as after a start, so that the issue shows there. An nt- key, which names no
// Jira issue, and a key that is no Jira key answer 400; a server that may not run twg, 503.
func (j *jiraOps) handleAssign(w http.ResponseWriter, r *http.Request) {
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	reassign, err := boolValue(v, "reassign")
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	asked := strings.TrimSpace(v.Get("key"))
	if isNoTicketKey(asked) {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("%s has no Jira issue to assign", asked))
		return
	}
	key, ok := parseJiraKey(asked)
	if !ok {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("not a Jira key: %q", asked))
		return
	}
	if !j.enabled() {
		httpErr(w, http.StatusServiceUnavailable, errJiraOff)
		return
	}
	ctx := context.WithoutCancel(r.Context()) // a client that leaves does not stop an assignment halfway
	issue, err := j.getIssue(ctx, key, j.startFields())
	if err != nil {
		writeJSONCode(w, http.StatusBadGateway, jiraNotAssigned{Key: key, Error: jiraStep{}.failed(key, stepRead, "", err.Error()).Error})
		return
	}
	step := j.assignToMe(ctx, key, issue, reassign, jiraStep{})
	j.changed(key)
	switch {
	case step.Assignee != "":
		writeJSONCode(w, http.StatusConflict, jiraNotAssigned{Key: key, Error: step.Error, Assignee: step.Assignee})
	case step.Failed != "":
		writeJSONCode(w, http.StatusBadGateway, jiraNotAssigned{Key: key, Error: step.Error})
	default:
		writeJSON(w, jiraAssigned{Key: key, Assigned: true, Team: step.Team})
	}
}

// someoneElse is the name of an issue's assignee when that is someone other than you, "" for an
// issue that is yours or nobody's.
func (j *jiraOps) someoneElse(ctx context.Context, assignee *twgUser) (string, error) {
	if assignee == nil || assignee.AccountID == "" && assignee.DisplayName == "" {
		return "", nil
	}
	me, err := j.myAccount(ctx)
	if err != nil {
		return "", fmt.Errorf("your Jira account could not be read: %w", err)
	}
	if assignee.AccountID == me {
		return "", nil
	}
	return cmp.Or(assignee.DisplayName, assignee.AccountID), nil
}

// myAccount is your Jira account ID, the one twg's credentials name, as twg whoami answers it: read
// once, then kept.
func (j *jiraOps) myAccount(ctx context.Context) (string, error) {
	j.mu.Lock()
	me := j.me
	j.mu.Unlock()
	if me != "" {
		return me, nil
	}
	args := []string{"whoami", "-o", "json"}
	raw, err := j.twgJSON(ctx, args...)
	if err != nil {
		return "", err
	}
	res, err := decodeLoose[struct {
		Data struct {
			AccountID string `json:"accountId"`
		} `json:"data"`
	}](raw)
	if err != nil || res.Data.AccountID == "" {
		return "", fmt.Errorf("%s: no account ID in its answer", twgName(args))
	}
	j.mu.Lock()
	j.me = res.Data.AccountID
	j.mu.Unlock()
	return res.Data.AccountID, nil
}

// accountFor is your Jira account ID, read (myAccount) only when one of accounts is set, as only then
// can an issue be yours; "" otherwise, and when it cannot be read, which tells no issue's owner
// (mineOf). A read that failed stands accountRetry, logged once, before one is tried again.
func (j *jiraOps) accountFor(ctx context.Context, accounts ...string) string {
	if !slices.ContainsFunc(accounts, func(a string) bool { return a != "" }) {
		return ""
	}
	j.mu.Lock()
	me, failed := j.me, j.meFailed
	j.mu.Unlock()
	if me != "" {
		return me
	}
	if !failed.IsZero() {
		if now := j.now(); now.Sub(failed) < accountRetry && !now.Before(failed) {
			return ""
		}
	}
	me, err := j.myAccount(ctx)
	if err == nil || ctx.Err() != nil {
		return me
	}
	j.mu.Lock()
	j.meFailed = j.now()
	logged := j.meErr == err.Error()
	j.meErr = err.Error()
	j.mu.Unlock()
	if !logged {
		slog.Warn("cannot read your Jira account, so no issue shows as yours or another's", "error", err)
	}
	return ""
}

// mineOf says whether an issue is yours, by its assignee's display name and account ID: nobody's is
// not, and one whose assignee's account, or yours (me, "" when it could not be read), is unknown is
// nil, which tells nothing.
func mineOf(name, account, me string) *bool {
	mine := false
	switch {
	case name == "" && account == "":
	case account == "" || me == "":
		return nil
	default:
		mine = account == me
	}
	return &mine
}

// hasTeam reports whether an issue's Team field (jira_fields.team) holds a team.
func hasTeam(raw json.RawMessage) bool {
	team, err := decodeLoose[struct {
		ID string `json:"id"`
	}](raw)
	return err == nil && strings.TrimSpace(team.ID) != ""
}

// failed is s stopped at step, which failed for reason; its error says what was done before, which
// step failed and why. team is the team the assignment was to give too.
func (s jiraStep) failed(key, step, team, reason string) jiraStep {
	s.Failed, s.Reason = step, reason
	var did []string
	if s.Assigned {
		did = append(did, "assigned "+key+" to you")
	}
	if s.Team != "" {
		did = append(did, "set its team")
	}
	if s.Board == boardMoved {
		did = append(did, "moved it onto the board")
	}
	it := key
	if len(did) > 0 {
		it = "it"
	}
	what := "move " + it + " to " + s.start
	switch step {
	case stepRead:
		what = "read " + it + " in Jira"
	case stepAssign:
		what = "assign " + it + " to you"
		if team != "" {
			what += " and set its team"
		}
	case stepBoard:
		what = "move " + it + " onto its board"
	}
	s.Error = "could not " + what + ": " + strings.TrimRight(reason, ". ")
	if len(did) > 0 {
		s.Error = andList(did) + ", but " + s.Error
	}
	return s
}

// jiraBoard is a board of Jira Software, as twg jira board query lists one.
type jiraBoard struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
}

// toBoard moves an issue onto its project's board (projectBoard), the project its key names, when it
// is in the board's backlog, and says which it found: boardMoved, or boardOn for an issue that was
// not in the backlog. The move goes over Jira's REST API with jira_rest's API token (restMove), as twg
// has no command for it: without jira_rest it fails at once (errNeedsJiraREST). A move Jira answers
// but refuses for the issue (moveRefused) fails too. A board that fails is looked up again by the
// next start.
func (j *jiraOps) toBoard(ctx context.Context, key string) (string, error) {
	project, _ := splitKey(key)
	b, err := j.projectBoard(ctx, project)
	if err != nil {
		return "", err
	}
	backlog, err := j.inBacklog(ctx, b, key)
	if err != nil {
		j.forgetBoard(project)
		return "", err
	}
	if !backlog {
		return boardOn, nil
	}
	rc := j.o.s.cfg.jiraREST()
	if rc == nil {
		return "", errNeedsJiraREST
	}
	if err := j.restMove(ctx, rc, project, b, key); err != nil {
		return "", err
	}
	return boardMoved, nil
}

// jiraRESTHint ends the error of a move onto a board that jira_rest is not set up for.
const jiraRESTHint = "set up jira_rest with an API token (README › Jira writes)"

// errNeedsJiraREST is the board step's error for an issue in its board's backlog without jira_rest:
// twg 1.3.8 has no twg api, nor any other command that moves an issue onto a board.
var errNeedsJiraREST = errors.New("moving an issue onto a board needs jira_rest since twg 1.3.8, which has no command for it; " + jiraRESTHint)

// restMove moves an issue onto a board over Jira's REST API (Move issues to board), signed in with
// jira_rest's API token, read once the move needs it. The board is looked up again after a call that
// failed, not after a token that could not be read.
func (j *jiraOps) restMove(ctx context.Context, rc *jiraRESTConfig, project string, b jiraBoard, key string) error {
	token, err := j.rest.token(ctx, rc, j.o.env)
	if err != nil {
		return err
	}
	path := boardAPIPath(b, "issue")
	answer, err := j.rest.post(ctx, rc, token, path, moveRequest(key))
	if err != nil {
		j.forgetBoard(project)
		return err
	}
	if refused := moveRefused(answer); refused != "" {
		return fmt.Errorf("%s: %s", postName(path), refused)
	}
	return nil
}

// moveRequest is the body of Move issues to board for one issue.
func moveRequest(key string) []byte {
	body, _ := json.Marshal(map[string][]string{"issues": {key}})
	return body
}

// moveRefused is what the answer of Move issues to board says of the issues it did not move, each
// "KEY: why": a 207 Multi-Status answer has an entry per issue, failed when its status is no 2xx or
// it has errors. A 204, the answer of a move that went through, has no body, so "".
func moveRefused(answer []byte) string {
	res, err := decodeLoose[struct {
		Entries []struct {
			IssueKey string   `json:"issueKey"`
			Status   int      `json:"status"`
			Errors   []string `json:"errors"`
		} `json:"entries"`
	}](bytes.TrimSpace(answer))
	if err != nil {
		return ""
	}
	var refused []string
	for _, e := range res.Entries {
		var why []string
		for _, msg := range e.Errors {
			if msg = strings.TrimSpace(msg); msg != "" {
				why = append(why, msg)
			}
		}
		if len(why) == 0 && e.Status >= 200 && e.Status < 300 {
			continue
		}
		if len(why) == 0 {
			why = append(why, "status "+strconv.Itoa(e.Status))
		}
		refused = append(refused, e.IssueKey+": "+strings.Join(why, "; "))
	}
	return strings.Join(refused, "; ")
}

// projectBoard is the board of a project: the one board Jira lists for it (twg jira board query),
// else the one of them named "<PROJECT> board", as Jira names a project's first board. It is kept for
// the next start.
func (j *jiraOps) projectBoard(ctx context.Context, project string) (jiraBoard, error) {
	j.mu.Lock()
	b, ok := j.boards[project]
	j.mu.Unlock()
	if ok {
		return b, nil
	}
	raw, err := j.twgJSON(ctx, "jira", "board", "query", "--project", project, "-o", "json")
	if err != nil {
		return jiraBoard{}, err
	}
	res, err := decodeLoose[struct {
		Data struct {
			Boards []jiraBoard `json:"boards"`
		} `json:"data"`
	}](raw)
	if err != nil {
		return jiraBoard{}, fmt.Errorf("the boards of %s: bad JSON: %w", project, err)
	}
	if b, err = pickBoard(project, res.Data.Boards); err != nil {
		return jiraBoard{}, err
	}
	j.mu.Lock()
	j.boards[project] = b
	j.mu.Unlock()
	return b, nil
}

// pickBoard chooses a project's board among those Jira lists for it: the only one, else the one
// named "<PROJECT> board", ignoring case.
func pickBoard(project string, boards []jiraBoard) (jiraBoard, error) {
	boards = slices.DeleteFunc(slices.Clone(boards), func(b jiraBoard) bool { return b.ID <= 0 })
	switch len(boards) {
	case 0:
		return jiraBoard{}, fmt.Errorf("project %s has no board", project)
	case 1:
		return boards[0], nil
	}
	want := project + " board"
	var names []string
	for _, b := range boards {
		if strings.EqualFold(strings.TrimSpace(b.Name), want) {
			return b, nil
		}
		names = append(names, b.Name)
	}
	return jiraBoard{}, fmt.Errorf("project %s has %d boards, %s, and none is named %q", project, len(boards), andList(names), want)
}

// forgetBoard drops the board found for a project, so that the next start looks it up again.
func (j *jiraOps) forgetBoard(project string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	delete(j.boards, project)
}

// inBacklog reports whether an issue is in a board's backlog: the backlog's query for its key
// (backlogVariables) finds it, or counts it.
func (j *jiraOps) inBacklog(ctx context.Context, b jiraBoard, key string) (bool, error) {
	raw, err := j.twgJSON(ctx, "jira", "board", "backlog", "query", "--id", strconv.Itoa(b.ID), "--variables-json", backlogVariables(key), "-o", "json")
	if err != nil {
		return false, err
	}
	res, err := decodeLoose[struct {
		Data struct {
			Total  int `json:"total"`
			Issues []struct {
				Key string `json:"key"`
			} `json:"issues"`
		} `json:"data"`
	}](raw)
	if err != nil {
		return false, fmt.Errorf("the backlog of %s: bad JSON: %w", b.Name, err)
	}
	for _, i := range res.Data.Issues {
		if strings.EqualFold(i.Key, key) {
			return true, nil
		}
	}
	return res.Data.Total > 0, nil
}

// backlogVariables is what twg jira board backlog query asks a board's backlog for an issue: the
// issue of that key alone, and only its key, rather than every issue of the backlog a page at a time.
func backlogVariables(key string) string {
	v, _ := json.Marshal(struct {
		JQL        string `json:"jql"`
		Fields     string `json:"fields"`
		MaxResults int    `json:"maxResults"`
	}{"key = " + key, "key", 1})
	return string(v)
}

// boardAPIPath is the path of what a board has in Jira Software's REST API.
func boardAPIPath(b jiraBoard, what string) string {
	return "/rest/agile/1.0/board/" + strconv.Itoa(b.ID) + "/" + what
}

// ---- Jira's REST API ----

// jira_rest's calls of Jira's REST API (jiraAPI) and the API token they sign in with.
const (
	restTimeout     = 30 * time.Second    // one call
	keychainTimeout = 5 * time.Second     // one read of the token
	tokenTTL        = 10 * time.Minute    // how long a token read is kept
	maxRESTAnswer   = 1 << 20             // the most of an answer read
	securityCLI     = "/usr/bin/security" // macOS's Keychain CLI, which reads the token
	restJSON        = "application/json"
	// securityPromptMax is the most of a password that security's prompt keeps (add-generic-password
	// -w with nothing after it), shorter than a classic API token: a token read at that length was
	// likely cut there.
	securityPromptMax = 128
)

// jiraAPI calls Jira's REST API itself, signed in with jira_rest's email and API token (Basic auth),
// for what twg cannot do: move an issue onto a board. The token is a Keychain item's password, or what
// jira_rest.token_command prints, read when a call needs it and kept ttl at most; it goes to
// jira_rest's site alone, over HTTPS, and is never logged, nor put in an answer or an error.
type jiraAPI struct {
	transport   http.RoundTripper // nil for http.DefaultTransport
	timeout     time.Duration     // one call
	readTimeout time.Duration     // one read of the token
	ttl         time.Duration     // how long a token read is kept
	now         func() time.Time
	// run runs the program that gives the token without a shell (runArgv): macOS's security CLI, or
	// token_command in env; a stand-in in tests.
	run func(ctx context.Context, argv, env []string) (stdout, stderr []byte, err error)

	mu   sync.Mutex
	kept *apiToken // the token read last, nil once dropped
}

// apiToken is an API token as read from a Keychain item or a token command; its timer drops it ttl
// after the read.
type apiToken struct {
	item   string // where it was read: the Keychain item's service and account, or the command
	secret string
	at     time.Time
	timer  *time.Timer
}

func newJiraAPI() *jiraAPI {
	return &jiraAPI{run: runArgv, timeout: restTimeout, readTimeout: keychainTimeout, ttl: tokenTTL, now: time.Now}
}

// token is jira_rest's API token: the one kept when it was read from the same place less than ttl
// ago, else the one that place gives now (readToken), kept in its place. A token command runs in env,
// the environment of the programs Workbench runs (ticketOps.env).
func (a *jiraAPI) token(ctx context.Context, rc *jiraRESTConfig, env []string) (*apiToken, error) {
	item := rc.Keychain + "\x00" + rc.Email
	if argv := rc.tokenCommand(); argv != nil {
		item = "\x01" + strings.Join(argv, "\x00")
	}
	a.mu.Lock()
	kept := a.kept
	a.mu.Unlock()
	if now := a.now(); kept != nil && kept.item == item && !now.Before(kept.at) && now.Sub(kept.at) < a.ttl {
		return kept, nil
	}
	secret, err := a.readToken(ctx, rc, env)
	if err != nil {
		return nil, err
	}
	t := &apiToken{item: item, secret: secret, at: a.now()}
	a.keep(t)
	return t, nil
}

// readToken reads jira_rest's API token, readTimeout at most: what token_command prints, run without a
// shell in env, else the password of its Keychain item, as security find-generic-password -w prints
// it alone. Its errors say what the program printed on its standard error, never the token: a token
// missing or no longer valid when the program ran and failed, else why it could not be run.
func (a *jiraAPI) readToken(ctx context.Context, rc *jiraRESTConfig, env []string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, a.readTimeout)
	defer cancel()
	argv, empty := rc.tokenCommand(), "it printed nothing"
	if argv == nil {
		argv, env, empty = []string{securityCLI, "find-generic-password", "-s", rc.Keychain, "-a", rc.Email, "-w"}, nil, "the item holds no password"
	}
	stdout, stderr, err := a.run(ctx, argv, env)
	switch {
	case err != nil && errors.Is(ctx.Err(), context.DeadlineExceeded):
		return "", fmt.Errorf("could not read the Jira API token %s: %s timed out after %s", tokenSource(rc), filepath.Base(argv[0]), a.readTimeout)
	case errors.As(err, new(cannotRunError)):
		return "", fmt.Errorf("could not read the Jira API token %s: %s", tokenSource(rc), textSnippet(err.Error()))
	case err != nil:
		return "", tokenInvalid(rc, textSnippet(cmp.Or(headLine(string(stderr)), err.Error())))
	}
	secret := strings.TrimSpace(string(stdout))
	if secret == "" {
		return "", tokenInvalid(rc, empty)
	}
	return secret, nil
}

// keep keeps t in place of the token kept before, for ttl.
func (a *jiraAPI) keep(t *apiToken) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.kept != nil {
		a.kept.timer.Stop()
	}
	t.timer = time.AfterFunc(a.ttl, func() { a.drop(t) })
	a.kept = t
}

// drop forgets the token t, unless another one took its place.
func (a *jiraAPI) drop(t *apiToken) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if t != nil && a.kept == t {
		t.timer.Stop()
		a.kept = nil
	}
}

// post posts body, JSON, to path on jira_rest's site, signed in with its email and the token t, timeout
// at most, and returns the answer of a call that went through (2xx). A redirect is not followed, so
// that the token goes to the site alone. A 401 says the token is no good, and drops it, so that the
// next call reads the item again; a 403 says the token's account may not do what was asked, and
// keeps it.
func (a *jiraAPI) post(ctx context.Context, rc *jiraRESTConfig, t *apiToken, path string, body []byte) ([]byte, error) {
	name := postName(path)
	ctx, cancel := context.WithTimeout(ctx, a.timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://"+rc.Site+path, bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	req.SetBasicAuth(rc.Email, t.secret)
	req.Header.Set("Content-Type", restJSON)
	req.Header.Set("Accept", restJSON)
	client := &http.Client{Transport: a.transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil, fmt.Errorf("%s: timed out after %s", name, a.timeout)
		}
		var uerr *url.Error
		if errors.As(err, &uerr) {
			err = uerr.Err
		}
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	defer resp.Body.Close()
	answer, _ := io.ReadAll(io.LimitReader(resp.Body, maxRESTAnswer))
	switch {
	case resp.StatusCode == http.StatusUnauthorized:
		a.drop(t)
		return nil, tokenInvalid(rc, name+": "+restStatus(resp.Status, answer)+promptCut(rc, t))
	case resp.StatusCode == http.StatusForbidden:
		return nil, accountRefused(rc, name+": "+restStatus(resp.Status, answer))
	case resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices:
		return nil, fmt.Errorf("%s: %s", name, restStatus(resp.Status, answer))
	}
	return answer, nil
}

// postName names a POST to Jira's REST API in its errors, as in "POST /rest/agile/1.0/board/7/issue".
func postName(path string) string { return http.MethodPost + " " + path }

// restStatus words the status of a call Jira refused, with the message Jira gave with it, if any.
func restStatus(status string, answer []byte) string {
	if msg := restFailure(string(answer)); msg != "" {
		return status + ": " + textSnippet(msg)
	}
	return status
}

// tokenSource says where jira_rest's API token comes from, as its errors name it.
func tokenSource(rc *jiraRESTConfig) string {
	if rc.tokenCommand() != nil {
		return "that jira_rest.token_command prints"
	}
	return "in Keychain item " + rc.Keychain
}

// tokenInvalid is the error of a token jira_rest's Keychain item or token command does not give, or
// that Jira refuses.
func tokenInvalid(rc *jiraRESTConfig, why string) error {
	return fmt.Errorf("the Jira API token %s is missing or no longer valid: %s", tokenSource(rc), why)
}

// promptCut ends the error of a Keychain item's token Jira refuses that is securityPromptMax
// characters long: what security's prompt cut, likely, so that storing it the same way again cannot
// help. It names the token's length alone; "" for a token of another length, or a token command's.
func promptCut(rc *jiraRESTConfig, t *apiToken) string {
	if rc.tokenCommand() != nil || len(t.secret) != securityPromptMax {
		return ""
	}
	return fmt.Sprintf("; the token is %d characters long, as security's password prompt cuts what is pasted into it: store it again from the clipboard (README › Jira writes)", securityPromptMax)
}

// accountRefused is the error of a call Jira refused jira_rest's account (403): the token is good,
// its account may not move issues onto the board, which takes Jira's Schedule Issues permission.
func accountRefused(rc *jiraRESTConfig, why string) error {
	return fmt.Errorf("jira_rest's account %s may not move issues onto this board, which takes Jira's Schedule Issues permission in its project: %s", rc.Email, why)
}

// runArgv runs argv itself, not through a shell, and returns what it printed on its standard output
// and its standard error: in env from its HOME, a program named without a slash found on env's PATH
// (lookPathIn), or in this process's environment for a nil env. It runs in a process group of its own,
// which ctx's end kills whole, so that a child it leaves running cannot hold it past ctx's deadline; a
// program that exits 0 while such a child still holds its output is taken at its word a second later.
func runArgv(ctx context.Context, argv, env []string) ([]byte, []byte, error) {
	name := argv[0]
	if env != nil && !strings.ContainsRune(name, '/') {
		path, err := lookPathIn(name, envValue(env, "PATH"))
		if err != nil {
			return nil, nil, cannotRunError{err}
		}
		name = path
	}
	var stdout, stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, name, argv[1:]...)
	cmd.Args[0] = argv[0]
	if env != nil {
		cmd.Env, cmd.Dir = env, envValue(env, "HOME")
	}
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL); errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return nil
	}
	cmd.WaitDelay = time.Second
	err := cmd.Run()
	switch {
	case errors.Is(err, exec.ErrWaitDelay) && cmd.ProcessState != nil && cmd.ProcessState.Success():
		err = nil
	case err != nil && cmd.ProcessState == nil:
		err = cannotRunError{err}
	}
	return stdout.Bytes(), stderr.Bytes(), err
}

// cannotRunError is the error of a program runArgv could not start: one not found, or one that does
// not run.
type cannotRunError struct{ err error }

func (e cannotRunError) Error() string { return e.err.Error() }
func (e cannotRunError) Unwrap() error { return e.err }

// lookPathIn finds the program name in the absolute folders of the PATH list path, as exec.LookPath
// finds one in this process's PATH: the first regular file there that may be run.
func lookPathIn(name, path string) (string, error) {
	for _, dir := range filepath.SplitList(path) {
		if !filepath.IsAbs(dir) {
			continue
		}
		file := filepath.Join(dir, name)
		if fi, err := os.Stat(file); err == nil && fi.Mode().IsRegular() && fi.Mode().Perm()&0o111 != 0 {
			return file, nil
		}
	}
	return "", fmt.Errorf("%s is in no folder of the PATH Workbench runs programs with: give its full path, such as ~/bin/%s", name, name)
}

// twgTransition is a transition twg lists for an issue: twg's own shape, or REST's with the target
// status under to.
type twgTransition struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	ToName string `json:"toName"`
	To     *struct {
		Name string `json:"name"`
	} `json:"to"`
}

func (t twgTransition) target() string {
	if t.To != nil {
		return cmp.Or(t.ToName, t.To.Name)
	}
	return t.ToName
}

// toInProgress moves an issue whose status, as just read, is in the new category to the workflow's
// start status: it lists the issue's transitions (twg without --transition-id only lists them) and
// makes the one pickInProgress chooses.
func (j *jiraOps) toInProgress(ctx context.Context, key string, status *twgStatus) jiraStep {
	start := j.o.s.cfg.jiraWorkflow().start
	step := jiraStep{Status: status.name()}
	if status.category() != categoryNew {
		return step
	}
	raw, err := j.twgJSON(ctx, "jira", "workitem", "transition", "--id", key, "-o", "json")
	if err != nil {
		step.Error = err.Error()
		return step
	}
	list, err := parseTransitions(raw)
	if err != nil {
		step.Error = "twg jira workitem transition: " + err.Error()
		return step
	}
	t, ok := pickInProgress(list, start)
	if !ok {
		var names []string
		for _, t := range list {
			names = append(names, t.Name)
		}
		step.Error = fmt.Sprintf("no %s transition for %s; it offers %s", start, key, cmp.Or(strings.Join(names, ", "), "none"))
		return step
	}
	if _, err := j.twg(ctx, "jira", "workitem", "transition", "--id", key, "--transition-id", t.ID); err != nil {
		step.Error = err.Error()
		return step
	}
	step.Transitioned, step.Transition = true, t.Name
	return step
}

func parseTransitions(raw []byte) ([]twgTransition, error) {
	res, err := decodeLoose[struct {
		Data json.RawMessage `json:"data"`
	}](raw)
	if err != nil {
		return nil, fmt.Errorf("bad JSON: %w", err)
	}
	data := bytes.TrimSpace(res.Data)
	if len(data) > 0 && data[0] == '[' {
		return decodeLoose[[]twgTransition](data)
	}
	obj, err := decodeLoose[struct {
		Transitions []twgTransition `json:"transitions"`
	}](data)
	return obj.Transitions, err
}

// pickInProgress chooses the transition named as the start status, ignoring case, else the first
// whose name, then whose target status, says progress.
func pickInProgress(list []twgTransition, start string) (twgTransition, bool) {
	tests := []func(twgTransition) bool{
		func(t twgTransition) bool { return sameStatus(t.Name, start) },
		func(t twgTransition) bool { return strings.Contains(strings.ToLower(t.Name), "progress") },
		func(t twgTransition) bool { return strings.Contains(strings.ToLower(t.target()), "progress") },
	}
	return pickTransition(list, tests)
}

// pickTransition chooses the first transition with an id that passes the first of tests any passes.
func pickTransition(list []twgTransition, tests []func(twgTransition) bool) (twgTransition, bool) {
	for _, test := range tests {
		for _, t := range list {
			if t.ID != "" && test(t) {
				return t, true
			}
		}
	}
	return twgTransition{}, false
}

// ---- back to the To Do lane ----

// jiraBack is what taking its ticket back to the To Do lane would do to an issue, as Jira says it is
// now: its status and status category, and whether it moves back to a reopen status; error says why
// it was not read, or why it would not move back.
type jiraBack struct {
	Status   string `json:"status"`
	Category string `json:"category"`
	Moves    bool   `json:"moves"`
	Error    string `json:"error,omitempty"`
}

// openPreview reads what taking its ticket back to the To Do lane would do to an issue, changing
// nothing.
func (j *jiraOps) openPreview(ctx context.Context, key string) *jiraBack {
	issue, err := j.getIssue(ctx, key, openFields)
	if err != nil {
		return &jiraBack{Error: err.Error()}
	}
	moves, why := opensBack(key, issue.Status)
	return &jiraBack{Status: issue.Status.name(), Category: issue.Status.category(), Moves: moves, Error: why}
}

// opensBack says whether taking its ticket back to the To Do lane moves an issue of this status back
// to a reopen status: not one in the new category already, and never one done, which why says.
func opensBack(key string, status *twgStatus) (moves bool, why string) {
	switch status.category() {
	case categoryNew:
		return false, ""
	case categoryDone:
		return false, fmt.Sprintf("%s is %s in Jira; not moving it back", key, status.name())
	}
	return true, ""
}

// toOpen moves an issue back to the workflow's first reopen status it can reach, its ticket going
// back to the To Do lane (tickettodo.go), deciding from what Jira says of it now, and answers what it
// did as a step of the ticket routes: an issue in the new category is left as it is, and one done is
// not moved back, which fails the step; else it lists the issue's transitions and makes the one
// pickOpen chooses. The issue keeps its assignee and its place on its board. A workflow of no reopen
// status leaves every issue as it is. Without twg (errJiraOff) the step fails. A step that ran before
// finds the issue in the new category and leaves it.
func (j *jiraOps) toOpen(ctx context.Context, key string) cliStep {
	step := cliStep{Cmd: twgLine("jira", "workitem", "get", key, "--fields", openFields, "-o", "json")}
	failed := func(why string) cliStep {
		step.ExitCode, step.Output = 1, why
		return step
	}
	reopen := j.o.s.cfg.jiraWorkflow().reopen
	if len(reopen) == 0 {
		step.Cmd, step.Output = "", key+" is left as it is in Jira: jira_workflow.reopen_statuses names no status to move it back to"
		return step
	}
	issue, err := j.getIssue(ctx, key, openFields)
	if err != nil {
		return failed(err.Error())
	}
	switch moves, why := opensBack(key, issue.Status); {
	case why != "":
		return failed(why)
	case !moves:
		j.reopened(key, issue.Status.name())
		step.Output = fmt.Sprintf("%s is %s in Jira already; left as it is", key, issue.Status.name())
		return step
	}
	list := []string{"jira", "workitem", "transition", "--id", key, "-o", "json"}
	step.Cmd = twgLine(list...)
	raw, err := j.twgJSON(ctx, list...)
	if err != nil {
		return failed(err.Error())
	}
	transitions, err := parseTransitions(raw)
	if err != nil {
		return failed("twg jira workitem transition: " + err.Error())
	}
	t, ok := pickOpen(transitions, reopen)
	if !ok {
		var names []string
		for _, t := range transitions {
			names = append(names, t.Name)
		}
		return failed(fmt.Sprintf("no transition back to %s for %s; it offers %s", reopen[0], key, cmp.Or(strings.Join(names, ", "), "none")))
	}
	move := []string{"jira", "workitem", "transition", "--id", key, "--transition-id", t.ID}
	step.Cmd = twgLine(move...)
	if _, err := j.twg(ctx, move...); err != nil {
		return failed(err.Error())
	}
	target := cmp.Or(t.target(), reopen[0])
	j.reopened(key, target)
	step.Output = fmt.Sprintf("%s: %s → %s, by %s", key, issue.Status.name(), target, t.Name)
	return step
}

// reopened notes on the To Do lane fetched last that an issue is in status now, of the new category,
// as toOpen found or made it: once its ticket leaves the board the lane lists the issue so, not as it
// was then, until the lane is fetched again.
func (j *jiraOps) reopened(key, status string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.todo == nil {
		return
	}
	t := *j.todo
	t.Issues = slices.Clone(t.Issues)
	for i := range t.Issues {
		if t.Issues[i].Key == key {
			t.Issues[i].Status, t.Issues[i].Category = status, categoryNew
		}
	}
	j.todo = &t
}

// pickOpen chooses the transition back to one of the reopen statuses, in their order: for each, the
// one to that status, ignoring case, else the one so named; else the first whose name says open, to
// do or stop progress.
func pickOpen(list []twgTransition, reopen []string) (twgTransition, bool) {
	var tests []func(twgTransition) bool
	for _, status := range reopen {
		tests = append(tests, func(t twgTransition) bool { return sameStatus(t.target(), status) },
			func(t twgTransition) bool { return sameStatus(t.Name, status) })
	}
	says := func(s string) bool {
		s = strings.ToLower(s)
		return strings.Contains(s, "open") || strings.Contains(s, "to do") || strings.Contains(s, "stop progress")
	}
	return pickTransition(list, append(tests, func(t twgTransition) bool { return says(t.Name) }))
}

// twgLine shows a twg call the way the user would type it, as a step of the ticket routes shows it.
func twgLine(args ...string) string {
	parts := []string{"twg"}
	for _, a := range args {
		parts = append(parts, dashQuote(a))
	}
	return strings.Join(parts, " ")
}

// ---- the walks to the merged and the review status ----

// mergeStep is what moving a ticket to the merged lane did in Jira (toMergedStatus), or to the
// in-review lane (toReviewStatus): a step of the ticket routes, its command the twg call that failed,
// else the read it went by last, and the statuses its issue was in as Jira said them, before the
// first transition and after each one made.
type mergeStep struct {
	cliStep
	Statuses []string `json:"statuses"`
}

// toMergedStatus takes an issue to the workflow's merged status, its ticket moving to the merged
// lane, deciding from what Jira says of it now, and answers what it did as a step of the ticket
// routes. An issue in the merged status is left as it is, and so is one past it, done or in
// past_merged: it is never moved back. One on its way there, on the workflow's path, walks forward a
// transition at a time, the path's steps at most. Each step lists the issue's transitions, then reads
// the issue, and goes by the status read: Jira lists the transitions from wherever the issue is at
// that moment, so a status read before the list could be older than it, and a transition forward of
// that status could take the issue back from where it got to meanwhile. The step makes the transition
// pickToward chooses from the list, forward of the status read. An issue in a status off the path
// fails the step rather than being guessed at, and so does one Jira offers no way forward from, the
// step saying what it moved before; a step that has to move the issue fails too when its list did.
// Without twg (errJiraOff), or without a merged status, the step fails. The board shows the status
// read last (noteRead). POST /api/tickets/status runs it for a Jira ticket moved to merged, a refresh
// for the merged tickets Jira lags behind (jiraMerge), and Move Jira to the merged status for one
// merged ticket, each under the CLI lock.
func (j *jiraOps) toMergedStatus(ctx context.Context, key string) mergeStep {
	return j.walkFor(ctx, key, statusMerged)
}

// toReviewStatus takes an issue to the workflow's review status, its ticket moving to in-review, as
// toMergedStatus takes one to the merged status: an issue at the review status, or past it on the
// path, merged or past merged, is left as it is, and one short of it walks forward along the path,
// never back and never past the review status. Ready for review runs it once none of the ticket's open
// PRs is a draft (readyTicket), under the CLI lock.
func (j *jiraOps) toReviewStatus(ctx context.Context, key string) mergeStep {
	return j.walkFor(ctx, key, statusInReview)
}

// walkFor walks an issue to the goal the workflow gives a move of its ticket to status (walkGoal); a
// workflow that gives it none fails the step.
func (j *jiraOps) walkFor(ctx context.Context, key, status string) mergeStep {
	goal, ok := j.o.s.cfg.jiraWorkflow().walkGoal(status)
	if !ok {
		why := fmt.Sprintf("Jira follows no move to %s: jira_workflow names no status for it", status)
		return mergeStep{cliStep: cliStep{ExitCode: 1, Output: why}, Statuses: []string{}}
	}
	return j.walkTo(ctx, key, goal)
}

// jiraGoal is a status of the workflow's path that a walk takes an issue forward to (walkTo): its
// name, and the statuses it leaves as they are, the goal and those past it.
type jiraGoal struct {
	name    string
	reached func(name, category string) bool
}

// walkGoal is the goal a move of a ticket to status walks its issue to (walkTo): for merged, the merged
// status, reached there or past it (inStep); for in-review, the review status, reached there, further
// along the path, or merged or past it; false for a status the workflow names no goal for.
func (w workflow) walkGoal(status string) (jiraGoal, bool) {
	switch {
	case status == statusMerged && w.merged != "":
		return jiraGoal{w.merged, w.inStep}, true
	case status == statusInReview && w.review != "":
		return jiraGoal{w.review, func(name, category string) bool {
			return w.pathPlace(name) >= w.pathPlace(w.review) || w.inStep(name, category)
		}}, true
	}
	return jiraGoal{}, false
}

// walkTo takes an issue forward to goal along the workflow's path as toMergedStatus says, a
// transition at a time.
func (j *jiraOps) walkTo(ctx context.Context, key string, goal jiraGoal) mergeStep {
	w := j.o.s.cfg.jiraWorkflow()
	list := []string{"jira", "workitem", "transition", "--id", key, "-o", "json"}
	read := []string{"jira", "workitem", "get", key, "--fields", mergeFields, "-o", "json"}
	step := mergeStep{Statuses: []string{}}
	failed := func(call []string, why string) mergeStep {
		if len(step.Statuses) > 1 {
			why = "moved it to " + andList(step.Statuses[1:]) + "; then " + why
		}
		step.Cmd, step.ExitCode, step.Output = twgLine(call...), 1, why
		return step
	}
	var last twgTransition // the transition made last
	for made := 0; ; made++ {
		raw, listErr := j.twgJSON(ctx, list...)
		issue, err := j.getIssue(ctx, key, mergeFields)
		switch {
		case err != nil && made > 0:
			return failed(read, fmt.Sprintf("its %s transition went through, but reading it again failed: %v", last.Name, err))
		case err != nil:
			return failed(read, err.Error())
		}
		status := issue.Status
		step.Cmd = twgLine(read...)
		step.Statuses = append(step.Statuses, status.name())
		j.noteRead(key, status)
		done := goal.reached(status.name(), status.category())
		switch {
		case done && made > 0:
			step.Output = key + ": " + strings.Join(step.Statuses, " → ")
			return step
		case sameStatus(status.name(), goal.name):
			step.Output = fmt.Sprintf("%s is %s in Jira already; left as it is", key, status.name())
			return step
		case done:
			step.Output = fmt.Sprintf("%s is %s in Jira, past %s; left as it is", key, status.name(), goal.name)
			return step
		case w.pathPlace(status.name()) < 0:
			return failed(read, fmt.Sprintf("%s is %s in Jira, not on the way to %s", key, status.name(), goal.name))
		case made == w.maxSteps():
			return failed(read, fmt.Sprintf("it is still %s, short of %s after %d transitions", status.name(), goal.name, made))
		case listErr != nil:
			return failed(list, listErr.Error())
		}
		transitions, err := parseTransitions(raw)
		if err != nil {
			return failed(list, "twg jira workitem transition: "+err.Error())
		}
		t, ok := pickToward(w, transitions, status.name(), goal.name)
		if !ok {
			var names []string
			for _, t := range transitions {
				names = append(names, t.Name)
			}
			return failed(list, fmt.Sprintf("no transition toward %s from %s (it offers %s)", goal.name, status.name(), cmp.Or(strings.Join(names, ", "), "none")))
		}
		move := []string{"jira", "workitem", "transition", "--id", key, "--transition-id", t.ID}
		if _, err := j.twg(ctx, move...); err != nil {
			return failed(move, err.Error())
		}
		last = t
	}
}

// pickToward chooses the transition that takes an issue in status from toward goal, a status of the
// workflow's path: the one to goal, else the one to the status furthest along the path past from and
// short of goal; none from a status off the path. It never goes back, nor past goal, nor off the path,
// as Won't Do is. A transition goes to its target, else, where Jira names none, to its name.
func pickToward(w workflow, list []twgTransition, from, goal string) (twgTransition, bool) {
	furthest, last := w.pathPlace(from), w.pathPlace(goal)
	if furthest < 0 {
		return twgTransition{}, false
	}
	if t, ok := pickTransition(list, []func(twgTransition) bool{func(t twgTransition) bool { return sameStatus(t.leadsTo(), goal) }}); ok {
		return t, true
	}
	var best twgTransition
	for _, t := range list {
		if at := w.pathPlace(t.leadsTo()); t.ID != "" && at > furthest && at <= last {
			best, furthest = t, at
		}
	}
	return best, best.ID != ""
}

// leadsTo is the status a transition takes an issue to: its target, else its name.
func (t twgTransition) leadsTo() string { return cmp.Or(t.target(), t.Name) }

// sameStatus reports whether two names name the same Jira status: ignoring case, and the spaces
// around them.
func sameStatus(a, b string) bool {
	return strings.EqualFold(strings.TrimSpace(a), strings.TrimSpace(b))
}

// issueRead is an issue's status as a move of its ticket read it in Jira, and when.
type issueRead struct {
	at               time.Time
	status, category string
}

// noteRead keeps an issue's status as a move of its ticket just read it in Jira, which the board
// shows on the ticket (withReads) until the ledger reads Jira again: the ticket tool's board --refresh
// does only every so often. A read that names no status tells the board nothing.
func (j *jiraOps) noteRead(key string, status *twgStatus) {
	if status.name() == "" {
		return
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	j.reads[key] = issueRead{at: j.now(), status: status.name(), category: status.category()}
}

// setJira puts on the ledger's tickets the Jira status a move of theirs read since the ledger did
// (withReads), for the dashboard.
func (o *ticketOps) setJira(ledger []ledgerTicket) { o.jira.withReads(ledger) }

// withReads sets the Jira state of the ledger's tickets whose issue a move read in Jira (noteRead)
// after the ledger last read it (jira_sync.checked) to what the move read, and forgets the reads of
// the tickets whose Jira state the ledger read since, or that left it. Each ticket of ledger gets a
// Jira state of its own, the ledger's cache keeping its own.
func (j *jiraOps) withReads(ledger []ledgerTicket) {
	j.mu.Lock()
	defer j.mu.Unlock()
	kept := map[string]issueRead{}
	for i := range ledger {
		if read, ok := j.reads[ledger[i].Key]; ok && read.setOn(&ledger[i]) {
			kept[ledger[i].Key] = read
		}
	}
	j.reads = kept
}

// withRead is a ticket with the Jira state a move of it read in Jira (noteRead) after the ledger last
// read it, as withReads sets it, for a route that goes by the status the board shows; it forgets no
// read.
func (j *jiraOps) withRead(t ledgerTicket) ledgerTicket {
	j.mu.Lock()
	defer j.mu.Unlock()
	if read, ok := j.reads[t.Key]; ok {
		read.setOn(&t)
	}
	return t
}

// setOn sets the Jira state of t to what the move read, when the ledger last read the issue before
// it, reporting whether it did.
func (r issueRead) setOn(t *ledgerTicket) bool {
	if t.JiraSync != nil && !parseRFC3339(t.JiraSync.Checked).Before(r.at) {
		return false
	}
	sync := jiraSync{}
	if t.JiraSync != nil {
		sync = *t.JiraSync
	}
	sync.Status, sync.Category, sync.Checked = r.status, r.category, rfc3339(r.at)
	t.JiraSync = &sync
	return true
}

// ---- issue details ----

// jiraIssue is an issue as the ticket drawer shows it.
type jiraIssue struct {
	Key         string        `json:"key"`
	URL         string        `json:"url"`
	Summary     string        `json:"summary"`
	Status      string        `json:"status"`
	Category    string        `json:"category"`
	Type        string        `json:"type"`
	Priority    string        `json:"priority"`
	Assignee    string        `json:"assignee"`
	Mine        *bool         `json:"mine"` // assigned to you; null when your account, or its assignee's, is unknown
	Reporter    string        `json:"reporter"`
	Labels      []string      `json:"labels"`
	Parent      *jiraRef      `json:"parent"`
	Links       []jiraLink    `json:"links"`
	Created     string        `json:"created"`
	Updated     string        `json:"updated"`
	Description string        `json:"description"` // Markdown
	Comments    []jiraComment `json:"comments"`
}

type jiraRef struct {
	Key     string `json:"key"`
	Summary string `json:"summary"`
	Status  string `json:"status"`
}

type jiraLink struct {
	Type      string `json:"type"`      // how this issue relates to the other, e.g. "is blocked by"
	Direction string `json:"direction"` // inward or outward
	Key       string `json:"key"`
	Summary   string `json:"summary"`
	Status    string `json:"status"`
}

type jiraComment struct {
	Author  string `json:"author"`
	Created string `json:"created"`
	Body    string `json:"body"` // Markdown
}

// handleIssue is GET /api/jira/issue?key=KEY, fetched again once issueTTL passed, mine saying
// whether its assignee is you (mineOf).
func (j *jiraOps) handleIssue(w http.ResponseWriter, r *http.Request) {
	key, ok := parseJiraKey(r.FormValue("key"))
	if !ok {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("not a Jira key: %q", r.FormValue("key")))
		return
	}
	issue, err := j.issue(r.Context(), key)
	if err != nil {
		httpErr(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, issue)
}

func (j *jiraOps) issue(ctx context.Context, key string) (*jiraIssue, error) {
	now := j.now()
	j.mu.Lock()
	if c, ok := j.issues[key]; ok && now.Sub(c.at) < issueTTL && !now.Before(c.at) {
		j.mu.Unlock()
		return c.issue, nil
	}
	j.mu.Unlock()
	found, err := j.getIssue(ctx, key, issueFields, "--comments")
	if err != nil {
		return nil, err
	}
	issue := issueView(found, key)
	assignee := found.Assignee.account()
	issue.Mine = mineOf(found.Assignee.name(), assignee, j.accountFor(ctx, assignee))
	j.mu.Lock()
	defer j.mu.Unlock()
	for k, c := range j.issues {
		if now.Sub(c.at) >= issueTTL {
			delete(j.issues, k)
		}
	}
	j.issues[key] = cachedIssue{at: now, issue: issue}
	return issue, nil
}

// forget drops an issue from the cache, and the searches that found it, after a start or Assign to
// me changed it.
func (j *jiraOps) forget(key string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	delete(j.issues, key)
	maps.DeleteFunc(j.searches, func(_ string, c cachedSearch) bool {
		return slices.ContainsFunc(c.hits, func(h jiraHit) bool { return h.Key == key })
	})
}

// getIssue fetches one issue with the given fields.
func (j *jiraOps) getIssue(ctx context.Context, key, fields string, more ...string) (twgIssue, error) {
	args := append([]string{"jira", "workitem", "get", key, "--fields", fields}, more...)
	raw, err := j.twgJSON(ctx, append(args, "-o", "json")...)
	if err != nil {
		return twgIssue{}, err
	}
	found, err := twgIssues(raw)
	if err != nil {
		return twgIssue{}, fmt.Errorf("twg jira workitem get: %w", err)
	}
	for _, i := range found {
		if strings.EqualFold(i.Key, key) {
			return i, nil
		}
	}
	if len(found) == 1 && found[0].Key != "" { // moved to another project, under a new key
		return found[0], nil
	}
	return twgIssue{}, fmt.Errorf("twg jira workitem get: %s is not in the result", key)
}

// issueView turns twg's issue into the drawer's.
func issueView(i twgIssue, key string) *jiraIssue {
	v := &jiraIssue{Key: cmp.Or(i.Key, key), URL: issueURL(i), Summary: i.Summary, Status: i.Status.name(),
		Category: i.Status.category(), Type: i.IssueType.name(), Priority: i.Priority.name(), Assignee: i.Assignee.name(),
		Reporter: i.Reporter.name(), Labels: slices.DeleteFunc(slices.Clone(i.Labels), func(s string) bool { return s == "" }),
		Parent: i.Parent.ref(), Links: []jiraLink{}, Created: jiraTime(i.Created), Updated: jiraTime(i.Updated),
		Description: adfMarkdown(i.Description), Comments: []jiraComment{}}
	if v.Labels == nil {
		v.Labels = []string{}
	}
	for _, l := range i.IssueLinks {
		if link, ok := linkView(l); ok {
			v.Links = append(v.Links, link)
		}
	}
	comments := i.Comments
	if comments == nil && i.Comment != nil {
		comments = i.Comment.Comments
	}
	for _, c := range comments {
		v.Comments = append(v.Comments, jiraComment{Author: cmp.Or(c.Author.name(), "Unknown"), Created: jiraTime(c.Created),
			Body: adfMarkdown(c.Body)})
	}
	return v
}

// linkView is a link from the issue's side: "blocks" for an outward link, "is blocked by" for an
// inward one.
func linkView(l twgLink) (jiraLink, bool) {
	var name, inward, outward string
	if l.Type != nil {
		name, inward, outward = l.Type.Name, l.Type.Inward, l.Type.Outward
	}
	link, other := jiraLink{Direction: "outward", Type: cmp.Or(outward, name)}, l.OutwardIssue
	if other == nil {
		link, other = jiraLink{Direction: "inward", Type: cmp.Or(inward, name)}, l.InwardIssue
	}
	ref := other.ref()
	if ref == nil {
		return jiraLink{}, false
	}
	link.Key, link.Summary, link.Status = ref.Key, ref.Summary, ref.Status
	return link, true
}

// ---- search ----

// jiraSearchQuery is what a search of Jira from the Board looks for: an issue by its key, or the
// issues whose text has some words.
type jiraSearchQuery struct {
	key  string // a Jira key, in upper case
	text string // the words, their white space collapsed
}

// String is the query as asked: the key, or the words.
func (q jiraSearchQuery) String() string { return cmp.Or(q.key, q.text) }

// cacheKey names the query's answer among those kept: the same words in another case are the same
// query, as Jira's text search ignores case.
func (q jiraSearchQuery) cacheKey() string {
	if q.key != "" {
		return "key " + q.key
	}
	return "text " + strings.ToLower(q.text)
}

// jiraHit is an issue a search found, as GET /api/jira/search answers it.
type jiraHit struct {
	Key       string `json:"key"`
	Summary   string `json:"summary"`
	Status    string `json:"status"`
	Category  string `json:"category"`
	Type      string `json:"type"`
	Assignee  string `json:"assignee"` // the display name; "" when unassigned
	Mine      *bool  `json:"mine"`     // assigned to you (mineOf); null when that cannot be told
	URL       string `json:"url"`
	OnBoard   bool   `json:"onBoard"`   // the ledger has it
	Trackable bool   `json:"trackable"` // Track on board takes it (trackableIssue), unless the ledger has it

	account string // the assignee's account ID
}

// jiraSearch is GET /api/jira/search's answer: the query as asked, and the issues it found.
type jiraSearch struct {
	Query  string    `json:"query"`
	Issues []jiraHit `json:"issues"`
}

// cachedSearch is a search's answer as found, before marked.
type cachedSearch struct {
	at   time.Time
	hits []jiraHit
}

// searchRun is a search on its way through twg: done closes once hits or err holds what it found,
// which the same search asked meanwhile waits for rather than running twg again.
type searchRun struct {
	done chan struct{}
	hits []jiraHit
	err  error
}

// handleSearch is GET /api/jira/search?q=…, the Board's search of Jira for a query no card matches
// (parseSearch): a Jira key, or a link to an issue, finds that issue wherever it is, else, as for
// utf-8, the issues whose text has the key; other words find the issues whose text has them, held to
// searchScope; the latest updated first, searchLimit at most (searchJQL). It answers {query, issues:
// [{key, summary, status, category, type, assignee, mine, url, onBoard, trackable}]}, an answer kept
// searchTTL for the same query, mine and onBoard as of each request: 400 for nothing to search for
// or words of more than maxSearchQuery characters, 503 where this server may not run twg, 502 with
// twg's error.
func (j *jiraOps) handleSearch(w http.ResponseWriter, r *http.Request) {
	q, err := parseSearch(r.FormValue("q"))
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	if !j.enabled() {
		httpErr(w, http.StatusServiceUnavailable, errJiraOff)
		return
	}
	hits, err := j.search(r.Context(), q)
	if err != nil {
		httpErr(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, jiraSearch{Query: q.String(), Issues: hits})
}

// parseSearch reads a search's query: its control characters and runs of white space one space, a
// Jira key or a link to an issue taken for that key (parseJiraKey), however long the link, anything
// else for its words. Nothing, or words of more than maxSearchQuery runes, is an error.
func parseSearch(raw string) (jiraSearchQuery, error) {
	spaced := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, raw)
	s := strings.Join(strings.Fields(spaced), " ")
	if key, ok := parseJiraKey(s); ok {
		return jiraSearchQuery{key: key}, nil
	}
	switch n := utf8.RuneCountInString(s); {
	case n == 0:
		return jiraSearchQuery{}, errors.New("nothing to search for")
	case n > maxSearchQuery:
		return jiraSearchQuery{}, fmt.Errorf("a search takes %d characters at most", maxSearchQuery)
	}
	return jiraSearchQuery{text: s}, nil
}

// jqlQuoter escapes text for a quoted JQL string.
var jqlQuoter = strings.NewReplacer(`\`, `\\`, `"`, `\"`)

// jqlString is s as a quoted JQL string.
func jqlString(s string) string { return `"` + jqlQuoter.Replace(s) + `"` }

// searchJQL is the JQL of a search by words: the issues whose text has them, quoted, held to the
// projects (JQL values; none for every project); the latest updated first.
func searchJQL(text string, projects []string) string {
	jql := "text ~ " + jqlString(text)
	if len(projects) > 0 {
		jql = "project in (" + strings.Join(projects, ", ") + ") AND " + jql
	}
	return jql + searchOrder
}

// search finds a query's issues: as found less than searchTTL ago, else as the same search on its
// way finds them, else through twg now, kept unless the search failed; marked as of now either way.
// A search that runs goes on when the client that asked for it leaves, for those that joined it.
func (j *jiraOps) search(ctx context.Context, q jiraSearchQuery) ([]jiraHit, error) {
	name := q.cacheKey()
	j.mu.Lock()
	now := j.now()
	if c, ok := j.searches[name]; ok && now.Sub(c.at) < searchTTL && !now.Before(c.at) {
		j.mu.Unlock()
		return j.marked(ctx, c.hits), nil
	}
	run, joined := j.running[name]
	if !joined {
		run = &searchRun{done: make(chan struct{})}
		j.running[name] = run
	}
	j.mu.Unlock()
	if !joined {
		run.hits, run.err = j.searchJira(context.WithoutCancel(ctx), q)
		j.mu.Lock()
		delete(j.running, name)
		if run.err == nil {
			maps.DeleteFunc(j.searches, func(_ string, old cachedSearch) bool { return now.Sub(old.at) >= searchTTL })
			j.searches[name] = cachedSearch{at: now, hits: run.hits}
		}
		j.mu.Unlock()
		close(run.done)
	}
	select {
	case <-run.done:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if run.err != nil {
		return nil, run.err
	}
	return j.marked(ctx, run.hits), nil
}

// searchJira runs a search through twg: a key's issue, read as the drawer reads one, or when Jira has
// no such issue that you can see, the issues whose text has the key, as utf-8 is no key but words;
// else the issues whose text has the words (searchText).
func (j *jiraOps) searchJira(ctx context.Context, q jiraSearchQuery) ([]jiraHit, error) {
	if q.key == "" {
		return j.searchText(ctx, q.text)
	}
	i, err := j.getIssue(ctx, q.key, searchFields)
	switch {
	case err == nil:
		return []jiraHit{hitOf(i, j.o.s.cfg.jiraWorkflow())}, nil
	case strings.Contains(err.Error(), jiraNoIssue):
		return j.searchText(ctx, q.key)
	}
	return nil, err
}

// jqlRefusedProjectRe finds where Jira refuses a query for a project it does not have, or that you
// may not see, as it says of a project archived, deleted or no longer yours to browse.
var jqlRefusedProjectRe = regexp.MustCompile(`does not exist for the field 'project'`)

// searchText searches through twg for the issues whose text has the words, held to searchScope:
// searchLimit issues at most, those with a Jira key. Held to the projects of the issues Jira
// answered for the board, a query Jira refuses for one of them, gone since, runs again for every
// project.
func (j *jiraOps) searchText(ctx context.Context, text string) ([]jiraHit, error) {
	projects, boards := j.searchScope()
	raw, err := j.query(ctx, searchJQL(text, projects), searchFields, searchLimit)
	if err != nil && boards && jqlRefusedProjectRe.MatchString(err.Error()) {
		raw, err = j.query(ctx, searchJQL(text, nil), searchFields, searchLimit)
	}
	if err != nil {
		return nil, err
	}
	found, err := twgIssues(raw)
	if err != nil {
		return nil, fmt.Errorf("twg jira workitem query: %w", err)
	}
	hits, w := []jiraHit{}, j.o.s.cfg.jiraWorkflow()
	for _, i := range found {
		if jiraKeyRe.MatchString(i.Key) && len(hits) < searchLimit {
			hits = append(hits, hitOf(i, w))
		}
	}
	return hits, nil
}

// hitOf is an issue twg found, as a search answers it before marked, by the workflow w.
func hitOf(i twgIssue, w workflow) jiraHit {
	return jiraHit{Key: i.Key, Summary: i.Summary, Status: i.Status.name(), Category: i.Status.category(), Type: i.IssueType.name(),
		Assignee: i.Assignee.name(), URL: issueURL(i), Trackable: trackableIssue(i, w), account: i.Assignee.account()}
}

// trackableIssue reports whether POST /api/tickets/track takes an issue the ledger lacks, as Track on
// board offers it: one Jira has in progress, neither in the workflow's merged status, merged and
// waiting for a release, nor an epic.
func trackableIssue(i twgIssue, w workflow) bool {
	return i.Status.category() == categoryInProgress && !w.isMerged(i.Status.name()) && !i.IssueType.epic()
}

// marked is a search's issues as of now: each yours when you are its assignee (mineOf), and on the
// board when the ledger has it.
func (j *jiraOps) marked(ctx context.Context, hits []jiraHit) []jiraHit {
	var l ledger
	onBoard := map[string]bool{}
	for _, t := range l.read(j.o.s.cfg.ticketsDir()) {
		onBoard[t.Key] = true
	}
	accounts := make([]string, 0, len(hits))
	for _, h := range hits {
		accounts = append(accounts, h.account)
	}
	me := j.accountFor(ctx, accounts...)
	out := slices.Clone(hits)
	for i := range out {
		out[i].Mine = mineOf(out[i].Assignee, out[i].account, me)
		out[i].OnBoard = onBoard[out[i].Key]
	}
	return out
}

// searchScope is the projects a search by words is held to, as JQL values: those jira_todo_jql holds
// the To Do lane to (todoProjects), else those of the issues Jira answered for the board
// (boardProjects), which boards says; none searches every project.
func (j *jiraOps) searchScope() (projects []string, boards bool) {
	if projects = todoProjects(j.o.s.cfg.jiraTodoJQL()); len(projects) > 0 {
		return projects, false
	}
	projects = j.boardProjects()
	return projects, len(projects) > 0
}

// boardProjects are the projects of the issues Jira answered for the board, by key, each quoted, as
// a project key such as IS is a word of JQL too: those of the To Do lane and of the hierarchy read
// with it, the tickets' places, the epics and their children. A ledger key Jira never answered for,
// mistyped or of a project gone, has no say.
func (j *jiraOps) boardProjects() []string {
	var keys []string
	j.mu.Lock()
	if j.todo != nil {
		for _, i := range j.todo.Issues {
			keys = append(keys, i.Key)
		}
	}
	if j.tree != nil {
		keys = slices.AppendSeq(slices.AppendSeq(keys, maps.Keys(j.tree.Nodes)), maps.Keys(j.tree.Epics))
		for _, e := range j.tree.Epics {
			for _, c := range e.Children {
				keys = append(keys, c.Key)
			}
		}
	}
	j.mu.Unlock()
	projects := map[string]bool{}
	for _, key := range keys {
		if jiraKeyRe.MatchString(key) {
			project, _ := splitKey(key)
			projects[jqlString(project)] = true
		}
	}
	return slices.Sorted(maps.Keys(projects))
}

var (
	// jqlQuotedRe matches a quoted string of JQL, its escapes and all.
	jqlQuotedRe = regexp.MustCompile(`"(?:[^"\\]|\\.)*"`)
	// jqlOrderByRe finds where the ORDER BY of a JQL query starts.
	jqlOrderByRe = regexp.MustCompile(`(?i)\border\s+by\b`)
	// jqlOrRe finds an OR, beside which a clause holds for some of the issues only.
	jqlOrRe = regexp.MustCompile(`(?i)\bor\b|\|\|`)
	// jqlProjectRe finds a project clause, project = X or project in (X, Y), in a query whose quoted
	// strings are masked (maskQuoted): its value is the first submatch.
	jqlProjectRe = regexp.MustCompile(`(?i)\bproject\s*(?:=|\bin\b)\s*(\([^)]*\)|"[^"]*"|[^\s()"]+)`)
	// jqlNegatedRe finds a NOT, or a !, that ends what comes before a clause.
	jqlNegatedRe = regexp.MustCompile(`(?i)(?:\bnot|!)[\s(]*$`)
	// jqlFuncRe finds the parenthesis of a function call right after a value, as in
	// projectsWhereUserHasPermission("Browse").
	jqlFuncRe = regexp.MustCompile(`^\s*\(`)
	// jqlNameRe matches a project's key, name or ID as JQL takes it bare.
	jqlNameRe = regexp.MustCompile(`^[A-Za-z0-9_]+$`)
)

// todoProjects are the projects the To Do lane's query (jira_todo_jql) holds its issues to, as its
// project clause names them, project = X or project in (X, Y): each a key, a name or an ID, bare or
// quoted as the query has it. None when it has no such clause, more than one, a clause whose value is a
// function, a NOT before it, or an OR anywhere, beside which the clause holds for some issues only.
func todoProjects(jql string) []string {
	masked := maskQuoted(jql)
	if at := jqlOrderByRe.FindStringIndex(masked); at != nil {
		jql, masked = jql[:at[0]], masked[:at[0]]
	}
	clauses := jqlProjectRe.FindAllStringSubmatchIndex(masked, -1)
	if len(clauses) != 1 || jqlOrRe.MatchString(masked) {
		return nil
	}
	start, from, to := clauses[0][0], clauses[0][2], clauses[0][3]
	if jqlNegatedRe.MatchString(masked[:start]) || jqlFuncRe.MatchString(masked[to:]) {
		return nil
	}
	return projectValues(jql[from:to], masked[from:to])
}

// maskQuoted is JQL with what its quoted strings hold blanked out, byte for byte, so that no word in
// them reads as JQL while every index still points where it did.
func maskQuoted(jql string) string {
	return jqlQuotedRe.ReplaceAllStringFunc(jql, func(q string) string { return `"` + strings.Repeat("x", len(q)-2) + `"` })
}

// projectValues reads a project clause's value, as written (value) and masked (maskQuoted): one, or
// a list in parentheses, each a bare name (jqlNameRe) or a quoted string that is not empty; nil when
// one is neither.
func projectValues(value, masked string) []string {
	if strings.HasPrefix(masked, "(") {
		value, masked = value[1:len(value)-1], masked[1:len(masked)-1]
	}
	var out []string
	for {
		end := strings.IndexByte(masked, ',')
		if end < 0 {
			end = len(masked)
		}
		v := strings.TrimSpace(value[:end])
		if !jqlNameRe.MatchString(v) && (len(v) <= len(`""`) || jqlQuotedRe.FindString(v) != v) {
			return nil
		}
		out = append(out, v)
		if end == len(masked) {
			return out
		}
		value, masked = value[end+1:], masked[end+1:]
	}
}

// ---- docs ----

// ticketDoc is a Markdown file of a ticket's docs folders (ticketDocDirs).
type ticketDoc struct {
	Name      string `json:"name"`
	Path      string `json:"path"` // in its space's docs folder, or in docs_dir
	Markdown  string `json:"markdown"`
	Modified  string `json:"modified"`
	Truncated bool   `json:"truncated,omitempty"` // only the first maxTicketDoc bytes are in markdown
	Round     int    `json:"round,omitempty"`     // a review feedback or approval file's round

	mtime time.Time
}

// ticketDocs are a ticket's files in its docs folders, its space's and docs_dir, a name of both
// as the space has it: its review hand-off, <KEY>-review.md, a no-ticket item's brief,
// <key>-brief.md, the review feedback of each round, <KEY>-feedback-<N>.md, and the approval of a
// round that wrote one, <KEY>-approval-<N>.md, the latest round first, the report of each QA run,
// <KEY>-qa-<N>.md, the latest run first, and its plans, the other <KEY>-*.md, newest first.
type ticketDocs struct {
	Handoff  *ticketDoc  `json:"handoff"`
	Brief    *ticketDoc  `json:"brief"` // null but for an nt- key with a brief
	Feedback []ticketDoc `json:"feedback"`
	QA       []ticketDoc `json:"qa"`
	Plans    []ticketDoc `json:"plans"`
}

// qaInfix names a QA run's report, <KEY>-qa-<N>.md, which a ticket's session writes.
const qaInfix = "-qa-"

// The roles of a ticket's files in its docs folders (docRole).
const (
	docHandoff  = "handoff"
	docBrief    = "brief"
	docFeedback = "feedback"
	docApproval = "approval"
	docQA       = "qa"
	docPlan     = "plan"
)

// docRole classifies a file of a docs folder as key's: its review hand-off, a no-ticket item's brief,
// a round's feedback or approval file or a QA run's report, with its round or run, or else a plan,
// any other <key>-*.md. A file of another key is none of key's, "": that of a longer key among them,
// which starts with key- too (nt-fix-login-brief.md is nt-fix-login's, not a plan of nt-fix).
func docRole(name, key string, longer []string) (role string, round int) {
	if !strings.HasPrefix(name, key+"-") || !strings.HasSuffix(name, ".md") ||
		slices.ContainsFunc(longer, func(k string) bool { return strings.HasPrefix(name, k+"-") }) {
		return "", 0
	}
	switch {
	case name == key+"-review.md":
		return docHandoff, 0
	case isNoTicketKey(key) && name == briefName(key):
		return docBrief, 0
	}
	if n := feedbackRound(name, key); n > 0 {
		return docFeedback, n
	}
	if n := approvalRound(name, key); n > 0 {
		return docApproval, n
	}
	if n := qaRound(name, key); n > 0 {
		return docQA, n
	}
	return docPlan, 0
}

// qaRound is the run of a QA report of key, <key>-qa-<N>.md, its N read as feedbackRound reads a
// feedback file's; 0 for any other name.
func qaRound(name, key string) int {
	if n, ok := strings.CutPrefix(name, key+qaInfix); ok {
		return feedbackRound(key+feedbackInfix+n, key)
	}
	return 0
}

// handleDocs is GET /api/tickets/docs?key=KEY.
func (j *jiraOps) handleDocs(w http.ResponseWriter, r *http.Request) {
	key := r.FormValue("key")
	if !ticketKeyRe.MatchString(key) {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key))
		return
	}
	cfg := j.o.s.cfg
	writeJSON(w, readTicketDocs(ticketDocDirs(cfg, key), key, longerKeys(key, cfg.docsDir(), cfg.ticketsDir(), cfg.spacesDir())))
}

// readTicketDocs reads key's files in dirs, a name of several folders the first's (docEntries; see
// docRole), leaving out those of the longer keys.
func readTicketDocs(dirs []string, key string, longer []string) ticketDocs {
	out := ticketDocs{Feedback: []ticketDoc{}, QA: []ticketDoc{}, Plans: []ticketDoc{}}
	for _, e := range docEntries(dirs) {
		role, round := docRole(e.Name(), key, longer)
		if role == "" {
			continue
		}
		doc, err := readTicketDoc(e.path())
		doc.Round = round
		switch {
		case err != nil:
		case role == docHandoff:
			out.Handoff = &doc
		case role == docBrief:
			out.Brief = &doc
		case role == docFeedback || role == docApproval:
			out.Feedback = append(out.Feedback, doc)
		case role == docQA:
			out.QA = append(out.QA, doc)
		default:
			out.Plans = append(out.Plans, doc)
		}
	}
	byRound := func(a, b ticketDoc) int { return cmp.Compare(b.Round, a.Round) }
	slices.SortStableFunc(out.Feedback, byRound)
	slices.SortStableFunc(out.QA, byRound)
	slices.SortStableFunc(out.Plans, func(a, b ticketDoc) int {
		return cmp.Or(b.mtime.Compare(a.mtime), strings.Compare(a.Name, b.Name))
	})
	out.Feedback = out.Feedback[:min(len(out.Feedback), maxTicketDocs)]
	out.QA = out.QA[:min(len(out.QA), maxTicketDocs)]
	out.Plans = out.Plans[:min(len(out.Plans), maxTicketDocs)]
	return out
}

// feedbackRound is the round of a review feedback file of key, <key>-feedback-<N>.md; 0 for any
// other name.
func feedbackRound(name, key string) int {
	n, ok := strings.CutPrefix(strings.TrimSuffix(name, ".md"), key+feedbackInfix)
	if !ok || n == "" || len(n) > 6 || strings.Trim(n, "0123456789") != "" || n[0] == '0' {
		return 0
	}
	round, _ := strconv.Atoi(n)
	return round
}

// readTicketDoc reads up to maxTicketDoc bytes of a file, cut at a character boundary.
func readTicketDoc(path string) (ticketDoc, error) {
	f, err := os.Open(path)
	if err != nil {
		return ticketDoc{}, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		return ticketDoc{}, errors.New("not a regular file")
	}
	data, err := io.ReadAll(io.LimitReader(f, maxTicketDoc+1))
	if err != nil {
		return ticketDoc{}, err
	}
	doc := ticketDoc{Name: filepath.Base(path), Path: path, Modified: fi.ModTime().UTC().Format(time.RFC3339Nano), mtime: fi.ModTime()}
	if len(data) > maxTicketDoc {
		cut := maxTicketDoc
		for cut > 0 && !utf8.RuneStart(data[cut]) {
			cut--
		}
		data, doc.Truncated = data[:cut], true
	}
	doc.Markdown = strings.ToValidUTF8(string(data), "�")
	return doc, nil
}

// ---- the Plan tab ----

// planFile is a file of a ticket's docs folders the Plan tab shows: one of its plans, or a no-ticket
// item's brief. Path is where the editor opens it.
type planFile struct {
	Name     string `json:"name"`
	Path     string `json:"path"`
	Modified string `json:"modified"`
	Size     int64  `json:"size"`
	Brief    bool   `json:"brief,omitempty"`

	mtime time.Time
}

// planText is a plan read whole, as it is when read; none of its Markdown when it is larger than
// maxPlanDoc (tooLarge).
type planText struct {
	planFile
	Markdown string `json:"markdown"`
	TooLarge bool   `json:"tooLarge,omitempty"`
}

// ticketPlans is GET /api/tickets/plans' answer: the plans, and the one asked for by name.
type ticketPlans struct {
	Plans []planFile `json:"plans"`
	Plan  *planText  `json:"plan,omitempty"`
}

// handlePlans is GET /api/tickets/plans?key=KEY[&name=NAME]: key's plans and a no-ticket item's brief,
// from the listings of its docs folders alone (ticketDocDirs), so that a tab showing one can poll for
// a change; with name, that one read whole too, from the folder listing it. A name that is none of
// them, or no longer there, is 404.
func (j *jiraOps) handlePlans(w http.ResponseWriter, r *http.Request) {
	key := r.FormValue("key")
	if !ticketKeyRe.MatchString(key) {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key))
		return
	}
	cfg := j.o.s.cfg
	out := ticketPlans{Plans: listPlanFiles(ticketDocDirs(cfg, key), key, longerKeys(key, cfg.docsDir(), cfg.ticketsDir(), cfg.spacesDir()))}
	if name := r.FormValue("name"); name != "" {
		i := slices.IndexFunc(out.Plans, func(p planFile) bool { return p.Name == name })
		if i < 0 {
			httpErr(w, http.StatusNotFound, fmt.Errorf("%s has no plan %s", key, name))
			return
		}
		text, err := readPlanText(out.Plans[i])
		switch {
		case errors.Is(err, os.ErrNotExist):
			httpErr(w, http.StatusNotFound, err)
			return
		case err != nil:
			httpErr(w, http.StatusInternalServerError, err)
			return
		}
		out.Plan = &text
	}
	writeJSON(w, out)
}

// listPlanFiles lists key's plans and a no-ticket item's brief in dirs, as GET /api/tickets/docs takes
// them (docRole: a hand-off, feedback, an approval or a QA report is no plan; a name of several
// folders the first's), newest first, at most maxTicketDocs, from their entries alone: none is read.
func listPlanFiles(dirs []string, key string, longer []string) []planFile {
	out := []planFile{}
	for _, e := range docEntries(dirs) {
		role, _ := docRole(e.Name(), key, longer)
		if role != docPlan && role != docBrief {
			continue
		}
		fi, err := e.Info()
		if err != nil {
			continue
		}
		out = append(out, planFile{Name: e.Name(), Path: e.path(), Modified: fi.ModTime().UTC().Format(time.RFC3339Nano),
			Size: fi.Size(), Brief: role == docBrief, mtime: fi.ModTime()})
	}
	slices.SortStableFunc(out, func(a, b planFile) int { return cmp.Or(b.mtime.Compare(a.mtime), strings.Compare(a.Name, b.Name)) })
	return out[:min(len(out), maxTicketDocs)]
}

// readPlanText reads a plan of listPlanFiles whole, with its time and size as it is now; of one larger
// than maxPlanDoc, which the Plan tab sends to the editor, only its time and size.
func readPlanText(p planFile) (planText, error) {
	f, err := os.Open(p.Path)
	if err != nil {
		return planText{}, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return planText{}, err
	}
	if !fi.Mode().IsRegular() {
		return planText{}, errors.New("not a regular file")
	}
	p.Modified, p.Size, p.mtime = fi.ModTime().UTC().Format(time.RFC3339Nano), fi.Size(), fi.ModTime()
	out := planText{planFile: p}
	if fi.Size() > maxPlanDoc {
		out.TooLarge = true
		return out, nil
	}
	data, err := io.ReadAll(io.LimitReader(f, maxPlanDoc+1))
	if err != nil {
		return planText{}, err
	}
	if len(data) > maxPlanDoc { // it grew past the cap since its stat
		out.TooLarge = true
		return out, nil
	}
	out.Markdown = strings.ToValidUTF8(string(data), "�")
	return out, nil
}

// ---- Atlassian Document Format ----

// adfNode is a node of an Atlassian Document Format document, the JSON Jira keeps rich text in.
type adfNode struct {
	Type    string         `json:"type"`
	Text    string         `json:"text"`
	Attrs   map[string]any `json:"attrs"`
	Marks   []adfMark      `json:"marks"`
	Content []adfNode      `json:"content"`
}

type adfMark struct {
	Type  string         `json:"type"`
	Attrs map[string]any `json:"attrs"`
}

// adfBlocks are the block nodes: an unknown node holding one renders its content as blocks.
var adfBlocks = map[string]bool{"paragraph": true, "heading": true, "bulletList": true, "orderedList": true,
	"taskList": true, "decisionList": true, "codeBlock": true, "blockquote": true, "panel": true, "rule": true,
	"table": true, "mediaSingle": true, "mediaGroup": true, "expand": true, "nestedExpand": true, "blockCard": true,
	"embedCard": true, "layoutSection": true, "layoutColumn": true, "bodiedExtension": true, "extension": true}

var (
	// mdEscaper keeps text from reading as Markdown in the drawer's renderer (web/markdown.js), which
	// takes code spans and HTML before backslash escapes: backticks, <, > and & become entities.
	mdEscaper = strings.NewReplacer(`\`, `\\`, "`", "&#96;", "*", `\*`, "_", `\_`, "[", `\[`, "]", `\]`,
		"<", "&lt;", ">", "&gt;", "&", "&amp;", "~", `\~`, "|", `\|`, "#", `\#`)
	// urlEscaper keeps a link target in one piece for the renderer.
	urlEscaper = strings.NewReplacer("(", "%28", ")", "%29", "<", "%3C", ">", "%3E", " ", "%20", "`", "%60",
		`\`, "%5C", `"`, "%22", "'", "%27", "|", "%7C")
	urlInText  = regexp.MustCompile(`https?://[^\s<>]+`)
	paraSplit  = regexp.MustCompile(`\n[ \t]*\n`)
	codeLangRe = regexp.MustCompile(`^[A-Za-z0-9_+#.-]{1,32}$`)
	// lineStartRe matches what would start a list or an underline at the start of a line.
	lineStartRe = regexp.MustCompile(`^(?:[-+=]|\d{1,9}[.)](?:[ \t]|$))`)
)

// adfMarkdown turns an ADF document into Markdown the drawer renders safely: links only to http(s)
// addresses, no raw HTML, and the text escaped. Nodes it does not know degrade to their text. A
// plain string is taken as text.
func adfMarkdown(raw json.RawMessage) string {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return plainMarkdown(s)
	}
	n, err := decodeLoose[adfNode](raw)
	if err != nil {
		return ""
	}
	w := &adfWriter{}
	if n.Type == "doc" {
		return strings.TrimSpace(w.blocks(n.Content))
	}
	return strings.TrimSpace(w.block(n))
}

// plainMarkdown is text as Markdown: blank lines part paragraphs, single newlines break lines.
func plainMarkdown(s string) string {
	var paras []string
	for _, p := range paraSplit.Split(strings.ReplaceAll(s, "\r\n", "\n"), -1) {
		if p = strings.TrimSpace(p); p != "" {
			paras = append(paras, fixLines(strings.ReplaceAll(mdText(p, true), "\n", "\\\n")))
		}
	}
	return strings.Join(paras, "\n\n")
}

type adfWriter struct {
	depth  int
	inCell bool // in a table cell, where | parts cells even in code spans
}

func (w *adfWriter) blocks(nodes []adfNode) string {
	var parts []string
	for _, n := range nodes {
		if s := w.block(n); strings.TrimSpace(s) != "" {
			parts = append(parts, s)
		}
	}
	return strings.Join(parts, "\n\n")
}

func (w *adfWriter) block(n adfNode) string {
	w.depth++
	defer func() { w.depth-- }()
	if w.depth > maxADFDepth {
		return fixLines(mdText(adfText(n), true))
	}
	switch n.Type {
	case "paragraph":
		return w.paragraph(n.Content)
	case "heading":
		text := oneLine(w.inline(n.Content))
		if text == "" {
			return ""
		}
		return strings.Repeat("#", min(max(intAttr(n.Attrs, "level"), 1), 6)) + " " + text
	case "bulletList", "orderedList":
		return w.list(n)
	case "taskList", "decisionList":
		return w.checklist(n)
	case "codeBlock":
		return codeFence(adfText(n), stringAttr(n.Attrs, "language"))
	case "blockquote":
		return quoteLines(w.blocks(n.Content))
	case "panel":
		return quoteLines(joinBlocks("**"+panelLabel(n.Attrs)+"**", w.blocks(n.Content)))
	case "rule":
		return "---"
	case "table":
		return w.table(n)
	case "mediaSingle", "mediaGroup":
		return w.media(n)
	case "expand", "nestedExpand":
		title := ""
		if t := strings.TrimSpace(stringAttr(n.Attrs, "title")); t != "" {
			title = "**" + mdText(t, false) + "**"
		}
		return joinBlocks(title, w.blocks(n.Content))
	case "blockCard", "embedCard":
		return cardLink(n.Attrs)
	case "media":
		return w.media(adfNode{Content: []adfNode{n}})
	}
	if slices.ContainsFunc(n.Content, func(c adfNode) bool { return adfBlocks[c.Type] }) {
		return w.blocks(n.Content)
	}
	return w.paragraph([]adfNode{n})
}

// paragraph renders inline nodes as a paragraph, without the line breaks and spaces at its ends.
func (w *adfWriter) paragraph(nodes []adfNode) string {
	blank := func(n adfNode) bool {
		return n.Type == "hardBreak" || n.Type == "text" && strings.TrimSpace(n.Text) == ""
	}
	for len(nodes) > 0 && blank(nodes[0]) {
		nodes = nodes[1:]
	}
	for len(nodes) > 0 && blank(nodes[len(nodes)-1]) {
		nodes = nodes[:len(nodes)-1]
	}
	return fixLines(w.inline(nodes))
}

// fixLines keeps the lines of a paragraph from starting a block: leading spaces would make code,
// and a dash, plus, equals sign or "1." a list or a heading's underline.
func fixLines(s string) string {
	lines := strings.Split(s, "\n")
	for i, l := range lines {
		l = strings.TrimLeft(l, " \t")
		if m := lineStartRe.FindString(l); m != "" {
			cut := len(m) - 1
			if strings.ContainsAny(m[len(m)-1:], " \t") {
				cut = len(m) - 2
			}
			l = l[:cut] + `\` + l[cut:]
		}
		lines[i] = l
	}
	return strings.TrimSpace(strings.Join(lines, "\n"))
}

// inline renders inline nodes. A hard break becomes a backslash at the end of a line.
func (w *adfWriter) inline(nodes []adfNode) string {
	var b strings.Builder
	for _, n := range mergeText(nodes) {
		switch n.Type {
		case "text":
			b.WriteString(w.markText(n.Text, n.Marks))
		case "hardBreak":
			b.WriteString("\\\n")
		case "mention":
			name := strings.TrimPrefix(cmp.Or(stringAttr(n.Attrs, "text"), stringAttr(n.Attrs, "displayName"), "user"), "@")
			b.WriteString(mdText("@"+name, false))
		case "emoji":
			b.WriteString(mdText(cmp.Or(stringAttr(n.Attrs, "text"), stringAttr(n.Attrs, "shortName")), false))
		case "inlineCard":
			b.WriteString(cardLink(n.Attrs))
		case "date":
			b.WriteString(mdText(adfDate(n.Attrs), false))
		case "status":
			if text := strings.TrimSpace(stringAttr(n.Attrs, "text")); text != "" {
				b.WriteString(w.codeSpan(text))
			}
		case "mediaInline":
			b.WriteString(mdText("[attachment]", false))
		case "placeholder":
		default:
			if len(n.Content) > 0 {
				b.WriteString(w.inline(n.Content))
			} else {
				b.WriteString(mdText(adfText(n), true))
			}
		}
	}
	return b.String()
}

// markText renders text with its marks. Spaces at its ends go outside the delimiters, which must
// touch the text they enclose.
func (w *adfWriter) markText(text string, marks []adfMark) string {
	var code, strong, em, strike bool
	href := ""
	for _, m := range marks {
		switch m.Type {
		case "code":
			code = true
		case "strong":
			strong = true
		case "em":
			em = true
		case "strike":
			strike = true
		case "link":
			href = safeURL(stringAttr(m.Attrs, "href"))
		}
	}
	core := strings.TrimFunc(text, unicode.IsSpace)
	if core == "" {
		return spaces(text)
	}
	start := strings.Index(text, core)
	lead, trail := spaces(text[:start]), spaces(text[start+len(core):])
	s := ""
	switch {
	case code:
		s = w.codeSpan(core)
	case href != "":
		s = strings.ReplaceAll(mdText(core, false), "\n", "\\\n")
	default:
		s = strings.ReplaceAll(mdText(core, true), "\n", "\\\n")
	}
	switch {
	case strong && em:
		s = "**_" + s + "_**"
	case strong:
		s = "**" + s + "**"
	case em:
		s = "*" + s + "*"
	}
	if strike {
		s = "~~" + s + "~~"
	}
	if href != "" {
		if !code && !strong && !em && !strike && safeURL(core) == href {
			s = "<" + href + ">"
		} else {
			s = "[" + s + "](" + href + ")"
		}
	}
	return lead + s + trail
}

// spaces is the white space around marked text, its line ends soft: a hard break there would end a
// paragraph with a backslash.
func spaces(s string) string {
	return strings.Map(func(r rune) rune {
		if r == '\n' || r == '\r' || r == '\t' {
			return ' '
		}
		return r
	}, s)
}

// codeSpan is text as a code span, fenced with more backticks than it holds.
func (w *adfWriter) codeSpan(text string) string {
	text = strings.ReplaceAll(text, "\n", " ")
	if w.inCell {
		text = strings.ReplaceAll(text, "|", `\|`)
	}
	fence := strings.Repeat("`", longestRun(text, '`')+1)
	if strings.HasPrefix(text, "`") || strings.HasSuffix(text, "`") || len(text) > 1 && text[0] == ' ' && text[len(text)-1] == ' ' {
		text = " " + text + " "
	}
	return fence + text + fence
}

// list renders a bullet or ordered list, an item's later lines indented to its text.
func (w *adfWriter) list(n adfNode) string {
	next := max(intAttr(n.Attrs, "order"), 1)
	var items []string
	for _, item := range n.Content {
		marker := "-"
		if n.Type == "orderedList" {
			marker = strconv.Itoa(next) + "."
			next++
		}
		body := w.itemBody(item)
		items = append(items, listItem(marker, body))
	}
	return strings.Join(items, "\n")
}

// itemBody renders a list item's blocks; a list right after its text keeps the list tight.
func (w *adfWriter) itemBody(item adfNode) string {
	if item.Type != "listItem" {
		return w.block(item)
	}
	var b strings.Builder
	prev := ""
	for _, c := range item.Content {
		s := w.block(c)
		if strings.TrimSpace(s) == "" {
			continue
		}
		if prev != "" {
			if c.Type == "bulletList" || c.Type == "orderedList" || c.Type == "taskList" {
				b.WriteString("\n")
			} else {
				b.WriteString("\n\n")
			}
		}
		b.WriteString(s)
		prev = s
	}
	return b.String()
}

func listItem(marker, body string) string {
	if body == "" {
		return marker
	}
	pad := strings.Repeat(" ", len(marker)+1)
	lines := strings.Split(body, "\n")
	for i, l := range lines {
		switch {
		case i == 0:
			lines[i] = marker + " " + l
		case l != "":
			lines[i] = pad + l
		}
	}
	return strings.Join(lines, "\n")
}

// checklist renders a task list as checkboxes and a decision list as a list; nested ones indent
// under the item before them.
func (w *adfWriter) checklist(n adfNode) string {
	var items []string
	for _, item := range n.Content {
		switch item.Type {
		case "taskItem", "decisionItem":
			marker := "-"
			if item.Type == "taskItem" {
				marker = "- [ ]"
				if strings.EqualFold(stringAttr(item.Attrs, "state"), "DONE") {
					marker = "- [x]"
				}
			}
			items = append(items, listItem(marker, w.paragraph(item.Content)))
		default:
			nested := w.block(item)
			if nested == "" {
				continue
			}
			if len(items) == 0 {
				items = append(items, nested)
				continue
			}
			items[len(items)-1] += "\n" + indentLines(nested, "  ")
		}
	}
	return strings.Join(items, "\n")
}

// table renders a table as a GitHub table, its first row as the header.
func (w *adfWriter) table(n adfNode) string {
	var rows [][]string
	width := 0
	for _, row := range n.Content {
		if row.Type != "tableRow" {
			continue
		}
		var cells []string
		for _, c := range row.Content {
			cells = append(cells, w.cell(c))
			for k := 1; k < intAttr(c.Attrs, "colspan"); k++ {
				cells = append(cells, "")
			}
		}
		rows = append(rows, cells)
		width = max(width, len(cells))
	}
	if width == 0 {
		return ""
	}
	line := func(cells []string) string {
		for len(cells) < width {
			cells = append(cells, "")
		}
		return "| " + strings.Join(cells, " | ") + " |"
	}
	out := []string{line(rows[0]), "|" + strings.Repeat(" --- |", width)}
	for _, r := range rows[1:] {
		out = append(out, line(r))
	}
	return strings.Join(out, "\n")
}

// cell renders a table cell on one line, its blocks and line breaks parted by <br>.
func (w *adfWriter) cell(c adfNode) string {
	was := w.inCell
	w.inCell = true
	defer func() { w.inCell = was }()
	var parts []string
	for _, b := range c.Content {
		var s string
		switch b.Type {
		case "paragraph":
			s = w.inline(b.Content)
		case "codeBlock":
			s = w.codeSpan(adfText(b))
		default:
			s = w.block(b)
		}
		if s = strings.TrimSpace(strings.ReplaceAll(s, "\\\n", "\n")); s != "" {
			parts = append(parts, strings.ReplaceAll(s, "\n", "<br>"))
		}
	}
	return strings.Join(parts, "<br>")
}

// media names an attachment, which the drawer cannot show, and links an external image.
func (w *adfWriter) media(n adfNode) string {
	var parts []string
	for _, c := range n.Content {
		switch c.Type {
		case "media":
			alt := strings.TrimSpace(stringAttr(c.Attrs, "alt"))
			if u := safeURL(stringAttr(c.Attrs, "url")); u != "" {
				parts = append(parts, "["+mdText(cmp.Or(alt, "image"), false)+"]("+u+")")
			} else if alt != "" {
				parts = append(parts, mdText("[attachment: "+alt+"]", false))
			} else {
				parts = append(parts, mdText("[attachment]", false))
			}
		case "caption":
			if s := w.inline(c.Content); s != "" {
				parts = append(parts, "*"+s+"*")
			}
		}
	}
	return fixLines(strings.Join(parts, "\\\n"))
}

func panelLabel(attrs map[string]any) string {
	switch t := stringAttr(attrs, "panelType"); t {
	case "info", "note", "warning", "error", "success", "tip":
		return strings.ToUpper(t[:1]) + t[1:]
	case "custom":
		if icon := strings.TrimSpace(stringAttr(attrs, "panelIconText")); icon != "" {
			return mdText(icon, false)
		}
	}
	return "Note"
}

// cardLink links a card's address, when it is http(s).
func cardLink(attrs map[string]any) string {
	raw := stringAttr(attrs, "url")
	if u := safeURL(raw); u != "" {
		return "<" + u + ">"
	}
	return mdText(raw, false)
}

func adfDate(attrs map[string]any) string {
	ms, err := strconv.ParseInt(stringAttr(attrs, "timestamp"), 10, 64)
	if err != nil {
		if f, ok := attrs["timestamp"].(float64); ok {
			ms, err = int64(f), nil
		}
	}
	if err != nil {
		return ""
	}
	return time.UnixMilli(ms).UTC().Format(time.DateOnly)
}

// mergeText joins neighbouring text nodes with the same marks, so that their delimiters do not
// touch.
func mergeText(nodes []adfNode) []adfNode {
	var out []adfNode
	for _, n := range nodes {
		if k := len(out) - 1; k >= 0 && n.Type == "text" && out[k].Type == "text" && markKey(out[k].Marks) == markKey(n.Marks) {
			out[k].Text += n.Text
			continue
		}
		out = append(out, n)
	}
	return out
}

func markKey(marks []adfMark) string {
	var keys []string
	for _, m := range marks {
		keys = append(keys, m.Type+"\x00"+stringAttr(m.Attrs, "href"))
	}
	slices.Sort(keys)
	return strings.Join(keys, "\x01")
}

// adfText is the text of a node and its descendants.
func adfText(n adfNode) string {
	switch n.Type {
	case "text":
		return n.Text
	case "hardBreak":
		return "\n"
	case "mention", "emoji", "status":
		return cmp.Or(stringAttr(n.Attrs, "text"), stringAttr(n.Attrs, "shortName"))
	case "inlineCard", "blockCard", "embedCard":
		return stringAttr(n.Attrs, "url")
	case "date":
		return adfDate(n.Attrs)
	}
	var b strings.Builder
	for i, c := range n.Content {
		if i > 0 && adfBlocks[c.Type] {
			b.WriteString("\n")
		}
		b.WriteString(adfText(c))
	}
	return cmp.Or(b.String(), n.Text, stringAttr(n.Attrs, "text"))
}

// mdText escapes text for the drawer's renderer. With links, its http(s) addresses become links.
func mdText(s string, links bool) string {
	if !links {
		return mdEscaper.Replace(s)
	}
	var b strings.Builder
	last := 0
	for _, m := range urlInText.FindAllStringIndex(s, -1) {
		raw := trimURLEnd(s[m[0]:m[1]])
		href := safeURL(raw)
		if href == "" {
			continue
		}
		b.WriteString(mdEscaper.Replace(s[last:m[0]]))
		b.WriteString("<" + href + ">")
		last = m[0] + len(raw)
	}
	b.WriteString(mdEscaper.Replace(s[last:]))
	return b.String()
}

// trimURLEnd drops the punctuation that ends a sentence rather than an address.
func trimURLEnd(u string) string {
	for u != "" {
		last := u[len(u)-1]
		switch {
		case strings.IndexByte(".,:;!?'\"*_~", last) >= 0:
		case last == ')' && strings.Count(u, "(") < strings.Count(u, ")"):
		case last == ']' && strings.Count(u, "[") < strings.Count(u, "]"):
		default:
			return u
		}
		u = u[:len(u)-1]
	}
	return u
}

// safeURL is an http(s) address ready to be a link target, or "" for anything else.
func safeURL(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return ""
	}
	return urlEscaper.Replace(u.String())
}

// codeFence is a fenced code block, fenced with more backticks than the code holds in a row.
func codeFence(code, lang string) string {
	code = strings.TrimRight(strings.ReplaceAll(code, "\r\n", "\n"), "\n")
	if !codeLangRe.MatchString(lang) {
		lang = ""
	}
	fence := strings.Repeat("`", max(3, longestRun(code, '`')+1))
	return fence + lang + "\n" + code + "\n" + fence
}

func longestRun(s string, c byte) int {
	best, run := 0, 0
	for i := 0; i < len(s); i++ {
		if s[i] == c {
			run++
			best = max(best, run)
		} else {
			run = 0
		}
	}
	return best
}

func quoteLines(s string) string {
	lines := strings.Split(s, "\n")
	for i, l := range lines {
		if l == "" {
			lines[i] = ">"
		} else {
			lines[i] = "> " + l
		}
	}
	return strings.Join(lines, "\n")
}

func indentLines(s, pad string) string {
	lines := strings.Split(s, "\n")
	for i, l := range lines {
		if l != "" {
			lines[i] = pad + l
		}
	}
	return strings.Join(lines, "\n")
}

func joinBlocks(parts ...string) string {
	return strings.Join(slices.DeleteFunc(parts, func(s string) bool { return strings.TrimSpace(s) == "" }), "\n\n")
}

// oneLine puts inline Markdown on one line, as a heading needs it.
func oneLine(s string) string {
	s = strings.ReplaceAll(s, "\\\n", " ")
	return strings.TrimSpace(strings.ReplaceAll(s, "\n", " "))
}

func stringAttr(attrs map[string]any, name string) string {
	switch v := attrs[name].(type) {
	case string:
		return v
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	}
	return ""
}

func intAttr(attrs map[string]any, name string) int {
	switch v := attrs[name].(type) {
	case float64:
		return int(v)
	case string:
		n, _ := strconv.Atoi(v)
		return n
	}
	return 0
}
