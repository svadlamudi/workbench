package transcript

import (
	"bytes"
	"cmp"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/timex"
)

// Claude Code appends each session to <projects dir>/<slug of the launch dir>/<session id>.jsonl, one
// JSON object per line: a line per message content block, tool result, hook summary and turn end,
// plus metadata lines (AI title, last prompt, permission mode, PR links) re-appended now and then.
// The dashboard reads the end of the file to tell what a session is doing.

const (
	transcriptKeep    = 64       // conversational entries kept per transcript
	transcriptWant    = 24       // conversational entries a first read looks back for
	transcriptWindow  = 64 << 10 // a first read's initial window, which grows 4x until it suffices
	transcriptTitle   = 2 << 20  // a first read stops looking further back for a title past this
	TranscriptMaxTail = 8 << 20  // and never reads more than this
)

// Where a transcript's last turn stands, from its last conversational entry.
const (
	TurnResponding  = "model-responding" // a prompt or tool result is last: the model is generating
	TurnTool        = "tool-pending"     // a tool_use has no result: it runs, or its permission prompt is open
	TurnAsking      = "asking-user"      // AskUserQuestion or ExitPlanMode has no answer
	TurnEnded       = "turn-ended"       // end_turn, the Stop hook summary or turn_duration
	TurnInterrupted = "interrupted"      // the user interrupted the turn
)

// askTools are the tools whose result is the user's answer.
var askTools = map[string]bool{"AskUserQuestion": true, "ExitPlanMode": true}

// transcriptLine is the part of a transcript line the dashboard decodes; tool inputs and results,
// thinking and file snapshots are skipped by the decoder.
type transcriptLine struct {
	Type           string `json:"type"`
	Subtype        string `json:"subtype"`
	Timestamp      string `json:"timestamp"`
	IsSidechain    bool   `json:"isSidechain"`
	RuntimeID      string `json:"session_id"`
	CWD            string `json:"cwd"`
	AITitle        string `json:"aiTitle"`
	Summary        string `json:"summary"`
	LastPrompt     string `json:"lastPrompt"`
	PermissionMode string `json:"permissionMode"`
	PRURL          string `json:"prUrl"`
	Workflows      int    `json:"pendingWorkflowCount"`
	Agents         int    `json:"pendingBackgroundAgentCount"`
	Message        *struct {
		ID         string          `json:"id"`
		StopReason string          `json:"stop_reason"`
		Content    json.RawMessage `json:"content"`
	} `json:"message"`
}

type contentBlock struct {
	Type      string `json:"type"`
	ID        string `json:"id"`
	Name      string `json:"name"`
	ToolUseID string `json:"tool_use_id"`
	Text      string `json:"text"`
}

// turnEntry is a conversational entry (user, assistant or a system entry that ends a turn), reduced
// to what the turn analysis reads.
type turnEntry struct {
	kind      string // "user", "assistant" or the system subtype
	at        string
	msgID     string
	stop      string
	text      string // the first text, cut to a snippet
	tools     []toolCall
	results   []string // the tool_use ids a user entry answers
	workflows int
	agents    int
}

type toolCall struct{ id, name string }

// transcriptState follows one transcript file: how far it was read and what that said.
type transcriptState struct {
	fi             os.FileInfo // at the last read
	size           int64       // read through here, the end of the last complete line
	seen           int         // conversational entries read
	title, summary string
	lastPrompt     string
	permissionMode string
	runtimeID      string
	Cwd            string `json:"-"`
	prs            []string
	entries        []turnEntry // the last transcriptKeep conversational entries, oldest first
	info           *board.TranscriptInfo
}

// Transcripts follows transcript files by path and finds them by session id. A file is read from the
// end once; later reads parse only what was appended, so a busy session costs a small read per poll.
type Transcripts struct {
	files map[string]*transcriptState
	used  map[string]bool
	index TranscriptIndex
}

// Begin starts a build: it brings the id index up to date.
func (c *Transcripts) Begin(projectsDir string) {
	if c.files == nil {
		c.files = map[string]*transcriptState{}
	}
	c.used = map[string]bool{}
	c.index.Refresh(projectsDir)
}

// End forgets the transcripts the build did not ask for.
func (c *Transcripts) End() {
	for path := range c.files {
		if !c.used[path] {
			delete(c.files, path)
		}
	}
}

// Path returns the transcript of a session id, or "".
func (c *Transcripts) Path(id string) string { return c.index.ByID[id] }

// Info returns the transcript's summary, or nil when the file cannot be read.
func (c *Transcripts) Info(path string) *board.TranscriptInfo {
	if path == "" {
		return nil
	}
	c.used[path] = true
	fi, err := os.Stat(path)
	if err != nil {
		delete(c.files, path)
		return nil
	}
	st := c.files[path]
	if st != nil && fi.Size() == st.fi.Size() && fi.ModTime().Equal(st.fi.ModTime()) {
		return st.info
	}
	f, err := os.Open(path)
	if err != nil {
		if st != nil {
			return st.info
		}
		return nil
	}
	defer f.Close()
	if st != nil && os.SameFile(st.fi, fi) && fi.Size() > st.fi.Size() && fi.Size()-st.size <= TranscriptMaxTail {
		st.follow(f, fi.Size())
	} else {
		st = ReadTail(f, fi.Size())
		c.files[path] = st
	}
	st.fi = fi
	st.info = st.summarize(path, fi.ModTime())
	return st.info
}

// ReadTail reads a transcript from the end, widening the window until it holds transcriptWant
// conversational entries and a title, within the limits. One line can be megabytes (a tool result
// with a screenshot), so a fixed window can hold no entry at all.
func ReadTail(f *os.File, size int64) *transcriptState {
	for win := int64(transcriptWindow); ; win = min(win*4, TranscriptMaxTail) {
		off := max(size-win, 0)
		buf := make([]byte, size-off)
		n, _ := f.ReadAt(buf, off)
		buf = buf[:n]
		st := &transcriptState{size: off}
		if off > 0 { // the window starts inside a line
			i := bytes.IndexByte(buf, '\n')
			if i < 0 {
				buf = nil
			} else {
				st.size += int64(i + 1)
				buf = buf[i+1:]
			}
		}
		st.consume(buf)
		if off == 0 || win >= TranscriptMaxTail || st.seen >= transcriptWant && (st.title != "" || win >= transcriptTitle) {
			return st
		}
	}
}

// follow reads the lines appended since the last read.
func (st *transcriptState) follow(f *os.File, size int64) {
	buf := make([]byte, size-st.size)
	n, _ := f.ReadAt(buf, st.size)
	st.consume(buf[:n])
}

// consume folds in the complete lines of buf; a last line without its newline is still being
// written and is read next time.
func (st *transcriptState) consume(buf []byte) {
	end := bytes.LastIndexByte(buf, '\n')
	if end < 0 {
		return
	}
	for line := range bytes.SplitSeq(buf[:end], []byte("\n")) {
		st.add(line)
	}
	st.size += int64(end + 1)
}

// add folds in one line. Lines that do not parse (a future format, a torn write) are skipped, and so
// are subagent (sidechain) entries.
func (st *transcriptState) add(line []byte) {
	if len(bytes.TrimSpace(line)) == 0 {
		return
	}
	l, err := httpx.DecodeLoose[transcriptLine](line)
	if err != nil || l.IsSidechain {
		return
	}
	if l.RuntimeID != "" {
		st.runtimeID = l.RuntimeID
	}
	if l.CWD != "" {
		st.Cwd = l.CWD
	}
	switch l.Type {
	case "ai-title":
		st.title = cmp.Or(l.AITitle, st.title)
	case "summary":
		st.summary = cmp.Or(l.Summary, st.summary)
	case "last-prompt":
		st.lastPrompt = cmp.Or(textx.TextSnippet(l.LastPrompt), st.lastPrompt)
	case "permission-mode":
		st.permissionMode = cmp.Or(l.PermissionMode, st.permissionMode)
	case "pr-link":
		if l.PRURL != "" && !slices.Contains(st.prs, l.PRURL) {
			st.prs = append(st.prs, l.PRURL)
		}
	case "user", "assistant":
		st.push(entryOf(l))
	case "system":
		switch l.Subtype {
		case "turn_duration", "stop_hook_summary", "local_command":
			st.push(entryOf(l))
		}
	}
}

func (st *transcriptState) push(e turnEntry) {
	st.seen++
	st.entries = append(st.entries, e)
	if extra := len(st.entries) - transcriptKeep; extra > 0 {
		st.entries = slices.Delete(st.entries, 0, extra)
	}
}

func entryOf(l transcriptLine) turnEntry {
	e := turnEntry{kind: l.Type, at: l.Timestamp}
	if l.Type == "system" {
		e.kind, e.workflows, e.agents = l.Subtype, l.Workflows, l.Agents
		return e
	}
	if l.Message == nil {
		return e
	}
	e.msgID, e.stop = l.Message.ID, l.Message.StopReason
	var text string
	if json.Unmarshal(l.Message.Content, &text) == nil {
		e.text = textx.TextSnippet(text)
		return e
	}
	var blocks []contentBlock
	_ = json.Unmarshal(l.Message.Content, &blocks)
	for _, b := range blocks {
		switch b.Type {
		case "text":
			if e.text == "" {
				e.text = textx.TextSnippet(b.Text)
			}
		case "tool_use":
			e.tools = append(e.tools, toolCall{b.ID, b.Name})
		case "tool_result":
			e.results = append(e.results, b.ToolUseID)
		}
	}
	return e
}

func (st *transcriptState) summarize(path string, mtime time.Time) *board.TranscriptInfo {
	t := analyzeTurn(st.entries)
	return &board.TranscriptInfo{
		Path: path, MTime: timex.RFC3339(mtime), TranscriptID: strings.TrimSuffix(filepath.Base(path), ".jsonl"),
		RuntimeID: st.runtimeID, CWD: st.Cwd, Title: cmp.Or(st.title, st.summary), LastPrompt: st.lastPrompt,
		PermissionMode: st.permissionMode, PRs: slices.Clone(st.prs), Turn: t.turn, TurnAt: cmp.Or(timex.RFC3339(timex.ParseRFC3339(t.at)), t.at),
		PendingTool: t.tool, PendingWorkflows: t.workflows, PendingAgents: t.agents, LastText: t.text,
		Mtime: mtime, Closed: t.closed,
	}
}

// turnState is where the last turn stands.
type turnState struct {
	turn, at, tool, text string
	workflows, agents    int
	closed               bool
}

// analyzeTurn reads the last turn off the conversational entries. Claude writes an assistant message
// only once it is complete, one entry per content block sharing the message id, and records an open
// permission prompt or question nowhere: those show as a tool_use without a result.
func analyzeTurn(es []turnEntry) turnState {
	if len(es) == 0 {
		return turnState{}
	}
	last := es[len(es)-1]
	t := turnState{at: last.at}
	switch last.kind {
	case "assistant":
		switch last.stop {
		case "tool_use":
			t.turn, t.tool = pendingTurn(messageEntries(es, len(es)-1), nil)
		case "":
			t.turn = TurnResponding
		default:
			t.turn, t.text = TurnEnded, lastText(es)
		}
	case "user":
		if strings.HasPrefix(last.text, "[Request interrupted by user") {
			t.turn = TurnInterrupted
			break
		}
		answered := map[string]bool{}
		i := len(es) - 1
		for ; i >= 0 && es[i].kind == "user"; i-- {
			for _, id := range es[i].results {
				answered[id] = true
			}
		}
		t.turn = TurnResponding
		if len(last.results) > 0 && i >= 0 && es[i].kind == "assistant" {
			if turn, tool := pendingTurn(messageEntries(es, i), answered); tool != "" {
				t.turn, t.tool = turn, tool
			}
		}
	default: // a turn-ending system entry
		t.turn, t.text = TurnEnded, lastText(es)
		for i := len(es) - 1; i >= 0 && es[i].kind != "user" && es[i].kind != "assistant"; i-- {
			if es[i].kind == "turn_duration" {
				t.workflows, t.agents, t.closed = es[i].workflows, es[i].agents, true
				break
			}
		}
	}
	return t
}

// messageEntries returns the entries of the assistant message whose last entry is es[i].
func messageEntries(es []turnEntry, i int) []turnEntry {
	j := i
	for j > 0 && es[j-1].kind == "assistant" && es[j-1].msgID == es[i].msgID {
		j--
	}
	return es[j : i+1]
}

// pendingTurn names the message's tool calls without a result.
func pendingTurn(msg []turnEntry, answered map[string]bool) (turn, tools string) {
	turn = TurnTool
	var names []string
	for _, e := range msg {
		for _, c := range e.tools {
			if answered[c.id] {
				continue
			}
			if askTools[c.name] {
				turn = TurnAsking
			}
			if !slices.Contains(names, c.name) {
				names = append(names, c.name)
			}
		}
	}
	if len(names) == 0 {
		return TurnResponding, ""
	}
	return turn, strings.Join(names, ", ")
}

// lastText is the latest assistant text, what the model said when its turn ended.
func lastText(es []turnEntry) string {
	for i := len(es) - 1; i >= 0; i-- {
		if es[i].kind == "assistant" && es[i].text != "" {
			return es[i].text
		}
	}
	return ""
}

// TranscriptIndex maps session ids to transcript paths under the projects dir. A project dir is
// listed again only when its mtime changes, which creating a transcript in it does.
type TranscriptIndex struct {
	dirs map[string]indexedDir
	ByID map[string]string `json:"-"`
}

type indexedDir struct {
	mtime time.Time
	ids   []string
}

func (x *TranscriptIndex) Refresh(root string) {
	if x.dirs == nil {
		x.dirs = map[string]indexedDir{}
	}
	ents, _ := os.ReadDir(root)
	seen := map[string]bool{}
	changed := x.ByID == nil
	for _, e := range ents {
		dir := filepath.Join(root, e.Name())
		fi, err := os.Stat(dir) // before listing, so a transcript created meanwhile shows next time
		if err != nil || !fi.IsDir() {
			continue
		}
		seen[dir] = true
		if d, ok := x.dirs[dir]; ok && d.mtime.Equal(fi.ModTime()) {
			continue
		}
		x.dirs[dir] = indexedDir{fi.ModTime(), transcriptIDs(dir)}
		changed = true
	}
	for dir := range x.dirs {
		if !seen[dir] {
			delete(x.dirs, dir)
			changed = true
		}
	}
	if !changed {
		return
	}
	x.ByID = map[string]string{}
	dirs := make([]string, 0, len(x.dirs))
	for dir := range x.dirs {
		dirs = append(dirs, dir)
	}
	slices.Sort(dirs)
	for _, dir := range dirs {
		for _, id := range x.dirs[dir].ids {
			if _, dup := x.ByID[id]; !dup {
				x.ByID[id] = filepath.Join(dir, id+".jsonl")
			}
		}
	}
}

func transcriptIDs(dir string) []string {
	ents, _ := os.ReadDir(dir)
	var ids []string
	for _, e := range ents {
		if id, ok := strings.CutSuffix(e.Name(), ".jsonl"); ok && id != "" && e.Type().IsRegular() {
			ids = append(ids, id)
		}
	}
	return ids
}
