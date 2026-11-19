//go:build darwin || linux

package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// The agent's Codex conversations (agent.go) and the walkthroughs Codex writes (walkthrough.go): a
// turn runs codex exec headless in a read-only sandbox (a task space's in a workspace-write one held
// to its folder), and its JSONL events become the turn's events as claude's stream-json does in
// runClaude, so the page shows both agents alike. codex takes no system prompt to append: the rules
// go in as developer instructions (-c developer_instructions), on every turn, and a question's images
// as files codex reads itself (-i), on a later turn too. The model a turn leaves to codex is its
// config's, which codexConfigModel reads.

var (
	// codexEfforts are the model_reasoning_effort values the models of the codex installed (0.160.1)
	// offer; none of them takes minimal or none.
	codexEfforts = []string{"low", "medium", "high", "xhigh", "max", "ultra"}
	// codexThreadRe is a thread's id as codex reports it (a UUID), which never reads as an option.
	codexThreadRe = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z_.:-]{0,127}$`)
	// codexShells are the shells whose -lc script codex runs a command through.
	codexShells = []string{"bash", "zsh", "sh"}
	// tomlBareKey is a TOML key that needs no quotes.
	tomlBareKey = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	// termEscapeRe is a terminal escape an interactive shell may print before a command's output: OSC
	// (ended by BEL or ST) or CSI.
	termEscapeRe = regexp.MustCompile("\x1b\\][^\x07\x1b]*(?:\x07|\x1b\\\\)|\x1b\\[[0-9;?]*[ -/]*[@-~]")
)

// codexListTimeout bounds codex mcp list, which reads codex's config and starts no model.
const codexListTimeout = 30 * time.Second

// The sandboxes a turn runs codex in: read-only for the board, the Today page, the workspaces and the
// walkthroughs; workspace-write for a task space, which codex may write in.
const (
	codexReadOnly       = "read-only"
	codexWorkspaceWrite = "workspace-write"
)

// codexWriteSettings hold a workspace-write sandbox to its directory: not /tmp or $TMPDIR, which it
// would let codex write in too, and no network for the commands codex runs; codex's own web search
// is live, as every Agent tab's is (codexLive).
var codexWriteSettings = slices.Concat([]string{"sandbox_workspace_write.network_access=false", "sandbox_workspace_write.exclude_slash_tmp=true",
	"sandbox_workspace_write.exclude_tmpdir_env_var=true"}, codexLive)

// codexLive turns codex's own web search on, live, whatever its config says, for every Agent tab's
// turn; its sandbox still keeps the commands codex runs off the network.
var codexLive = []string{"web_search=" + tomlString("live")}

// codexOffline turns codex's own web search off, whatever its config says, for a walkthrough of code,
// which only reads the workspace and explains it, and a briefing, written from its snapshots alone. Its read-only sandbox already keeps the commands
// codex runs off the network.
var codexOffline = []string{"web_search=" + tomlString("disabled")}

// codexCmd is what the agent runs as codex: codex_cmd, else codex.
func (c *config) codexCmd() []string {
	if len(c.CodexCmd) == 0 {
		return []string{"codex"}
	}
	return append([]string{expandHome(c.CodexCmd[0])}, c.CodexCmd[1:]...)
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

// tomlKey is name as one TOML key: bare when it can be, else quoted.
func tomlKey(name string) string {
	if tomlBareKey.MatchString(name) {
		return name
	}
	return tomlString(name)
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

// codexServerNames reads the names out of codex mcp list --json, past any terminal escapes an
// interactive shell printed first.
func codexServerNames(out []byte) ([]string, error) {
	out = termEscapeRe.ReplaceAll(out, nil)
	i := bytes.IndexByte(out, '[')
	if i < 0 {
		return nil, errors.New("codex mcp list printed no list")
	}
	var servers []struct {
		Name string `json:"name"`
	}
	if err := json.NewDecoder(bytes.NewReader(out[i:])).Decode(&servers); err != nil {
		return nil, fmt.Errorf("codex mcp list: %w", err)
	}
	names := make([]string, 0, len(servers))
	for _, s := range servers {
		if s.Name != "" {
			names = append(names, s.Name)
		}
	}
	return names, nil
}

// codexConfigPath is codex's config file: config.toml in $CODEX_HOME, else in ~/.codex.
func codexConfigPath() string {
	return filepath.Join(cmp.Or(os.Getenv("CODEX_HOME"), expandHome("~/.codex")), "config.toml")
}

// codexConfigModel is the model a codex config.toml sets: that of the profile its profile key names,
// else its model key; "" for none. It reads the strings of top-level keys and of [profiles.<name>]
// tables a line at a time, stepping over multi-line strings, arrays and inline tables.
func codexConfigModel(data []byte) string {
	var table []string
	top, profiles := map[string]string{}, map[string]string{}
	lines := strings.Split(string(data), "\n")
	for i := 0; i < len(lines); i++ {
		line := strings.TrimSpace(lines[i])
		if name, ok := tomlTableName(line); ok {
			table = name
			continue
		}
		key, rest, ok := tomlReadKey(line)
		value, isValue := strings.CutPrefix(strings.TrimLeft(rest, " \t"), "=")
		if !ok || !isValue {
			continue
		}
		value = strings.TrimSpace(value)
		if d := value[:min(3, len(value))]; d == `"""` || d == "'''" {
			for open := value[3:]; !strings.Contains(open, d) && i+1 < len(lines); open = lines[i] {
				i++
			}
			continue
		}
		for depth := tomlDepth(value); depth > 0 && i+1 < len(lines); depth += tomlDepth(lines[i]) {
			i++
		}
		s, ok := tomlReadString(value)
		switch {
		case !ok:
		case len(table) == 0:
			top[key] = s
		case len(table) == 2 && table[0] == "profiles" && key == "model":
			profiles[table[1]] = s
		}
	}
	return cmp.Or(profiles[top["profile"]], top["model"])
}

// tomlTableName reads a table's header line, [a.b] or [[a.b]], into the parts of its name.
func tomlTableName(line string) ([]string, bool) {
	s, array := strings.CutPrefix(line, "[[")
	if !array {
		var ok bool
		if s, ok = strings.CutPrefix(line, "["); !ok {
			return nil, false
		}
	}
	var name []string
	for {
		part, rest, ok := tomlReadKey(strings.TrimLeft(s, " \t"))
		if !ok {
			return nil, false
		}
		name = append(name, part)
		s = strings.TrimLeft(rest, " \t")
		if s, ok = strings.CutPrefix(s, "."); ok {
			continue
		}
		end := "]"
		if array {
			end = "]]"
		}
		rest, ok = strings.CutPrefix(s, end)
		rest = strings.TrimSpace(rest)
		return name, ok && (rest == "" || rest[0] == '#')
	}
}

// tomlReadKey reads the key, bare or quoted, at the start of s, and what follows it.
func tomlReadKey(s string) (key, rest string, ok bool) {
	if s != "" && (s[0] == '"' || s[0] == '\'') {
		end := tomlStringEnd(s, 0)
		key, ok = tomlUnquote(s[:end])
		return key, s[end:], ok
	}
	n := 0
	for n < len(s) && (s[n] == '_' || s[n] == '-' || '0' <= s[n] && s[n] <= '9' || 'A' <= s[n] && s[n] <= 'Z' || 'a' <= s[n] && s[n] <= 'z') {
		n++
	}
	return s[:n], s[n:], n > 0
}

// tomlReadString reads a value that is one string, basic or literal, then at most a comment.
func tomlReadString(value string) (string, bool) {
	if value == "" || value[0] != '"' && value[0] != '\'' {
		return "", false
	}
	end := tomlStringEnd(value, 0)
	s, ok := tomlUnquote(value[:end])
	rest := strings.TrimSpace(value[end:])
	return s, ok && (rest == "" || rest[0] == '#')
}

// tomlStringEnd is where the string starting at s[i] ends, past its closing quote; len(s) when it
// does not close.
func tomlStringEnd(s string, i int) int {
	q := s[i]
	for j := i + 1; j < len(s); j++ {
		switch {
		case s[j] == '\\' && q == '"':
			j++
		case s[j] == q:
			return j + 1
		}
	}
	return len(s)
}

// tomlUnquote is the value of a TOML string, basic (with escapes) or literal.
func tomlUnquote(s string) (string, bool) {
	switch {
	case len(s) >= 2 && s[0] == '\'' && s[len(s)-1] == '\'':
		return s[1 : len(s)-1], true
	case len(s) >= 2 && s[0] == '"':
		v, err := strconv.Unquote(s)
		return v, err == nil
	}
	return "", false
}

// tomlDepth is how many arrays and inline tables a line of TOML leaves open, its strings and
// comment aside.
func tomlDepth(s string) int {
	depth := 0
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '"', '\'':
			i = tomlStringEnd(s, i) - 1
		case '#':
			return depth
		case '[', '{':
			depth++
		case ']', '}':
			depth--
		}
	}
	return depth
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

// codexHeading is what a summary of codex's reasoning is about: its first line, its bold heading
// unmarked, cut short.
func codexHeading(s string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(s), "\n")
	return agentLine(strings.Trim(strings.ReplaceAll(line, "**", ""), " #:"), 120)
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
