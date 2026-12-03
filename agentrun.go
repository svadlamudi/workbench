package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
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
)

// agentConfigVar tells the agent's commands, the gate among them, the config Workbench runs on, at
// path, made absolute: they run in another directory.
func agentConfigVar(path string) string {
	if abs, err := filepath.Abs(path); err == nil && path != "" {
		path = abs
	}
	return agentConfigEnv + "=" + path
}

// agentEffortArgs are a restricted turn's --effort and --settings: the file of its forwarded settings,
// which holds the effort too, else effortArgs' own.
func agentEffortArgs(effort, settings string) []string {
	if settings == "" {
		return effortArgs(effort)
	}
	var args []string
	if effort != "" {
		args = append(args, "--effort", effort)
	}
	return append(args, "--settings", settings)
}

// agentKitOf is the kit of a turn whose kind gives it tools, allowed and denied, with gate, the rules of
// the reads of Jira and GitHub through Workbench's gate while either is on (agentReadRules): Bash
// joins the tools, a bare Bash deny goes, and agentReadDenied joins the denies, and agentGateOnlyDenied
// too where the kind had no Bash; and the plugins it loads: the allow rule of each MCP server, and a
// Skill rule of each name of each skill the turn may invoke (skillWhy), Skill joining the tools when
// one may be.
func agentKitOf(tools, allowed, denied, gate []string, plugins []agentPlugin) agentKit {
	k := agentKit{tools: slices.Clone(tools), allowed: slices.Clone(allowed), denied: slices.Clone(denied), plugins: plugins}
	if len(gate) > 0 {
		only := !slices.Contains(k.tools, "Bash")
		if only {
			k.tools = append(k.tools, "Bash")
		}
		k.denied = slices.DeleteFunc(k.denied, func(d string) bool { return d == "Bash" })
		k.allowed = append(k.allowed, gate...)
		deny := agentReadDenied
		if only {
			deny = slices.Concat(agentReadDenied, agentGateOnlyDenied)
		}
		for _, d := range deny {
			if !slices.Contains(k.denied, d) {
				k.denied = append(k.denied, d)
			}
		}
	}
	for _, p := range plugins {
		for _, s := range p.servers {
			k.allowed = append(k.allowed, agentMCPRule(p.name, s))
		}
	}
	checked := slices.Clone(k.allowed)
	var rules []string
	for _, p := range plugins {
		for _, s := range p.skills {
			why := k.skillWhy(s, checked)
			for _, c := range p.commands {
				if why == "" && slices.Contains(s.invoked(p.name), p.name+":"+c.name) {
					if w := k.skillWhy(c, checked); w != "" {
						why = "the plugin's command " + c.folder + " has its name, and Claude Code runs it in its place: " + w
					}
				}
			}
			if why != "" {
				k.left = append(k.left, agentLeft{p.name + ":" + s.name, why})
				continue
			}
			for _, name := range s.invoked(p.name) {
				rules, k.skills = append(rules, "Skill("+name+")"), append(k.skills, name)
			}
		}
	}
	if len(rules) > 0 {
		k.tools, k.allowed = append(k.tools, "Skill"), append(k.allowed, rules...)
	}
	return k
}

// agentTurnEnv is the environment of a restricted turn: env with agentConnectorsEnv false, gh's
// browser a command that opens nothing and the config Workbench runs on, for the gate, each in place
// of a value env had.
func agentTurnEnv(env []string, cfgPath string) []string {
	set := []string{agentConnectorsEnv + "=false", agentNoBrowser, agentConfigVar(cfgPath)}
	out := slices.DeleteFunc(slices.Clone(env), func(kv string) bool {
		return slices.ContainsFunc(set, func(s string) bool {
			name, _, _ := strings.Cut(s, "=")
			return strings.HasPrefix(kv, name+"=")
		})
	})
	return append(out, set...)
}

// claudeInput is what a turn with images sends claude on stdin: one user message on a line, the
// images as base64 blocks first, then the prompt.
func claudeInput(prompt string, images []claudeImage) ([]byte, error) {
	msg := claudeInputMessage{Role: "user"}
	for _, img := range images {
		msg.Content = append(msg.Content, claudeInputBlock{Type: "image",
			Source: &claudeImageSource{Type: "base64", MediaType: img.mediaType, Data: base64.StdEncoding.EncodeToString(img.data)}})
	}
	msg.Content = append(msg.Content, claudeInputBlock{Type: "text", Text: prompt})
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(claudeInputLine{Type: "user", Message: msg}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// claudePrompt ends claude's command line with how the turn's prompt goes in: after --, so that no
// list of tools before it takes the prompt for one of its own; or, for a turn with images, on stdin
// with them (claudeInput), the prompt then nowhere in the command line.
func claudePrompt(args []string, prompt string, images bool) []string {
	if images {
		return append(args, "--input-format", "stream-json")
	}
	return append(args, "--", prompt)
}

// codexArgs is codex's command line for a turn: exec printing JSONL events, the sandbox (read-only,
// workspace-write held to dir by codexWriteSettings, or codexFullWrite), dir as the agent's root, no git repo
// needed, the model and the effort when set, settings besides (such as codexOffline), the rules as
// developer instructions, and the MCP servers of codex's config turned off (the sandbox holds
// codex's own commands, not what an MCP server's tools do); a turn after the first resumes thread.
// resume takes neither -s nor -C, so they go before it, as exec's own options. The images are
// attached with -i each, which codex reads itself: exec's before its options, whose dash ends exec's
// list of images, and resume's after the thread. The prompt goes after --.
func codexArgs(sandbox, model, effort, rules, dir, thread, prompt string, mcpOff, images []string, settings ...string) []string {
	var attach []string
	for _, img := range images {
		attach = append(attach, "-i", img)
	}
	mode := sandbox
	if sandbox == codexFullWrite {
		mode = codexWorkspaceWrite
	}
	args := []string{"exec", "--json", "-s", mode, "-C", dir, "--skip-git-repo-check"}
	if thread == "" {
		args = append(args, attach...)
	}
	if model != "" {
		args = append(args, "-m", model)
	}
	if effort != "" {
		args = append(args, "-c", "model_reasoning_effort="+tomlString(effort))
	}
	switch sandbox {
	case codexWorkspaceWrite:
		settings = append(slices.Clone(codexWriteSettings), settings...)
	case codexFullWrite:
		settings = append(slices.Clone(codexFullSettings), settings...)
	}
	for _, setting := range settings {
		args = append(args, "-c", setting)
	}
	args = append(args, "-c", "developer_instructions="+tomlString(rules))
	for _, name := range mcpOff {
		args = append(args, "-c", "mcp_servers."+tomlKey(name)+".enabled=false")
	}
	if thread != "" {
		args = append(append(args, "resume", thread), attach...)
	}
	return append(args, "--", prompt)
}

// codexCommandEvent words a command codex ran as claude's tool events are worded: the script of a
// shell's -lc, a file it only prints (cat, nl, head, tail, sed -n) as Read, a search (rg, grep) as
// Grep, the rest as Bash.
func codexCommandEvent(root, command string) walkEvent {
	script := command
	if w, ok := shellWords(command); ok && len(w) == 3 && slices.Contains(codexShells, filepath.Base(w[0])) && (w[1] == "-lc" || w[1] == "-c") {
		script = w[2]
	}
	ev := walkEvent{Type: "tool", Name: "Bash", Detail: textSnippet(script)}
	w, ok := shellWords(script)
	if !ok || len(w) < 2 || strings.ContainsAny(script, "|;&<>$`\n") {
		return ev
	}
	var operands []string
	for _, a := range w[1:] {
		if !strings.HasPrefix(a, "-") {
			operands = append(operands, a)
		}
	}
	switch w[0] {
	case "cat", "nl", "head", "tail", "sed":
		if w[0] == "sed" {
			if !slices.Contains(w, "-n") || len(operands) != 2 {
				return ev
			}
			operands = operands[1:] // the script, such as 1,80p
		}
		if len(operands) == 1 {
			return walkEvent{Type: "tool", Name: "Read", Detail: textSnippet(codexRel(root, operands[0]))}
		}
	case "rg", "grep":
		if len(operands) == 1 || len(operands) == 2 {
			ev = walkEvent{Type: "tool", Name: "Grep", Detail: textSnippet(operands[0])}
			if len(operands) == 2 {
				if dir := codexRel(root, operands[1]); dir != "." {
					ev.Path = textSnippet(dir)
				}
			}
			return ev
		}
	}
	return ev
}

// codexMCPServers names the MCP servers codex's config sets up (codex mcp list --json), which a turn
// turns off. It runs as a turn does, through launch in dir with env. A failure says what codex
// printed last: the login shell's own complaints come first.
func codexMCPServers(ctx context.Context, launch, codex []string, dir string, env []string) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, codexListTimeout)
	defer cancel()
	argv := slices.Concat(launch, codex, []string{"mcp", "list", "--json"})
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Dir, cmd.Env = dir, env
	stderr := &tailWriter{}
	cmd.Stderr = stderr
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("codex mcp list failed (%w): %s", err, textSnippet(stderr.String()))
	}
	return codexServerNames(out)
}

// codexMessage is the message of turn.failed's error: {message}, or a plain string.
func codexMessage(raw json.RawMessage) string {
	var e struct {
		Message string `json:"message"`
	}
	if json.Unmarshal(raw, &e) == nil && e.Message != "" {
		return e.Message
	}
	var s string
	_ = json.Unmarshal(raw, &s)
	return s
}

// codexRel is a path codex named, from root when it is inside root.
func codexRel(root, path string) string {
	if !filepath.IsAbs(path) {
		return filepath.Clean(path)
	}
	if r, err := filepath.Rel(root, path); err == nil && !strings.HasPrefix(r, "..") {
		return r
	}
	return path
}

// runClaude runs claude in a process group of its own that cancelling the job or the timeout stops
// as a whole, and streams its progress into the job. A failed run still says whether claude began
// the conversation, and under which id.
func runClaude(ctx context.Context, j *walkJob, c claudeRun) (walkResult, error) {
	runCtx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()
	cmd := exec.CommandContext(runCtx, c.argv[0], c.argv[1:]...)
	cmd.Dir, cmd.Env = c.dir, c.env
	if c.stdin != nil {
		cmd.Stdin = bytes.NewReader(c.stdin)
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if err := syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM); errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return nil
	}
	cmd.WaitDelay = 5 * time.Second
	st := &walkStream{job: j, root: c.dir, started: c.started, sessionID: c.sessionID, deltas: map[string]bool{}, tools: map[string]bool{}}
	stdout, stderr := &lineWriter{line: st.line}, &tailWriter{}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	j.status("Starting Claude")
	err := cmd.Run()
	stdout.flush()
	res := st.result
	failed := walkResult{sessionID: st.sessionID, begun: st.begun || res != nil}
	if res != nil {
		failed.costUSD, failed.durationMs, failed.turns = res.TotalCostUSD, res.DurationMs, res.NumTurns
	}
	switch {
	case ctx.Err() != nil:
		return failed, errWalkCancelled
	case runCtx.Err() != nil:
		return failed, walkTimeout{"claude", c.timeout}
	case res == nil:
		msg := "claude ended without an answer"
		if err != nil {
			msg += " (" + err.Error() + ")"
		}
		if tail := stderr.String(); tail != "" {
			msg += ": " + tail
		}
		return failed, errors.New(msg)
	case res.IsError || res.Subtype != "" && res.Subtype != "success":
		return failed, fmt.Errorf("claude failed: %s", cmp.Or(textSnippet(res.Result), res.Subtype, "error"))
	}
	return walkResult{sessionID: cmp.Or(res.SessionID, st.sessionID), text: res.Result, begun: true, costUSD: res.TotalCostUSD,
		durationMs: res.DurationMs, turns: res.NumTurns}, nil
}

// runCodex runs codex as runClaude runs claude: in a process group of its own, which cancelling the
// turn or the timeout stops as a whole, its events streamed into the job. A failed run still says
// whether codex began a thread, and its id. A turn that completed went well, whatever errors codex
// reported on the way (it retries a dropped stream, saying so).
func runCodex(ctx context.Context, j *walkJob, c claudeRun) (walkResult, error) {
	runCtx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()
	cmd := exec.CommandContext(runCtx, c.argv[0], c.argv[1:]...)
	cmd.Dir, cmd.Env = c.dir, c.env
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if err := syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM); errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return nil
	}
	cmd.WaitDelay = 5 * time.Second
	st := &codexStream{job: j, root: c.dir, started: c.started, thread: c.sessionID, tools: map[string]bool{}}
	stdout, stderr := &lineWriter{line: st.line}, &tailWriter{}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	j.status("Starting Codex")
	err := cmd.Run()
	stdout.flush()
	failed := walkResult{sessionID: st.thread, begun: st.begun}
	switch {
	case ctx.Err() != nil:
		return failed, errWalkCancelled
	case runCtx.Err() != nil:
		return failed, walkTimeout{"codex", c.timeout}
	case !st.done && st.failure != "":
		return failed, fmt.Errorf("codex failed: %s", textSnippet(st.failure))
	case !st.done:
		msg := "codex ended without an answer"
		if err != nil {
			msg += " (" + err.Error() + ")"
		}
		if tail := stderr.String(); tail != "" {
			msg += ": " + tail
		}
		return failed, errors.New(msg)
	}
	return walkResult{sessionID: st.thread, text: st.last, begun: true}, nil
}

// serveEvents streams a job's events, numbered by their id field. A reconnecting EventSource sends
// the last id it saw and gets only the events after it; once it has seen done it gets 204, which
// stops it reconnecting.
func serveEvents(w http.ResponseWriter, r *http.Request, j *walkJob) {
	last, _ := strconv.Atoi(r.Header.Get("Last-Event-ID"))
	next, events, done, changed := j.since(last)
	if done && len(events) == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	rc := http.NewResponseController(w)
	ping := time.NewTicker(walkPing)
	defer ping.Stop()
	for {
		for _, ev := range events {
			next++
			fmt.Fprintf(w, "id: %d\ndata: %s\n\n", next, ev)
		}
		if err := rc.Flush(); err != nil || done {
			return
		}
		select {
		case <-changed:
		case <-ping.C:
			fmt.Fprint(w, ": ping\n\n")
		case <-r.Context().Done():
			return
		}
		next, events, done, changed = j.since(next)
	}
}

// shellWords splits a command line into words as a POSIX shell would, but for anything beyond
// quotes and backslashes: ok is false for an unclosed quote.
func shellWords(s string) (words []string, ok bool) {
	var b strings.Builder
	in := false // a word is being read
	for i := 0; i < len(s); i++ {
		switch c := s[i]; {
		case c == ' ' || c == '\t' || c == '\n':
			if in {
				words, in = append(words, b.String()), false
				b.Reset()
			}
		case c == '\'':
			end := strings.IndexByte(s[i+1:], '\'')
			if end < 0 {
				return nil, false
			}
			b.WriteString(s[i+1 : i+1+end])
			i, in = i+1+end, true
		case c == '"':
			i++
			for ; i < len(s) && s[i] != '"'; i++ {
				if s[i] == '\\' && i+1 < len(s) && strings.IndexByte("\"\\$`\n", s[i+1]) >= 0 {
					i++
				}
				b.WriteByte(s[i])
			}
			if i >= len(s) {
				return nil, false
			}
			in = true
		case c == '\\' && i+1 < len(s):
			i++
			b.WriteByte(s[i])
			in = true
		default:
			b.WriteByte(c)
			in = true
		}
	}
	if in {
		words = append(words, b.String())
	}
	return words, true
}

// stopJobs cancels jobs, which stops their programs' process groups, and waits until each sent its
// done event, at most until deadline.
func stopJobs(jobs []*walkJob, deadline time.Time) {
	for _, j := range jobs {
		j.cancel()
	}
	for _, j := range jobs {
		for {
			_, _, done, changed := j.since(math.MaxInt)
			if done {
				break
			}
			select {
			case <-changed:
			case <-time.After(time.Until(deadline)):
				return
			}
		}
	}
}

// tomlString quotes s as a TOML basic string, which is how -c reads a value.
func tomlString(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range s {
		switch {
		case r == '"' || r == '\\':
			b.WriteByte('\\')
			b.WriteRune(r)
		case r == '\n':
			b.WriteString(`\n`)
		case r == '\t':
			b.WriteString(`\t`)
		case r < 0x20 || r == 0x7f:
			fmt.Fprintf(&b, `\u%04X`, r)
		default:
			b.WriteRune(r)
		}
	}
	b.WriteByte('"')
	return b.String()
}

// agentImage is an image a question carries, kept in the attachments folder (attachments.go): its
// path, the URL showing it and its type.
type agentImage struct {
	Path string `json:"path"`
	URL  string `json:"url"`
	Type string `json:"type"`
}

// agentKit is what a claude turn may use: its built-in tools (--tools), the rules it uses them by
// without asking (--allowedTools) and those refused (--disallowedTools), the plugins it loads, the
// names of the skills it may invoke, and the skills left out, each with why.
type agentKit struct {
	tools, allowed, denied []string
	plugins                []agentPlugin
	skills                 []string
	left                   []agentLeft
}

// skillWhy is why the turn may not invoke the skill s, its allow rules being allowed: "" for a skill it
// may.
func (k agentKit) skillWhy(s agentSkill, allowed []string) string {
	switch {
	case s.never != "":
		return s.never
	case s.manual:
		return "the model cannot invoke it (disable-model-invocation)"
	}
	for _, g := range s.grants {
		if !k.harmless(g, allowed) {
			return "its allowed-tools grants " + g + ", which the agent's rules do not allow"
		}
	}
	return ""
}

// harmless reports whether an entry of a skill's allowed-tools grants nothing the turn's rules refuse:
// a built-in tool the turn lacks or denies whole; the bare tool, or exactly the rule, the turn
// allows; a tool or server of a loaded plugin's MCP server the turn allows. Skill is among the tools
// of a turn that allows a skill, so only a Skill rule the turn has is harmless.
func (k agentKit) harmless(grant string, allowed []string) bool {
	m := agentGrantRe.FindStringSubmatch(grant)
	if m == nil {
		return false
	}
	tool := m[1]
	if strings.HasPrefix(tool, "mcp__") {
		for _, p := range k.plugins {
			for _, s := range p.servers {
				if rule := agentMCPRule(p.name, s); tool == rule || strings.HasPrefix(tool, rule+"__") {
					return slices.Contains(allowed, rule)
				}
			}
		}
		return false
	}
	switch {
	case tool == "Skill":
		return slices.Contains(allowed, grant)
	case !slices.Contains(k.tools, tool), slices.Contains(k.denied, tool):
		return true
	}
	return slices.Contains(allowed, grant) || slices.Contains(allowed, tool)
}

// servers reports whether a plugin the kit loads declares MCP servers, which --strict-mcp-config
// would drop.
func (k agentKit) servers() bool {
	return slices.ContainsFunc(k.plugins, func(p agentPlugin) bool { return len(p.servers) > 0 })
}

// permissions are the flags of what the turn may do: --restricted, mode (its --permission-mode and
// what goes with it), --strict-mcp-config unless a plugin brings MCP servers, and --tools.
func (k agentKit) permissions(mode ...string) []string {
	args := append([]string{"--restricted"}, mode...)
	if !k.servers() {
		args = append(args, "--strict-mcp-config")
	}
	return append(args, "--tools", strings.Join(k.tools, ","))
}

// pluginArgs load the kit's plugins: --plugin-dir and --add-dir of each one's folder, absolute.
func (k agentKit) pluginArgs() []string {
	var args []string
	for _, p := range k.plugins {
		args = append(args, "--plugin-dir", p.dir, "--add-dir", p.dir)
	}
	return args
}

// agentLeft is a plugin or a skill left out, and why.
type agentLeft struct{ name, why string }

// agentPlugin is a plugin a turn loads: the entry of agent_plugins that names it, its name as its
// manifest gives it, its folder, the MCP servers it declares, its skills, and its commands that a
// skill's name could name, each read as a skill (its folder its file from the plugin's folder).
type agentPlugin struct {
	entry, name, dir string
	servers          []string
	skills, commands []agentSkill
}

// agentSkill is a plugin's skill as its SKILL.md says: its name (the frontmatter's, else its
// folder's) and its folder's name, whether the model cannot invoke it, why no turn may (never), and
// the entries of its allowed-tools.
type agentSkill struct {
	name, folder string
	manual       bool
	never        string
	grants       []string
}

// invoked are the names plugin's skill is invoked by: <plugin>:<name>, and <plugin>:<folder> where
// they differ.
func (s agentSkill) invoked(plugin string) []string {
	out := []string{plugin + ":" + s.name}
	if s.folder != s.name {
		out = append(out, plugin+":"+s.folder)
	}
	return out
}

// claudeImage is an image a turn sends claude: its type and its bytes.
type claudeImage struct {
	mediaType string
	data      []byte
}

// claudeImageSource is an image block's image, in base64.
type claudeImageSource struct {
	Type      string `json:"type"`
	MediaType string `json:"media_type"`
	Data      string `json:"data"`
}

// claudeInputBlock is a block of a user message: an image, or text.
type claudeInputBlock struct {
	Type   string             `json:"type"`
	Source *claudeImageSource `json:"source,omitempty"`
	Text   string             `json:"text,omitempty"`
}

// claudeInputLine is the line claude -p --input-format stream-json reads on stdin: a user message, as
// the Agent SDK sends one.
type claudeInputLine struct {
	Type            string             `json:"type"`
	Message         claudeInputMessage `json:"message"`
	ParentToolUseID *string            `json:"parent_tool_use_id"`
	SessionID       string             `json:"session_id"`
}

// claudeInputMessage is a message of the line: its role, the user's, and its blocks.
type claudeInputMessage struct {
	Role    string             `json:"role"`
	Content []claudeInputBlock `json:"content"`
}

// claudeRun is one run of claude -p: its whole command line, where and with what environment it
// runs, how long it may take, the status once it is up, the conversation it runs in, and what it
// reads on stdin (nil for nothing).
type claudeRun struct {
	argv, env []string
	dir       string
	timeout   time.Duration
	started   string
	sessionID string
	stdin     []byte
}

// codexEvent is a line of codex exec --json, as far as codexStream reads it: thread.started,
// turn.started, turn.completed, turn.failed, item.started, item.updated, item.completed or error.
type codexEvent struct {
	Type     string          `json:"type"`
	ThreadID string          `json:"thread_id"`
	Message  string          `json:"message"`
	Error    json.RawMessage `json:"error"` // turn.failed's {message}
	Item     codexItem       `json:"item"`
}

// codexItem is an item of a turn: an agent_message or reasoning (its text), a command_execution, a
// file_change, an mcp_tool_call, a web_search, a todo_list or an error.
type codexItem struct {
	ID      string `json:"id"`
	Type    string `json:"type"`
	Text    string `json:"text"`
	Command string `json:"command"`
	Query   string `json:"query"`
	Server  string `json:"server"`
	Tool    string `json:"tool"`
	Message string `json:"message"`
	Changes []struct {
		Path string `json:"path"`
		Kind string `json:"kind"`
	} `json:"changes"`
}

// codexStream turns codex exec's JSONL events into job events: the commands, searches and tool calls
// as tool events, worded as claude's are, the headings of its reasoning as status, and its messages
// as text. It keeps the thread's id, the last message, and how the turn ended.
type codexStream struct {
	job     *walkJob
	root    string
	started string // the status once codex is up
	thread  string
	begun   bool   // codex reported the thread started
	done    bool   // the turn completed
	failure string // why the turn failed, as turn.failed or the last error said
	last    string // the agent's last message
	wrote   bool   // text was sent
	tools   map[string]bool
}

// line reads one line. Anything before its first '{' is dropped: the login shell's terminal escapes
// can precede the first. A field of an unexpected type leaves the others read.
func (st *codexStream) line(raw []byte) {
	i := bytes.IndexByte(raw, '{')
	if i < 0 {
		return
	}
	var ev codexEvent
	if err := json.Unmarshal(raw[i:], &ev); err != nil {
		var typeErr *json.UnmarshalTypeError
		if !errors.As(err, &typeErr) {
			return
		}
	}
	switch ev.Type {
	case "thread.started":
		if codexThreadRe.MatchString(ev.ThreadID) {
			st.thread = ev.ThreadID
		}
		st.begun = true
		st.job.status(st.started)
	case "turn.completed":
		st.done = true
	case "turn.failed":
		st.failure = cmp.Or(codexMessage(ev.Error), "the turn failed")
	case "error":
		if msg := strings.TrimSpace(ev.Message); msg != "" {
			st.failure = msg
			st.job.status(textSnippet(msg))
		}
	case "item.started", "item.updated", "item.completed":
		st.item(ev.Type == "item.completed", ev.Item)
	}
}

// item reads an item as it starts, changes or completes: a command or a tool call shows as it
// starts, the rest once complete.
func (st *codexStream) item(completed bool, it codexItem) {
	switch it.Type {
	case "agent_message":
		if completed {
			st.text(it.Text)
		}
	case "reasoning":
		if h := codexHeading(it.Text); completed && h != "" {
			st.job.status(h)
		}
	case "command_execution":
		st.tool(it.ID, codexCommandEvent(st.root, it.Command))
	case "mcp_tool_call":
		st.tool(it.ID, walkEvent{Type: "tool", Name: strings.Trim(it.Server+"."+it.Tool, ".")})
	case "web_search":
		if completed {
			st.tool(it.ID, walkEvent{Type: "tool", Name: "WebSearch", Detail: textSnippet(it.Query)})
		}
	case "file_change":
		if completed && !st.tools[it.ID] {
			st.tools[it.ID] = true
			for _, ch := range it.Changes {
				st.job.emit(walkEvent{Type: "tool", Name: "Edit", Detail: textSnippet(codexRel(st.root, ch.Path))})
			}
		}
	case "error":
		if msg := strings.TrimSpace(it.Message); completed && msg != "" {
			st.job.status(textSnippet(msg))
		}
	}
}

// tool sends an item's tool event once.
func (st *codexStream) tool(id string, ev walkEvent) {
	if id != "" {
		if st.tools[id] {
			return
		}
		st.tools[id] = true
	}
	st.job.emit(ev)
}

// text sends a message of the agent, a blank line apart from the one before.
func (st *codexStream) text(s string) {
	if strings.TrimSpace(s) == "" {
		return
	}
	st.last = s
	if st.wrote {
		s = "\n\n" + s
	}
	st.wrote = true
	st.job.emit(walkEvent{Type: "text", Delta: s})
}

// lineWriter calls line with each line written to it, without the newline.
type lineWriter struct {
	buf  []byte
	line func([]byte)
}

func (w *lineWriter) Write(p []byte) (int, error) {
	w.buf = append(w.buf, p...)
	start := 0
	for {
		i := bytes.IndexByte(w.buf[start:], '\n')
		if i < 0 {
			break
		}
		w.line(w.buf[start : start+i])
		start += i + 1
	}
	w.buf = append(w.buf[:0], w.buf[start:]...)
	return len(p), nil
}

// flush passes on a last line that has no newline.
func (w *lineWriter) flush() {
	if len(w.buf) > 0 {
		w.line(w.buf)
		w.buf = nil
	}
}

// tailWriter keeps the end of what is written to it: claude's stderr, for error messages.
type tailWriter struct{ buf []byte }

func (t *tailWriter) Write(p []byte) (int, error) {
	t.buf = append(t.buf, p...)
	if len(t.buf) > 2*walkStderrTail {
		t.buf = append([]byte(nil), t.buf[len(t.buf)-walkStderrTail:]...)
	}
	return len(p), nil
}

// String is the last three lines written, without terminal escapes.
func (t *tailWriter) String() string {
	var lines []string
	for line := range strings.SplitSeq(walkEscapeRe.ReplaceAllString(string(t.buf), ""), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			lines = append(lines, line)
		}
	}
	return strings.Join(lines[max(0, len(lines)-3):], " / ")
}

// walkEvent is one event of a job: status, tool, text or done. Path and Glob are set on the tool
// events of searches, OK, Finishable, SessionID and GeneratedAt on done only.
type walkEvent struct {
	Type       string `json:"type"`
	Text       string `json:"text,omitempty"`
	Name       string `json:"name,omitempty"`
	Detail     string `json:"detail,omitempty"`
	Path       string `json:"path,omitempty"`
	Glob       string `json:"glob,omitempty"`
	Delta      string `json:"delta,omitempty"`
	OK         *bool  `json:"ok,omitempty"`
	Error      string `json:"error,omitempty"`
	Finishable bool   `json:"finishable,omitempty"` // a failed generation's run that POST /api/walkthrough/finish can resume
	Tour       *tour  `json:"tour,omitempty"`
	Encoded    string `json:"encoded,omitempty"`
	// a generation's walkthrough, as recorded: the conversation that wrote it and when
	SessionID   string     `json:"sessionId,omitempty"`
	GeneratedAt *time.Time `json:"generatedAt,omitempty"`
	Answer      string     `json:"answer,omitempty"`
}

// walkJob is a generation or a question: claude at work, and the events it produced so far; a
// generation's target is what it writes a walkthrough of.
type walkJob struct {
	id, kind, project string
	target            walkTarget
	cancel            context.CancelFunc

	mu      sync.Mutex
	events  [][]byte // JSON, in order; done is the last
	done    bool
	changed chan struct{} // closed and replaced when an event is added
}

func (j *walkJob) emit(ev walkEvent) {
	data, err := json.Marshal(ev)
	if err != nil {
		return
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.done || ev.Type == "text" && len(j.events) >= walkMaxEvents {
		return
	}
	j.events = append(j.events, data)
	if ev.Type == "done" {
		j.done = true
	}
	close(j.changed)
	j.changed = make(chan struct{})
}

func (j *walkJob) status(text string) { j.emit(walkEvent{Type: "status", Text: text}) }

// since returns the events after the first n (n clamped to those there are), whether the job is
// done, and a channel closed when the next event comes.
func (j *walkJob) since(n int) (int, [][]byte, bool, <-chan struct{}) {
	j.mu.Lock()
	defer j.mu.Unlock()
	n = min(max(n, 0), len(j.events))
	return n, j.events[n:len(j.events):len(j.events)], j.done, j.changed
}

// ref names a job in the routes' answers: its id and kind, and for a generation of a walkthrough of
// code what it tours, its mode, conversation, answer and topic.
func (j *walkJob) ref() map[string]string {
	ref := map[string]string{"job": j.id, "kind": j.kind}
	if j.target.Mode == walkModeCode {
		ref["mode"], ref["conversation"], ref["answer"], ref["topic"] = j.target.Mode, j.target.Conversation, j.target.Answer, j.target.Topic
	}
	return ref
}

// walkResult is how a turn ended: the conversation's id and the final answer, and what claude's
// result line said of the run: its price in US dollars, how long it took and how many turns it
// took (codex reports none of them). begun is set once the agent started the conversation, also for
// a turn that failed after: the next turn resumes it.
type walkResult struct {
	sessionID, text string
	begun           bool
	costUSD         float64
	durationMs      int64
	turns           int
}

// walkTarget is what a walkthrough is of: the project's changes, its zero value, or for a
// walkthrough of code (walkModeCode) the answer of a question's conversation whose code it tours,
// with its topic, the question that answer answers.
type walkTarget struct {
	Mode         string `json:"mode,omitempty"`
	Conversation string `json:"conversation,omitempty"`
	Answer       string `json:"answer,omitempty"`
	Topic        string `json:"topic,omitempty"`
}

// same reports whether two targets are of the same walkthrough, whatever their topics.
func (t walkTarget) same(o walkTarget) bool {
	return t.Mode == o.Mode && t.Conversation == o.Conversation && t.Answer == o.Answer
}

// walkTimeout is the error of a turn its time limit cut off: "claude did not finish within 20m0s".
type walkTimeout struct {
	agent string
	limit time.Duration
}

func (e walkTimeout) Error() string {
	return fmt.Sprintf("%s did not finish within %s", e.agent, e.limit)
}

// agentConnectorsEnv keeps the claude.ai connectors (mail, chat, drive, calendar: tools that write)
// out of a turn, which --restricted alone may let in; Workbench sets it, never the settings it
// forwards.
const agentConnectorsEnv = "ENABLE_CLAUDEAI_MCP_SERVERS"

// agentGateOnlyDenied are the commands a kind with no shell of its own refuses once the gate brings
// one: git and gh, whose reads Claude Code allows unasked and the gate stands in for, and those that
// acceptEdits allows in its folders.
var agentGateOnlyDenied = []string{"Bash(git:*)", "Bash(gh:*)", "Bash(rm:*)", "Bash(rmdir:*)", "Bash(mv:*)", "Bash(cp:*)", "Bash(sed:*)",
	"Bash(mkdir:*)", "Bash(touch:*)"}

// agentGrantRe is an entry of a skill's allowed-tools: a tool, or a tool and its rule's spec.
var agentGrantRe = regexp.MustCompile(`^(mcp__[A-Za-z0-9_.*-]+|[A-Za-z][A-Za-z0-9_]*)(\(.*\))?$`)

// agentNoBrowser opens nothing for the agent's gh: its --web runs true, a command that does
// nothing, instead of a browser.
const agentNoBrowser = "GH_BROWSER=true"

var codexFullSettings = []string{"sandbox_workspace_write.network_access=true"}

// codexFullWrite is the sandbox of a codex turn with full access: workspace-write with the network
// for its commands and /tmp writable (codexFullSettings).
const codexFullWrite = "workspace-write+network"

// codexListTimeout bounds codex mcp list, which reads codex's config and starts no model.
const codexListTimeout = 30 * time.Second

// codexShells are the shells whose -lc script codex runs a command through.
var codexShells = []string{"bash", "zsh", "sh"}

// codexThreadRe is a thread's id as codex reports it (a UUID), which never reads as an option.
var codexThreadRe = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z_.:-]{0,127}$`)

const codexWorkspaceWrite = "workspace-write"

var errWalkCancelled = errors.New("cancelled")

var walkDenied = []string{"Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch"}

// walkEscapeRe matches terminal escapes: CSI sequences and OSC strings.
var walkEscapeRe = regexp.MustCompile(`\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\a\x1b]*(?:\a|\x1b\\))`)

const walkMaxEvents = 20000 // text deltas beyond this are dropped; done has the whole answer

const walkModeCode = "code"

const walkPing = 15 * time.Second // between keepalive comments on an idle event stream

const walkStderrTail = 8 << 10

// agentHost is what the features below the Agent tab ask of it: the conversations whose cards they
// apply, the short Claude runs they borrow, the answers walkthroughs tour, and what a workspace's end
// takes with it. agent.go's *agents is the one each server has, kept in agentsBySrv.
type agentHost interface {
	ofWorkspace(root string) []agentSummary
	stopTurns(ids []string)
	drop(ids []string)
	noteTidy(at time.Time, cost float64)
	textRun(ctx context.Context, c textCall) (walkResult, error)
	tidyDir() string
	answered(id, msg, root string) (agentAnswered, int, error)
	convScope(conv string) (writeScope, bool)
	runningIn(inside func(root string) bool) []string
	applyWrite(w http.ResponseWriter, r *http.Request, action string, write func(ctx context.Context, body []byte) writeDone)
	clock() time.Time   // now, by the Agent tab's clock
	baseEnv() []string  // the environment its turns start from
	launcher() []string // the argv prefix that runs claude, as its turns run it
}

// agentHostOf is the server's Agent tab; nil where the agent routes are off.
func agentHostOf(s *server) agentHost {
	if a, ok := agentsBySrv.Load(s); ok {
		return a.(agentHost)
	}
	return nil
}

// applyCardWrite runs a write route for the Agent tab card it applies (agentapply.go's applyWrite),
// failing while the server has no Agent tab, whose cards every write applies.
func applyCardWrite(w http.ResponseWriter, r *http.Request, s *server, action string, write func(ctx context.Context, body []byte) writeDone) {
	if a := agentHostOf(s); a != nil {
		a.applyWrite(w, r, action, write)
		return
	}
	writeFailure(w, http.StatusServiceUnavailable, "", errors.New("the Agent tab is off on this server, and a write applies one of its cards"))
}
