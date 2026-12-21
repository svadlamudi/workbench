//go:build darwin || linux

package terminal

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/httpx"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/transcript"
)

const (
	convDefault  = 40        // messages a transcript request returns unless it asks for another number
	convMax      = 200       // and at most
	convWindow   = 256 << 10 // the first read's window from the end, which grows 4x until it holds them
	convText     = 6000      // runes kept of a message's text
	convDetail   = 200       // runes kept of a tool call's detail
	convTools    = 40        // tool calls kept per message, the latest
	maxMentions  = 20        // pull requests a transcript answer lists, the latest mentioned first
	keepMentions = 200       // distinct pull requests remembered per transcript
	scanChunk    = 1 << 20   // what a scan for pull request links reads at a time
	mentionsIdle = 30 * time.Minute
	focusTimeout = 10 * time.Second
)

var (
	errNoTranscript = errors.New("no transcript of that session under claude_projects_dir")
	prMentionRe     = regexp.MustCompile(`https://[A-Za-z0-9.-]+/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/pull/[0-9]+`)
	commandNameRe   = regexp.MustCompile(`(?s)<command-name>(.*?)</command-name>`)
	commandArgsRe   = regexp.MustCompile(`(?s)<command-args>(.*?)</command-args>`)
)

// The AppleScripts of Show in: iTerm2's session selected by its unique id, Terminal's tab by its
// tty. Each takes what it looks for as its argument, never as script text, brings its app to the
// front, and says whether it found the session.
var (
	itermFocusScript = []string{
		`on run argv`,
		`tell application id "` + iTermBundle + `"`,
		`activate`,
		`repeat with w in windows`,
		`repeat with t in tabs of w`,
		`repeat with s in sessions of t`,
		`if unique id of s is item 1 of argv then`,
		`select w`,
		`select t`,
		`select s`,
		`return "found"`,
		`end if`,
		`end repeat`,
		`end repeat`,
		`end repeat`,
		`end tell`,
		`return "missing"`,
		`end run`,
	}
	terminalFocusScript = []string{
		`on run argv`,
		`tell application id "` + terminalBundle + `"`,
		`activate`,
		`repeat with w in windows`,
		`repeat with t in tabs of w`,
		`if tty of t is item 1 of argv then`,
		`set selected tab of w to t`,
		`set index of w to 1`,
		`return "found"`,
		`end if`,
		`end repeat`,
		`end repeat`,
		`end tell`,
		`return "missing"`,
		`end run`,
	}
)

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerSessionDetail) }

func registerSessionDetail(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	sd := newSessionDetail(s)
	mux.HandleFunc("GET /api/sessions/transcript", sd.handleTranscript)
	mux.HandleFunc("POST /api/sessions/focus", sd.handleFocus)
}

// sessionDetail serves the session panel, keeping the transcript index and what each transcript's
// scan for pull request links found.
type sessionDetail struct {
	s     *serverpkg.Server
	panes func(ctx context.Context, socket string) ([]board.TmuxPane, error)
	table func(ctx context.Context) (string, error)                // the ps table hosts are read from
	run   func(ctx context.Context, argv []string) (string, error) // runs a Show in command
	now   func() time.Time

	mu       sync.Mutex
	index    transcript.TranscriptIndex
	mentions map[string]*prMentions // by transcript path
}

func newSessionDetail(s *serverpkg.Server) *sessionDetail {
	return &sessionDetail{s: s, panes: ListTmuxPanes, table: PsHostTable, run: runFocus, now: time.Now,
		mentions: map[string]*prMentions{}}
}

// ---- the conversation ----

// conversation is GET /api/sessions/transcript's answer.
type conversation struct {
	ID       string        `json:"id"`
	CWD      string        `json:"cwd,omitempty"`
	Messages []ConvMessage `json:"messages"`
	More     bool          `json:"more,omitempty"` // older messages were left out
	PRs      []string      `json:"prs"`
	Size     int64         `json:"size"`
	Modified string        `json:"modified"`
}

// ConvMessage is a prompt, a reply (its text, then the tools it called) or a note such as a
// compaction.
type ConvMessage struct {
	Role      string     `json:"role"` // user, assistant or note
	Text      string     `json:"text,omitempty"`
	Truncated bool       `json:"truncated,omitempty"` // the text was cut at convText runes
	Tools     []convTool `json:"tools,omitempty"`
	ToolsMore int        `json:"toolsMore,omitempty"` // earlier tool calls left out
	At        string     `json:"at,omitempty"`
}

type convTool struct {
	Name   string `json:"name"`
	Detail string `json:"detail,omitempty"`
}

// handleTranscript is GET /api/sessions/transcript?id&limit: the last limit messages (default 40,
// at most 200) of the session's conversation, the pull requests it mentions, and the transcript's
// size and modification time. A request naming that size and time (size, modified) gets {id,
// unchanged: true, size, modified} instead. The id is looked up in the index of
// claude_projects_dir: no request names a file.
func (sd *sessionDetail) handleTranscript(w http.ResponseWriter, r *http.Request) {
	id := r.FormValue("id")
	if !UUIDRe.MatchString(id) {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("not a claude session id: %q", id))
		return
	}
	limit := convDefault
	if v := r.FormValue("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > convMax {
			httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad limit %q, want 1 to %d", v, convMax))
			return
		}
		limit = n
	}
	path, err := sd.transcriptPath(id)
	if err != nil {
		httpx.HTTPErr(w, http.StatusNotFound, err)
		return
	}
	f, err := os.Open(path)
	if err != nil {
		httpx.HTTPErr(w, http.StatusNotFound, errNoTranscript)
		return
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		httpx.HTTPErr(w, http.StatusNotFound, errNoTranscript)
		return
	}
	size, modified := fi.Size(), fi.ModTime().UTC().Format(time.RFC3339Nano)
	if r.FormValue("size") == strconv.FormatInt(size, 10) && r.FormValue("modified") == modified {
		httpx.WriteJSON(w, map[string]any{"id": id, "unchanged": true, "size": size, "modified": modified})
		return
	}
	c := readConversation(f, size, limit)
	c.ID, c.Size, c.Modified = id, size, modified
	c.PRs = sd.prsOf(path, f, fi)
	httpx.WriteJSON(w, c)
}

// transcriptPath finds a session's transcript through the index of claude_projects_dir, which lists
// regular files only, and takes it only when it is inside that dir once symlinks are resolved.
func (sd *sessionDetail) transcriptPath(id string) (string, error) {
	root := sd.s.Cfg.EffectiveClaudeProjectsDir()
	sd.mu.Lock()
	sd.index.Refresh(root)
	path := sd.index.ByID[id]
	sd.mu.Unlock()
	if path == "" {
		return "", errNoTranscript
	}
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", errNoTranscript
	}
	real, err := filepath.EvalSymlinks(path)
	if err != nil || !Within(realRoot, real) {
		return "", errNoTranscript
	}
	return real, nil
}

// readConversation reads the end of a transcript, widening the window until it holds more than
// limit messages, within TranscriptMaxTail, and returns the last limit of them.
func readConversation(f *os.File, size int64, limit int) conversation {
	for win := int64(convWindow); ; win = min(win*4, transcript.TranscriptMaxTail) {
		off := max(size-win, 0)
		buf := make([]byte, size-off)
		n, _ := f.ReadAt(buf, off)
		buf = buf[:n]
		if off > 0 { // the window starts inside a line
			if i := bytes.IndexByte(buf, '\n'); i >= 0 {
				buf = buf[i+1:]
			} else {
				buf = nil
			}
		}
		var b ConvBuilder
		if end := bytes.LastIndexByte(buf, '\n'); end >= 0 {
			for line := range bytes.SplitSeq(buf[:end], []byte("\n")) {
				b.Add(line)
			}
		}
		if off == 0 || len(b.Msgs) > limit || win >= transcript.TranscriptMaxTail {
			msgs := append([]ConvMessage{}, b.Msgs[max(0, len(b.Msgs)-limit):]...)
			for i := range msgs {
				msgs[i].Text, msgs[i].Truncated = textx.CutRunes(msgs[i].Text, convText)
			}
			return conversation{CWD: b.cwd, Messages: msgs, More: off > 0 || len(b.Msgs) > limit}
		}
	}
}

// convLine is the part of a transcript line the panel reads.
type convLine struct {
	Type        string `json:"type"`
	Subtype     string `json:"subtype"`
	Timestamp   string `json:"timestamp"`
	IsSidechain bool   `json:"isSidechain"`
	IsMeta      bool   `json:"isMeta"`
	CWD         string `json:"cwd"`
	Origin      *struct {
		Kind string `json:"kind"` // human, or what else wrote the prompt: task-notification, peer…
	} `json:"origin"`
	Message *struct {
		Content json.RawMessage `json:"content"`
	} `json:"message"`
}

type convBlock struct {
	Type  string          `json:"type"`
	Text  string          `json:"text"`
	Name  string          `json:"name"`
	Input json.RawMessage `json:"input"`
}

// ConvBuilder turns transcript lines into the panel's messages: the user's prompts, and of each
// reply its text and then the tools it called. Tool results, thinking, meta prompts (a skill's
// text, hook feedback), notifications and subagent entries are left out.
type ConvBuilder struct {
	Msgs []ConvMessage `json:"-"`
	cwd  string
}

// continuedPrefix starts the prompt of a conversation continued after its context ran out.
const continuedPrefix = "This session is being continued from a previous conversation"

func (b *ConvBuilder) Add(line []byte) {
	if len(bytes.TrimSpace(line)) == 0 {
		return
	}
	l, err := httpx.DecodeLoose[convLine](line)
	if err != nil || l.IsSidechain {
		return
	}
	if l.CWD != "" {
		b.cwd = l.CWD
	}
	switch l.Type {
	case "user":
		if !l.IsMeta && l.Message != nil && (l.Origin == nil || l.Origin.Kind == "" || l.Origin.Kind == "human") {
			b.user(l)
		}
	case "assistant":
		if l.Message != nil {
			b.assistant(l)
		}
	case "system":
		if l.Subtype == "compact_boundary" {
			b.Msgs = append(b.Msgs, ConvMessage{Role: "note", Text: "Conversation compacted", At: l.Timestamp})
		}
	}
}

func (b *ConvBuilder) user(l convLine) {
	text, ok := promptText(l.Message.Content)
	if !ok {
		return
	}
	note := ""
	switch {
	case text == "", strings.HasPrefix(text, "<local-command-"), strings.HasPrefix(text, "<task-notification>"):
		return
	case strings.HasPrefix(text, "[Request interrupted by user"):
		note = "Interrupted"
	case strings.HasPrefix(text, continuedPrefix):
		note = "Continued from an earlier conversation"
	case strings.Contains(text, "<command-name>"): // a slash command, as typed
		if m := commandNameRe.FindStringSubmatch(text); m != nil {
			text = strings.TrimSpace(strings.TrimSpace(m[1]) + " " + tagText(commandArgsRe, text))
		}
	}
	if note != "" {
		b.Msgs = append(b.Msgs, ConvMessage{Role: "note", Text: note, At: l.Timestamp})
		return
	}
	b.Msgs = append(b.Msgs, ConvMessage{Role: "user", Text: text, At: l.Timestamp})
}

// promptText is a user entry's text; false for an entry of tool results only.
func promptText(raw json.RawMessage) (string, bool) {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return strings.TrimSpace(s), true
	}
	var blocks []convBlock
	_ = json.Unmarshal(raw, &blocks)
	var parts []string
	other := false
	for _, bl := range blocks {
		switch bl.Type {
		case "text":
			if t := strings.TrimSpace(bl.Text); t != "" {
				parts = append(parts, t)
			}
		case "tool_result":
		default:
			other = true
		}
	}
	return strings.Join(parts, "\n\n"), len(parts) > 0 || other
}

func (b *ConvBuilder) assistant(l convLine) {
	var blocks []convBlock
	if json.Unmarshal(l.Message.Content, &blocks) != nil {
		var s string
		if json.Unmarshal(l.Message.Content, &s) != nil {
			return
		}
		blocks = []convBlock{{Type: "text", Text: s}}
	}
	for _, bl := range blocks {
		switch bl.Type {
		case "text":
			t := strings.TrimSpace(bl.Text)
			if t == "" {
				continue
			}
			if m := b.last(); m != nil && m.Role == "assistant" && len(m.Tools) == 0 && m.ToolsMore == 0 {
				if len(m.Text) < 4*convText { // cut to convText runes at the end
					m.Text += "\n\n" + t
				}
				continue
			}
			b.Msgs = append(b.Msgs, ConvMessage{Role: "assistant", Text: t, At: l.Timestamp})
		case "tool_use":
			m := b.last()
			if m == nil || m.Role != "assistant" {
				b.Msgs = append(b.Msgs, ConvMessage{Role: "assistant", At: l.Timestamp})
				m = b.last()
			}
			m.Tools = append(m.Tools, convTool{Name: bl.Name, Detail: toolDetail(bl.Name, bl.Input)})
			if extra := len(m.Tools) - convTools; extra > 0 {
				m.Tools, m.ToolsMore = slices.Delete(m.Tools, 0, extra), m.ToolsMore+extra
			}
		}
	}
}

func (b *ConvBuilder) last() *ConvMessage {
	if len(b.Msgs) == 0 {
		return nil
	}
	return &b.Msgs[len(b.Msgs)-1]
}

// toolDetail says what a tool call works on, in a line: the command a Bash call describes or runs,
// the file a Read or Edit names, a search's pattern, a fetch's address; for other tools the first of
// the inputs that usually say it. A question to the user is kept whole, not cut to a line.
func toolDetail(name string, input json.RawMessage) string {
	var in map[string]any
	if json.Unmarshal(input, &in) != nil {
		return ""
	}
	str := func(keys ...string) string {
		for _, k := range keys {
			if s, ok := in[k].(string); ok && strings.TrimSpace(s) != "" {
				return s
			}
		}
		return ""
	}
	var d string
	switch name {
	case "Bash":
		d = cmp.Or(str("description"), str("command"))
	case "Grep":
		d = str("pattern")
		if p := str("path"); p != "" {
			d += " in " + p
		}
	case "AskUserQuestion":
		if qs, ok := in["questions"].([]any); ok && len(qs) > 0 {
			if q, ok := qs[0].(map[string]any); ok {
				d, _ = q["question"].(string)
			}
		}
	case "TodoWrite":
		if todos, ok := in["todos"].([]any); ok {
			d = textx.CountNoun(len(todos), "todo")
		}
	default:
		d = str("file_path", "notebook_path", "url", "query", "pattern", "description", "skill", "command", "prompt", "key", "path", "name", "action")
	}
	if name == "AskUserQuestion" {
		// a question to the user is read whole: the feed pins it, every line
		d, _ = textx.CutRunes(strings.TrimSpace(d), convText)
		return d
	}
	d, _ = textx.CutRunes(textx.HeadLine(d), convDetail)
	return d
}

// tagText is the trimmed text of a pattern's first group in s, "" when it does not match.
func tagText(re *regexp.Regexp, s string) string {
	if m := re.FindStringSubmatch(s); m != nil {
		return strings.TrimSpace(m[1])
	}
	return ""
}

// ---- pull requests mentioned ----

// prMentions is what the scan of a transcript for pull request links found, and how far it read.
type prMentions struct {
	fi   os.FileInfo
	size int64    // scanned through here, the end of the last complete line
	urls []string // distinct, the one mentioned last at the end
	used time.Time
}

// prsOf returns the pull requests a transcript mentions, the one mentioned last first: the links in
// any of its lines (a prompt, a reply, gh's output in a tool result, Claude's pr-link lines). A
// transcript grows by appends, so each request scans what was appended since the one before.
func (sd *sessionDetail) prsOf(path string, f *os.File, fi os.FileInfo) []string {
	sd.mu.Lock()
	defer sd.mu.Unlock()
	now := sd.now()
	for p, m := range sd.mentions {
		if now.Sub(m.used) > mentionsIdle {
			delete(sd.mentions, p)
		}
	}
	m := sd.mentions[path]
	if m == nil || !os.SameFile(m.fi, fi) || fi.Size() < m.size {
		m = &prMentions{}
		sd.mentions[path] = m
	}
	m.fi, m.used = fi, now
	m.scan(f, fi.Size())
	out := []string{}
	for i := len(m.urls) - 1; i >= 0 && len(out) < maxMentions; i-- {
		out = append(out, m.urls[i])
	}
	return out
}

// scan reads the complete lines from where the last scan stopped to size; a line still being
// written is read next time.
func (m *prMentions) scan(f *os.File, size int64) {
	for want := int64(scanChunk); m.size < size; {
		buf := make([]byte, min(want, size-m.size))
		n, err := f.ReadAt(buf, m.size)
		buf = buf[:n]
		nl := bytes.LastIndexByte(buf, '\n')
		switch {
		case nl >= 0:
			m.find(buf[:nl])
			m.size += int64(nl + 1)
			want = scanChunk
		case m.size+int64(n) >= size || n == 0 || err != nil && n < len(buf):
			return
		default: // a line longer than the window
			want *= 2
		}
	}
}

func (m *prMentions) find(buf []byte) {
	if !bytes.Contains(buf, []byte("/pull/")) {
		return
	}
	for _, u := range prMentionRe.FindAll(buf, -1) {
		url := string(u)
		if !keyspkg.ValidPRURL(url) {
			continue
		}
		m.urls = append(slices.DeleteFunc(m.urls, func(x string) bool { return x == url }), url)
		if extra := len(m.urls) - keepMentions; extra > 0 {
			m.urls = slices.Delete(m.urls, 0, extra)
		}
	}
}

// ---- Show in ----

// focusResult is what POST /api/sessions/focus did.
type focusResult struct {
	OK     bool     `json:"ok"`
	Focus  string   `json:"focus"`            // exact, app or none
	App    string   `json:"app,omitempty"`    // the app brought to the front
	Found  *bool    `json:"found,omitempty"`  // exact: whether the app still had the session's tab
	Attach string   `json:"attach,omitempty"` // focus none in another tmux server: the command attaching to it
	DryRun bool     `json:"dryRun,omitempty"`
	Argv   []string `json:"argv,omitempty"` // with dryRun, the command it would have run
}

// handleFocus is POST /api/sessions/focus {pid or id}: the app a live Claude session outside
// Workbench's terminals runs in comes to the front, with the session's own tab where it can tell:
// iTerm2's session by its unique id and Terminal's tab by its tty, through AppleScript; other apps,
// JetBrains IDEs and VS Code among them, are activated by bundle id (open -b). Another tmux server
// gets nothing run, and the answer names the command attaching to it. The session must be one
// Claude's registry lists as live and no pane of the terminals runs (409 {error: "terminal", name}
// for one that does). Like reveal it only answers a browser on this machine, and with
// CB_REVEAL_DRYRUN=1 it answers the command instead of running it.
func (sd *sessionDetail) handleFocus(w http.ResponseWriter, r *http.Request) {
	if err := serverpkg.RevealCrossOrigin.Check(r); err != nil {
		httpx.HTTPErr(w, http.StatusForbidden, err)
		return
	}
	if !sd.s.LoopbackListen() || !serverpkg.LocalBrowser(r) {
		httpx.HTTPErr(w, http.StatusForbidden, errors.New("showing a session needs the browser on the machine Workbench runs on, at 127.0.0.1 or localhost"))
		return
	}
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	pid, id := 0, v.Get("id")
	if s := v.Get("pid"); s != "" {
		if pid, err = strconv.Atoi(s); err != nil || pid <= 1 {
			httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad pid %q", s))
			return
		}
	} else if !UUIDRe.MatchString(id) {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("name the session by its pid or its id"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), DashTimeout)
	defer cancel()
	var reg ClaudeRegistry
	procs := reg.Live(ctx, sd.s.Cfg.EffectiveClaudeSessionsDir(), sd.now())
	i := slices.IndexFunc(procs, func(p ledger.ClaudeProc) bool { return pid != 0 && p.PID == pid || pid == 0 && p.SessionID == id })
	if i < 0 {
		what := fmt.Sprintf("pid %d", pid)
		if pid == 0 {
			what = "conversation " + id
		}
		httpx.HTTPErr(w, http.StatusNotFound, fmt.Errorf("no live claude session with %s", what))
		return
	}
	p := &procs[i]
	panes, err := sd.panes(ctx, sd.s.Cfg.EffectiveTmuxSocket())
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	if pane := JoinPanes(procs, panes, reg.Parent)[i]; pane != nil {
		writeJSONStatus(w, http.StatusConflict, map[string]string{"error": "terminal", "name": pane.Session,
			"detail": "it runs in Workbench's terminal " + pane.Session})
		return
	}
	out, err := sd.table(ctx)
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, fmt.Errorf("cannot tell where it runs: ps: %w", err))
		return
	}
	h := hostsOf(parsePSTable(out), []int{p.PID})[p.PID].ForProc(p)
	if h == nil {
		writeJSONStatus(w, http.StatusConflict, map[string]string{"error": "unknown", "detail": "ps does not list it"})
		return
	}
	res := focusResult{OK: true, Focus: h.Focus, App: h.App, Attach: h.Attach}
	argv := focusArgv(h)
	if argv == nil {
		res.Focus = focusNone
		httpx.WriteJSON(w, res)
		return
	}
	if os.Getenv("CB_REVEAL_DRYRUN") == "1" {
		res.DryRun, res.Argv = true, argv
		httpx.WriteJSON(w, res)
		return
	}
	said, err := sd.run(context.WithoutCancel(r.Context()), argv)
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	if h.Focus == focusExact {
		found := strings.TrimSpace(said) == "found"
		res.Found = &found
	}
	httpx.WriteJSON(w, res)
}

// focusArgv is the command bringing a host's session to the front, nil when there is none. What it
// looks for goes as an argument; hostOf checked every value.
func focusArgv(h *board.SessionHost) []string {
	switch {
	case h.Focus == focusExact && h.Kind == hostITerm:
		return osascriptArgv(itermFocusScript, h.ItermSession)
	case h.Focus == focusExact && h.Kind == hostTerminal:
		return osascriptArgv(terminalFocusScript, "/dev/"+h.TTY)
	case h.Focus == FocusApp:
		return []string{"open", "-b", h.BundleID}
	}
	return nil
}

func osascriptArgv(script []string, arg string) []string {
	argv := []string{"osascript"}
	for _, line := range script {
		argv = append(argv, "-e", line)
	}
	return append(argv, arg)
}

// runFocus runs a Show in command and returns what it printed, waiting focusTimeout at most.
func runFocus(ctx context.Context, argv []string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, focusTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, argv[0], argv[1:]...).Output()
	var exit *exec.ExitError
	switch {
	case ctx.Err() != nil:
		return "", fmt.Errorf("%s did not answer", argv[0])
	case errors.As(err, &exit):
		return "", fmt.Errorf("%s failed: %s", argv[0], cmp.Or(textx.HeadLine(string(exit.Stderr)), err.Error()))
	case err != nil:
		return "", err
	}
	return string(out), nil
}

// ListTmuxPanes lists every pane of the tmux server on socket with one list-panes call; no server
// means no panes. It never starts a server. -u keeps tmux from replacing non-ASCII in titles with '_'
// when the locale is not UTF-8, as under launchd.
func ListTmuxPanes(ctx context.Context, socket string) ([]board.TmuxPane, error) {
	format := "#{" + strings.Join(TmuxPaneFields, "}\x1f#{") + "}"
	cmd := TmuxClientCmd(ctx, socket, "list-panes", "-a", "-F", format)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		msg := strings.TrimSpace(stderr.String())
		if strings.Contains(msg, "no server running") || strings.Contains(msg, "error connecting to") || strings.Contains(msg, "server exited unexpectedly") {
			return nil, nil
		}
		return nil, fmt.Errorf("tmux list-panes: %w: %s", err, msg)
	}
	return ParseTmuxPanes(socket, string(out)), nil
}

const DashTimeout = 5 * time.Second // for a request's tmux and ps calls

// JoinPanes finds each process's pane, by the strongest evidence first: the pane Claude records in
// its tmux field, the pane's process being claude itself or its parent (a shell), and last the
// transcript id Workbench tagged a Claude session with. parent gives a process's parent pid.
func JoinPanes(procs []ledger.ClaudeProc, panes []board.TmuxPane, parent func(int) int) []*board.TmuxPane {
	rounds := []func(p *ledger.ClaudeProc, t *board.TmuxPane) bool{
		func(p *ledger.ClaudeProc, t *board.TmuxPane) bool {
			session, paneID, ok := board.TmuxPaneOf(p.Tmux)
			return ok && t.Session == session && t.PaneID == paneID
		},
		func(p *ledger.ClaudeProc, t *board.TmuxPane) bool { return t.PanePID == p.PID },
		func(p *ledger.ClaudeProc, t *board.TmuxPane) bool {
			pp := parent(p.PID)
			return pp > 1 && t.PanePID == pp
		},
		func(p *ledger.ClaudeProc, t *board.TmuxPane) bool {
			return !t.Dead && PaneAgent(t) == "claude" && t.ClaudeSession != "" && t.ClaudeSession == p.SessionID
		},
	}
	out := make([]*board.TmuxPane, len(procs))
	taken := map[*board.TmuxPane]bool{}
	for _, same := range rounds {
		for i := range procs {
			for j := range panes {
				if t := &panes[j]; out[i] == nil && !taken[t] && same(&procs[i], t) {
					out[i], taken[t] = t, true
				}
			}
		}
	}
	return out
}

func ParseTmuxPanes(socket, out string) []board.TmuxPane {
	var panes []board.TmuxPane
	for line := range strings.SplitSeq(out, "\n") {
		vals := strings.Split(line, "\x1f")
		if len(vals) != len(TmuxPaneFields) {
			continue
		}
		f := map[string]string{}
		for i, name := range TmuxPaneFields {
			f[name] = vals[i]
		}
		p := board.TmuxPane{Socket: socket, Session: f["session_name"], PaneID: f["pane_id"], Workspace: f["@cb_workspace"],
			Ticket: f["@cb_ticket"], Kind: f["@cb_kind"], Role: f["@cb_role"], ClaudeSession: f["@cb_claude_session"],
			Command: f["pane_current_command"], CWD: f["pane_current_path"], Title: f["pane_title"],
			Dead: f["pane_dead"] == "1", Bell: f["window_bell_flag"] == "1",
			Active: f["window_active"] == "1" && f["pane_active"] == "1"}
		p.PanePID, _ = strconv.Atoi(f["pane_pid"])
		p.Activity, _ = strconv.ParseInt(f["window_activity"], 10, 64)
		p.Attached, _ = strconv.Atoi(f["session_attached"])
		p.Created, _ = strconv.ParseInt(f["session_created"], 10, 64)
		if p.Dead {
			p.DeadStatus, p.DeadSignal = atoiPtr(f["pane_dead_status"]), atoiPtr(f["pane_dead_signal"])
			p.DeadTime, _ = strconv.ParseInt(f["pane_dead_time"], 10, 64)
		}
		panes = append(panes, p)
	}
	return panes
}
