//go:build darwin || linux

package main

// walkcmd.go: `workbench walkthrough <KEY or workspace path> [--wait] [--timeout <duration>]`,
// which has the running Workbench write the walkthrough of a ticket's changes, so that it is ready
// when the user reviews them: a ticket workflow runs it before it hands the ticket off for review,
// as the built-in ticket prompt does. It reads the config as Workbench does, the file
// WORKBENCH_CONFIG names or the default one, writing nothing; finds Workbench at its listen address
// and signs in with its password, which it never prints; takes the ticket's workspace,
// <spaces_dir>/<KEY> (ticketSpace), or the one a path is in, among Workbench's projects; and asks
// POST /api/walkthrough/generate for the walkthrough of its changes alone (changed), as the
// Walkthrough tab's Generate asks for it, with the agent's own model and effort: the generation
// runs in Workbench, its progress in the tab, its walkthrough in the store, as the tab's would.
// While the walkthrough is current it writes none, and while one is being written it leaves that
// one to run. --wait follows the generation's events to their end, for --timeout (10 minutes),
// leaving it running in Workbench when it gives up; a generation another began there, of code or of
// the changes as they stood then, it follows first, then asks again, so that the walkthrough it
// reports ready is the one of the changes as they are. It never starts Workbench, writes the
// walkthroughs' store or runs walkthrough_cmd itself.
//
// It exits 0 once the walkthrough is ready or current, or, without --wait, being written; 1 when its
// generation failed; 2 when it is refused (a target that is no ticket's workspace, or one without
// changes, no Workbench answering, a password Workbench refuses); 3 when --wait timed out.

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	walkCmdName    = "walkthrough"
	walkCmdUsage   = "usage: workbench walkthrough <KEY or workspace path> [--wait] [--timeout <duration>]"
	walkCmdTimeout = 10 * time.Minute // --timeout's default
	walkCmdFind    = 15 * time.Second // a workspace made just now takes Workbench up to discoverInterval to list
	walkCmdRetry   = time.Second      // between two asks for the projects, and two reads of a dropped event stream
	walkCmdRequest = 2 * time.Minute  // a request's limit: a generation's waits for the workspace's first index (walkIndexWait)
	walkCmdTries   = 3                // generations another began that it waits for before it gives up
	walkCmdBody    = 4 << 20          // of an answer read
	walkCmdEvent   = 16 << 20         // of an event of the stream: done holds the walkthrough
)

// The exit codes of `workbench walkthrough`.
const (
	walkExitReady    = 0 // ready or current; without --wait, being written
	walkExitFailed   = 1
	walkExitRefused  = 2
	walkExitTimedOut = 3
)

var (
	// errWalkGone is a job Workbench no longer knows: it restarted, or the job ended over walkJobKeep
	// ago.
	errWalkGone = errors.New("the run is gone: Workbench restarted, or it ended over 10 minutes ago")
	// errWalkHelp asks for the command's usage.
	errWalkHelp = errors.New("help")
)

func init() {
	subcommands[walkCmdName] = func(args []string) int {
		return walkCmd{getenv: os.Getenv, out: os.Stdout, errOut: os.Stderr, find: walkCmdFind, retry: walkCmdRetry}.run(args)
	}
}

// walkCmd is a run of the command: where it reads its environment and writes, how long it waits for
// Workbench to list a workspace, and between two asks.
type walkCmd struct {
	getenv      func(string) string
	out, errOut io.Writer
	find, retry time.Duration
}

// walkCmdArgs are the command's arguments: the ticket's key or a path in its workspace, whether it
// waits for the walkthrough, and how long.
type walkCmdArgs struct {
	target  string
	wait    bool
	timeout time.Duration
}

// parseWalkCmd reads the command's arguments, its options before or after the target, as
// `--name value` or `--name=value`, with one dash or two.
func parseWalkCmd(args []string) (walkCmdArgs, error) {
	a := walkCmdArgs{timeout: walkCmdTimeout}
	var targets []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		name, value, joined := strings.Cut(strings.TrimPrefix(strings.TrimPrefix(arg, "-"), "-"), "=")
		switch {
		case !strings.HasPrefix(arg, "-"):
			targets = append(targets, arg)
		case (name == "h" || name == "help") && !joined:
			return a, errWalkHelp
		case name == "wait" && !joined:
			a.wait = true
		case name == "timeout":
			if !joined {
				if i+1 == len(args) {
					return a, errors.New("--timeout needs a duration such as 10m")
				}
				i++
				value = args[i]
			}
			d, err := time.ParseDuration(value)
			if err != nil || d <= 0 {
				return a, fmt.Errorf("--timeout %q is not a duration such as 10m", value)
			}
			a.timeout = d
		default:
			return a, fmt.Errorf("unknown option %s", arg)
		}
	}
	switch len(targets) {
	case 0:
		return a, errors.New("name the ticket, by its key or a path in its workspace")
	case 1:
		a.target = targets[0]
		return a, nil
	}
	return a, fmt.Errorf("one ticket at a time, not %s", strings.Join(targets, " and "))
}

// run runs the command, returning its exit code.
func (c walkCmd) run(args []string) int {
	a, err := parseWalkCmd(args)
	if errors.Is(err, errWalkHelp) {
		fmt.Fprintln(c.out, walkCmdUsage)
		return walkExitReady
	}
	if err != nil {
		fmt.Fprintln(c.errOut, "walkthrough: "+err.Error())
		fmt.Fprintln(c.errOut, walkCmdUsage)
		return walkExitRefused
	}
	ctx, cancel := context.WithTimeout(context.Background(), a.timeout)
	defer cancel()
	path := cmp.Or(c.getenv(agentConfigEnv), defaultConfigPath(c.getenv))
	cfg, err := readConfig(path)
	switch {
	case err != nil:
		return c.refuse("walkthrough", fmt.Errorf("cannot read the config %s: %w", path, err))
	case cfg.Password == "":
		return c.refuse("walkthrough", fmt.Errorf("%s has no password: Workbench writes one as it first starts", path))
	}
	key, space, err := walkCmdSpace(cfg, a.target)
	if err != nil {
		return c.refuse("walkthrough", err)
	}
	wc, err := walkSignIn(ctx, cfg, path)
	if err != nil {
		return c.refuse("walkthrough", err)
	}
	of := "walkthrough of " + key
	project, err := wc.project(ctx, space, c.find, c.retry)
	switch {
	case ctx.Err() != nil:
		return c.timedOut(of, a.timeout, false)
	case err != nil:
		return c.refuse(of, err)
	}
	return c.generate(ctx, wc, of, project, a)
}

// generate has Workbench write the walkthrough of the project's changes, unless it is current or
// being written, and with --wait follows the generation to its end; one another began there it
// follows first (another), then asks again.
func (c walkCmd) generate(ctx context.Context, wc *walkClient, of, project string, a walkCmdArgs) int {
	for try := 0; ; try++ {
		code, ans, err := wc.generate(ctx, project)
		switch {
		case ctx.Err() != nil:
			return c.timedOut(of, a.timeout, false)
		case err != nil:
			return c.failed(of, err.Error())
		case code == http.StatusOK && ans.Current != nil && ans.Current.Tour != nil:
			fmt.Fprintf(c.out, "%s: already current, %s\n", of, countNoun(len(ans.Current.Tour.Steps), "step"))
			return walkExitReady
		case code == http.StatusAccepted && ans.Job != "":
			return c.follow(ctx, wc, of, ans.Job, a)
		case code == http.StatusConflict && ans.Job != "":
			if exit, again := c.another(ctx, wc, of, ans, a, try); !again {
				return exit
			}
		case code == http.StatusConflict, code == http.StatusBadRequest:
			return c.refuse(of, errors.New(ans.Error))
		case code == http.StatusNotFound:
			return c.refuse(of, fmt.Errorf("Workbench at %s writes no walkthroughs: it listens beyond this machine without allow_remote_terminals", wc.addr))
		default:
			return c.failed(of, cmp.Or(ans.Error, fmt.Sprintf("Workbench answered %d", code)))
		}
	}
}

// follow says the command's generation started, and with --wait reads its events to its end.
func (c walkCmd) follow(ctx context.Context, wc *walkClient, of, job string, a walkCmdArgs) int {
	if !a.wait {
		fmt.Fprintf(c.out, "%s: writing it; its Walkthrough tab shows the progress\n", of)
		return walkExitReady
	}
	fmt.Fprintf(c.out, "%s: writing it; waiting for it…\n", of)
	done, err := wc.follow(ctx, job, c.retry)
	switch {
	case ctx.Err() != nil:
		return c.timedOut(of, a.timeout, true)
	case err != nil:
		return c.failed(of, err.Error())
	case done.OK == nil || !*done.OK:
		return c.failed(of, walkWhy(done))
	}
	steps := 0
	if done.Tour != nil {
		steps = len(done.Tour.Steps)
	}
	fmt.Fprintf(c.out, "%s: ready, %s\n", of, countNoun(steps, "step"))
	return walkExitReady
}

// another says that a generation another began in the workspace, which ans names, is being written,
// and with --wait follows it to its end, or until Workbench no longer knows it: then the command asks
// again (again), as the changes may have moved on since it began, but for one of the changes that
// failed, which ends the command as its own would.
func (c walkCmd) another(ctx context.Context, wc *walkClient, of string, ans walkGenerated, a walkCmdArgs, try int) (exit int, again bool) {
	ofCode := ans.Mode == walkModeCode
	switch {
	case !a.wait && ofCode:
		return c.refuse(of, errors.New("a walkthrough of code is being written in its workspace; run this again once it ends")), false
	case !a.wait:
		fmt.Fprintf(c.out, "%s: being written; its Walkthrough tab shows the progress\n", of)
		return walkExitReady, false
	case try == walkCmdTries:
		return c.failed(of, "other walkthroughs kept being written in its workspace"), false
	}
	what := "being written"
	if ofCode {
		what = "a walkthrough of code is being written in its workspace"
	}
	fmt.Fprintf(c.out, "%s: %s; waiting for it…\n", of, what)
	done, err := wc.follow(ctx, ans.Job, c.retry)
	switch {
	case ctx.Err() != nil:
		return c.timedOut(of, a.timeout, !ofCode), false
	case errors.Is(err, errWalkGone):
		return 0, true
	case err != nil:
		return c.failed(of, err.Error()), false
	case !ofCode && (done.OK == nil || !*done.OK):
		return c.failed(of, walkWhy(done)), false
	}
	return 0, true
}

// walkWhy is why a generation ended without a walkthrough, and how one its time limit cut off can
// still write it.
func walkWhy(done walkEvent) string {
	why := cmp.Or(done.Error, "it ended without a walkthrough")
	if done.Finishable {
		why += "; Finish Now in its Walkthrough tab has it written from what was read"
	}
	return why
}

func (c walkCmd) refuse(of string, err error) int {
	fmt.Fprintf(c.errOut, "%s: %s\n", of, err)
	return walkExitRefused
}

func (c walkCmd) failed(of, why string) int {
	fmt.Fprintf(c.errOut, "%s: failed: %s\n", of, why)
	return walkExitFailed
}

// timedOut says that --wait gave up, the generation going on in Workbench once it started.
func (c walkCmd) timedOut(of string, after time.Duration, started bool) int {
	if started {
		fmt.Fprintf(c.errOut, "%s: still being written after %s; it goes on in Workbench\n", of, after)
	} else {
		fmt.Fprintf(c.errOut, "%s: Workbench did not answer within %s\n", of, after)
	}
	return walkExitTimedOut
}

// walkCmdSpace is the ticket the command's target names and its workspace: a ticket's key, whose
// workspace is <spaces_dir>/<KEY> (ticketSpace), or a path in a ticket's workspace, at its root or
// below, its symlinks resolved too.
func walkCmdSpace(cfg *config, target string) (key, space string, err error) {
	spaces := cfg.spacesDir()
	if artifactKey(target) {
		if space = ticketSpace(cfg, target); space == "" {
			return "", "", fmt.Errorf("%s has no workspace at %s", target, filepath.Join(spaces, target))
		}
		return target, space, nil
	}
	path, err := filepath.Abs(expandHome(target))
	if err == nil {
		real, _ := filepath.EvalSymlinks(path)
		realSpaces, _ := filepath.EvalSymlinks(spaces)
		for _, p := range []string{path, real} {
			for _, root := range []string{spaces, realSpaces} {
				rel, err := filepath.Rel(root, p)
				if p == "" || root == "" || err != nil || rel == "." || strings.HasPrefix(rel, "..") {
					continue
				}
				key, _, _ = strings.Cut(rel, string(filepath.Separator))
				if space = ticketSpace(cfg, key); space != "" {
					return key, space, nil
				}
			}
		}
	}
	return "", "", fmt.Errorf("%s is neither a ticket's key nor a path in a ticket's workspace in %s", target, spaces)
}

// walkClient asks the running Workbench, signed in.
type walkClient struct {
	hc     *http.Client
	addr   string // where it listens, a wildcard address as loopback
	host   string // the Host its requests name: localhost on its port, which it always answers to
	cookie *http.Cookie
}

// walkSignIn signs in to the Workbench the config at path names, at its listen address, with its
// password, which goes in the login's body alone.
func walkSignIn(ctx context.Context, cfg *config, path string) (*walkClient, error) {
	host, port, err := net.SplitHostPort(cmp.Or(cfg.Listen, defaultListen))
	if err != nil {
		return nil, fmt.Errorf("the listen address of %s, %q, is no host:port", path, cfg.Listen)
	}
	switch ip := net.ParseIP(host); {
	case host == "" || ip != nil && ip.IsUnspecified() && ip.To4() != nil:
		host = "127.0.0.1"
	case ip != nil && ip.IsUnspecified():
		host = "::1"
	}
	wc := &walkClient{addr: net.JoinHostPort(host, port), host: net.JoinHostPort("localhost", port),
		hc: &http.Client{Transport: &http.Transport{Proxy: nil, DialContext: (&net.Dialer{Timeout: 5 * time.Second}).DialContext},
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	resp, err := wc.do(ctx, http.MethodPost, "/login", "application/x-www-form-urlencoded", strings.NewReader(url.Values{"password": {cfg.Password}}.Encode()))
	switch {
	case errors.Is(err, syscall.ECONNREFUSED):
		return nil, fmt.Errorf("no Workbench answers at %s, the listen address of %s", wc.addr, path)
	case err != nil:
		return nil, fmt.Errorf("cannot reach Workbench at %s, the listen address of %s: %w", wc.addr, path, err)
	}
	resp.Body.Close()
	for _, ck := range resp.Cookies() {
		if ck.Name == cookieName && ck.Value != "" {
			wc.cookie = &http.Cookie{Name: cookieName, Value: ck.Value}
		}
	}
	switch {
	case resp.StatusCode == http.StatusFound && wc.cookie != nil:
		return wc, nil
	case resp.StatusCode == http.StatusFound:
		return nil, fmt.Errorf("Workbench at %s refused the password of %s", wc.addr, path)
	}
	return nil, fmt.Errorf("what answers at %s, the listen address of %s, is no Workbench: its login answered %s", wc.addr, path, resp.Status)
}

// do sends a request, with the session cookie once signed in; a body goes as contentType.
func (wc *walkClient) do(ctx context.Context, method, path, contentType string, body io.Reader) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, "http://"+wc.addr+path, body)
	if err != nil {
		return nil, err
	}
	req.Host = wc.host
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if wc.cookie != nil {
		req.AddCookie(wc.cookie)
	}
	return wc.hc.Do(req)
}

// call sends a request of JSON within walkCmdRequest and reads its answer: the status and the body.
func (wc *walkClient) call(ctx context.Context, method, path string, body any) (int, []byte, error) {
	ctx, cancel := context.WithTimeout(ctx, walkCmdRequest)
	defer cancel()
	var in io.Reader
	contentType := ""
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		in, contentType = bytes.NewReader(data), "application/json"
	}
	resp, err := wc.do(ctx, method, path, contentType, in)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, walkCmdBody))
	return resp.StatusCode, data, err
}

// project is the id of Workbench's project at space, asked again for up to wait, as Workbench lists a
// workspace made just now within discoverInterval.
func (wc *walkClient) project(ctx context.Context, space string, wait, every time.Duration) (string, error) {
	until := time.Now().Add(wait)
	real, _ := filepath.EvalSymlinks(space)
	for {
		code, data, err := wc.call(ctx, http.MethodGet, "/api/projects", nil)
		if err != nil {
			return "", err
		}
		var projects []struct {
			ID   string `json:"id"`
			Path string `json:"path"`
		}
		if code != http.StatusOK || json.Unmarshal(data, &projects) != nil {
			return "", fmt.Errorf("Workbench at %s did not list its projects: %d %s", wc.addr, code, headLine(string(data)))
		}
		for _, p := range projects {
			if p.Path == space || real != "" && p.Path == real {
				return p.ID, nil
			}
		}
		if time.Now().After(until) {
			return "", fmt.Errorf("Workbench lists no workspace at %s; one removed from its list stays out of it", space)
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(every):
		}
	}
}

// walkGenerated is what POST /api/walkthrough/generate answers: the job started or running, with what
// it writes, the walkthrough current, or why it refused.
type walkGenerated struct {
	Job     string       `json:"job"`
	Mode    string       `json:"mode"`
	Current *walkCurrent `json:"current"`
	Error   string       `json:"error"`
}

// generate asks Workbench for the walkthrough of the project's changes alone, as the Walkthrough
// tab's Generate asks for one, with the agent's own model and effort.
func (wc *walkClient) generate(ctx context.Context, project string) (int, walkGenerated, error) {
	var ans walkGenerated
	code, data, err := wc.call(ctx, http.MethodPost, "/api/walkthrough/generate", map[string]any{"project": project, "changed": true})
	if err != nil {
		return 0, ans, err
	}
	if json.Unmarshal(data, &ans) != nil {
		ans.Error = headLine(string(data))
	}
	return code, ans, nil
}

// follow reads a job's events (GET /api/walkthrough/events) until its done event, which it returns.
// Workbench replays a job's events from its start to each reader, so a stream that drops is read
// again, the events read skipped; errWalkGone once Workbench no longer knows the job.
func (wc *walkClient) follow(ctx context.Context, job string, retry time.Duration) (walkEvent, error) {
	seen := 0
	for {
		done, err := wc.events(ctx, job, &seen)
		switch {
		case done != nil:
			return *done, nil
		case ctx.Err() != nil:
			return walkEvent{}, ctx.Err()
		case errors.Is(err, errWalkGone):
			return walkEvent{}, err
		}
		select {
		case <-ctx.Done():
			return walkEvent{}, ctx.Err()
		case <-time.After(retry):
		}
	}
}

// events reads a job's event stream once, after the events seen, to its done event; nil when the
// stream ended or dropped before.
func (wc *walkClient) events(ctx context.Context, job string, seen *int) (*walkEvent, error) {
	resp, err := wc.do(ctx, http.MethodGet, "/api/walkthrough/events?"+url.Values{"job": {job}}.Encode(), "", nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusNotFound, http.StatusNoContent:
		return nil, errWalkGone
	default:
		return nil, fmt.Errorf("Workbench answered %s to the events of the run", resp.Status)
	}
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 64<<10), walkCmdEvent)
	id, data := 0, ""
	for sc.Scan() {
		line := sc.Text()
		switch {
		case strings.HasPrefix(line, "id: "):
			id, _ = strconv.Atoi(strings.TrimPrefix(line, "id: "))
		case strings.HasPrefix(line, "data: "):
			data = strings.TrimPrefix(line, "data: ")
		case line == "" && data != "":
			if id > *seen {
				*seen = id
				var ev walkEvent
				if json.Unmarshal([]byte(data), &ev) == nil && ev.Type == "done" {
					return &ev, nil
				}
			}
			data = ""
		}
	}
	return nil, sc.Err()
}

// runTour implements `workbench tour`: it reads a walkthrough as JSON on stdin, checks that every
// file and line range exists, and prints a link that opens it.
func runTour(args []string) error {
	fs := flag.NewFlagSet("tour", flag.ExitOnError)
	cfgPath := fs.String("config", defaultConfigPath(os.Getenv), "config file")
	noSave := fs.Bool("no-save", false, "don't add the tour to the Walkthroughs list in the UI")
	base := fs.String("base", "", "base URL of the Workbench server (default: public_url from the config)")
	projectFlag := fs.String("project", "", "project id, name or path (default: the \"project\" field, or inferred from the file paths)")
	fs.Usage = func() {
		fmt.Fprintf(fs.Output(), "Usage: workbench tour [flags] < tour.json\n\nPrints a link that opens the walkthrough in Workbench.\n\n")
		fs.PrintDefaults()
	}
	_ = fs.Parse(args)
	cfg, err := loadConfig(*cfgPath)
	if err != nil {
		return err
	}
	var t tour
	dec := json.NewDecoder(os.Stdin)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&t); err != nil {
		return fmt.Errorf("invalid tour JSON: %w", err)
	}
	if *projectFlag != "" {
		t.Project = *projectFlag
	}
	if len(t.Steps) == 0 {
		return errors.New("tour has no steps")
	}
	s := &server{cfg: cfg, projects: map[string]*project{}}
	for _, p := range cfg.Projects {
		s.projects[p.ID] = newProject(p, s)
	}
	s.discover()
	p := s.tourProject(&t)
	if p == nil {
		return errors.New("cannot determine the project: set \"project\" (id, name or path) or use absolute file paths inside a project")
	}
	t.Project = p.ID
	var problems []string
	for i := range t.Steps {
		st := &t.Steps[i]
		if msg := checkStep(p.Path, st); msg != "" {
			problems = append(problems, fmt.Sprintf("step %d (%s): %s", i+1, st.Title, msg))
		}
	}
	if len(problems) > 0 {
		return errors.New("invalid tour:\n  " + strings.Join(problems, "\n  "))
	}
	baseURL := strings.TrimRight(*base, "/")
	if baseURL == "" {
		baseURL = cfg.baseURL()
	}
	encoded := encodeTour(&t)
	if !*noSave {
		if _, err := saveTour(cfg, p.Path, &t, encoded); err != nil {
			fmt.Fprintf(os.Stderr, "warning: cannot save tour: %v\n", err)
		}
	}
	fmt.Printf("%s/#tour=%s\n", baseURL, encoded)
	fmt.Fprintf(os.Stderr, "%q: %d steps in project %s\n", t.Title, len(t.Steps), p.ID)
	return nil
}
