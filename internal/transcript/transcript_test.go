package transcript

import (
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// newTranscripts returns a transcript reader over an empty projects dir.
func newTranscripts(t *testing.T) *Transcripts {
	t.Helper()
	c := &Transcripts{}
	c.Begin(t.TempDir())
	return c
}

// copyTranscript copies a fixture into a temp dir, where a test can change it.
func copyTranscript(t *testing.T, name string) string {
	t.Helper()
	data, err := os.ReadFile(testkit.FixtureTranscript(name))
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), name)
	testkit.WriteFile(t, path, string(data))
	return path
}

func TestTranscriptTurns(t *testing.T) {
	for _, tc := range []struct {
		file, turn, tool, text, runtime string
		workflows, agents               int
		closed                          bool
	}{
		{file: "ended.jsonl", turn: TurnEnded, text: "The widget is in place.", runtime: "rt-ended", workflows: 2, closed: true},
		{file: "closed.jsonl", turn: TurnEnded, text: "The test is steady now.", runtime: "rt-closed", closed: true},
		{file: "tool-pending.jsonl", turn: TurnTool, tool: "Bash", runtime: "rt-tool"},
		{file: "parallel.jsonl", turn: TurnTool, tool: "Grep", runtime: "88888888-8888-4888-8888-888888888888"},
		{file: "asking.jsonl", turn: TurnAsking, tool: "AskUserQuestion", runtime: "22222222-2222-4222-8222-222222222222"},
		{file: "interrupted.jsonl", turn: TurnInterrupted, runtime: "rt-interrupted"},
		{file: "responding.jsonl", turn: TurnResponding, runtime: "rt-responding"}, // past a torn line, ignoring a sidechain entry
		{file: "agents.jsonl", turn: TurnEnded, text: "Agents are running.", runtime: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", agents: 1, closed: true},
		{file: "prompt.jsonl", turn: TurnResponding},
	} {
		ti := newTranscripts(t).Info(testkit.FixtureTranscript(tc.file))
		if ti == nil {
			t.Fatalf("%s: unreadable", tc.file)
		}
		if ti.Turn != tc.turn || ti.PendingTool != tc.tool || ti.LastText != tc.text || ti.RuntimeID != tc.runtime ||
			ti.PendingWorkflows != tc.workflows || ti.PendingAgents != tc.agents || ti.Closed != tc.closed {
			t.Errorf("%s: got %+v (closed %v)", tc.file, ti, ti.Closed)
		}
	}
}

// A turn ends for good with its turn_duration, which Claude writes once its Stop hooks ran: until
// then the model's last answer, or the hooks' summary, ends a turn not closed yet.
func TestTranscriptClosedTurn(t *testing.T) {
	lines := strings.SplitAfter(testkit.ReadText(t, testkit.FixtureTranscript("closed.jsonl")), "\n")
	for n, closed := range map[int]bool{2: false, 3: false, 4: true} {
		path := filepath.Join(t.TempDir(), "closed.jsonl")
		testkit.WriteFile(t, path, strings.Join(lines[:n], ""))
		if ti := newTranscripts(t).Info(path); ti.Turn != TurnEnded || ti.Closed != closed {
			t.Errorf("its first %d lines: turn %q, closed %v", n, ti.Turn, ti.Closed)
		}
	}
}

// A transcript's metadata: its title, last prompt, permission mode and turn, and the pull requests
// its pr-link lines name, each once (ended.jsonl's own links given way to the test's, linked twice).
func TestTranscriptMetadata(t *testing.T) {
	lines := slices.DeleteFunc(strings.SplitAfter(testkit.ReadText(t, testkit.FixtureTranscript("ended.jsonl")), "\n"), func(l string) bool {
		return strings.Contains(l, `"type":"pr-link"`)
	})
	link := `{"type":"pr-link","prNumber":12,"prUrl":"https://github.com/example/web/pull/12","prRepository":"example/web","sessionId":"11111111-1111-4111-8111-111111111111"}` + "\n"
	path := filepath.Join(t.TempDir(), "ended.jsonl")
	testkit.WriteFile(t, path, strings.Join(lines, "")+link+link)
	ti := newTranscripts(t).Info(path)
	if ti.TranscriptID != "ended" || ti.Title != "DEMO-1 widget work" || ti.LastPrompt != "Add the widget for DEMO-1" ||
		ti.PermissionMode != "auto" || ti.TurnAt != "2026-10-15T11:51:01Z" || ti.MTime == "" {
		t.Errorf("got %+v", ti)
	}
	if want := []string{"https://github.com/example/web/pull/12"}; !slices.Equal(ti.PRs, want) {
		t.Errorf("prs = %v, want %v", ti.PRs, want)
	}
	if ti := newTranscripts(t).Info(testkit.FixtureTranscript("prompt.jsonl")); ti.Title != "An older title" {
		t.Errorf("summary title = %q", ti.Title)
	}
	if ti := newTranscripts(t).Info(filepath.Join(t.TempDir(), "missing.jsonl")); ti != nil {
		t.Errorf("missing file: %+v", ti)
	}
}

// A turn starts at its prompt: a tool result written later in the turn is no prompt, so a working
// session's run time counts from the prompt (bg-hold-approve, the foot's list of what blocks review).
func TestTranscriptPromptAt(t *testing.T) {
	lines := strings.SplitAfter(testkit.ReadText(t, testkit.FixtureTranscript("ended.jsonl")), "\n")
	for n, want := range map[int]string{0: "", 1: "2026-10-15T11:50:00Z", 4: "2026-10-15T11:50:00Z", 7: "2026-10-15T11:50:00Z"} {
		path := filepath.Join(t.TempDir(), "ended.jsonl")
		testkit.WriteFile(t, path, strings.Join(lines[:n], ""))
		if ti := newTranscripts(t).Info(path); ti != nil && ti.PromptAt != want || ti == nil && want != "" {
			t.Errorf("its first %d lines: promptAt %+v, want %q", n, ti, want)
		}
	}
}

func TestTranscriptLongTexts(t *testing.T) {
	path := filepath.Join(t.TempDir(), "long.jsonl")
	long := strings.Repeat("é", textx.SnippetLen+50)
	testkit.WriteFile(t, path, `{"type":"assistant","message":{"id":"m","stop_reason":"end_turn","content":[{"type":"text","text":"`+long+`"}]}}`+"\n"+
		`{"type":"last-prompt","lastPrompt":"`+long+`"}`+"\n")
	ti := newTranscripts(t).Info(path)
	want := strings.Repeat("é", textx.SnippetLen) + "…"
	if ti.LastText != want || ti.LastPrompt != want {
		t.Errorf("text = %q, prompt = %q", ti.LastText, ti.LastPrompt)
	}
	if ti.LastMessage != long {
		t.Errorf("the whole message is kept past the snippet: %d runes, want %d", len([]rune(ti.LastMessage)), len([]rune(long)))
	}
}

func TestTranscriptLastMessageWhole(t *testing.T) {
	words := strings.Repeat("word ", textx.BodyLen/4)
	cases := []struct{ name, lines, want string }{
		{"the blocks of one message join in order", `{"type":"assistant","message":{"id":"m1","stop_reason":"end_turn","content":[{"type":"text","text":"First part."}]}}` + "\n" +
			`{"type":"assistant","message":{"id":"m1","stop_reason":"end_turn","content":[{"type":"text","text":"Which one?"}]}}` + "\n", "First part.\n\nWhich one?"},
		{"an earlier message stays out", `{"type":"assistant","message":{"id":"m0","stop_reason":"end_turn","content":[{"type":"text","text":"Old."}]}}` + "\n" +
			`{"type":"assistant","message":{"id":"m1","stop_reason":"end_turn","content":[{"type":"text","text":"New."}]}}` + "\n", "New."},
		{"past the limit it ends at a whole word", `{"type":"assistant","message":{"id":"m1","stop_reason":"end_turn","content":[{"type":"text","text":"` + words + words + `"}]}}` + "\n",
			strings.TrimSpace(strings.Repeat("word ", textx.BodyLen/5)) + "…"},
	}
	for _, tc := range cases {
		path := filepath.Join(t.TempDir(), "m.jsonl")
		testkit.WriteFile(t, path, tc.lines)
		if got := newTranscripts(t).Info(path).LastMessage; got != tc.want {
			t.Errorf("%s: got %d runes %.60q, want %d runes %.60q", tc.name, len([]rune(got)), got, len([]rune(tc.want)), tc.want)
		}
	}
}

// One line can be megabytes (a tool result with a screenshot): the first read widens its window until
// it holds whole entries.
func TestTranscriptWindowGrowsPastHugeLines(t *testing.T) {
	path := copyTranscript(t, "ended.jsonl")
	testkit.AppendTranscript(t, path, `{"type":"assistant","message":{"id":"msg_big","stop_reason":"tool_use","content":[{"type":"tool_use","id":"toolu_big","name":"Read"}]}}`+"\n"+
		`{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"toolu_big","content":"`+strings.Repeat("x", 1<<20)+`"}]}}`+"\n")
	ti := newTranscripts(t).Info(path)
	if ti.Turn != TurnResponding || ti.Title != "DEMO-1 widget work" {
		t.Errorf("got %+v", ti)
	}
}

func TestTranscriptReadStopsAtTheCap(t *testing.T) {
	path := copyTranscript(t, "ended.jsonl")
	testkit.AppendTranscript(t, path, `{"type":"user","message":{"content":"`+strings.Repeat("x", TranscriptMaxTail+1<<20)+`"}}`+"\n")
	c := newTranscripts(t)
	ti := c.Info(path)
	if ti == nil || ti.Turn != "" || ti.Title != "" {
		t.Errorf("got %+v", ti)
	}
	fi, _ := os.Stat(path)
	if st := c.files[path]; st.size != fi.Size() {
		t.Errorf("read through %d of %d", st.size, fi.Size())
	}
}

func TestTranscriptFollowsAppends(t *testing.T) {
	path := copyTranscript(t, "ended.jsonl")
	c := newTranscripts(t)
	first := c.Info(path)
	if first.Turn != TurnEnded {
		t.Fatalf("first = %+v", first)
	}
	if again := c.Info(path); again != first {
		t.Error("an unchanged file was summarized again")
	}
	// Overwrite the title in place: only a full re-read would see it, so the append below must be read alone.
	data, _ := os.ReadFile(path)
	f, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteAt([]byte("XXXXXX"), int64(strings.Index(string(data), "DEMO-1 widget work"))); err != nil {
		t.Fatal(err)
	}
	f.Close()
	testkit.AppendTranscript(t, path, `{"type":"user","message":{"content":"And the tests"},"session_id":"rt-next"}`+"\n"+
		`{"type":"assistant","message":{"id":"msg_n","stop_reason":"tool_use","content":[{"type":"tool_use","id":"toolu_n","name":"Bash"}]}}`+"\n")
	next := c.Info(path)
	if next.Turn != TurnTool || next.PendingTool != "Bash" || next.Title != "DEMO-1 widget work" || next.RuntimeID != "rt-next" {
		t.Errorf("next = %+v", next)
	}
	if first.Turn != TurnEnded || first.PendingTool != "" {
		t.Errorf("an earlier summary changed: %+v", first)
	}
}

// The directory claude ran in is the newest main-chain line's, where `claude --resume` finds the
// conversation of a session that ended outside Workbench.
func TestTranscriptCWD(t *testing.T) {
	path := copyTranscript(t, "ended.jsonl")
	c := newTranscripts(t)
	if ti := c.Info(path); ti.CWD != "" {
		t.Fatalf("a transcript naming no directory: cwd %q", ti.CWD)
	}
	testkit.AppendTranscript(t, path, `{"type":"user","cwd":"/src/web","message":{"content":"one"}}`+"\n"+
		`{"type":"user","cwd":"/src/api","message":{"content":"two"}}`+"\n"+
		`{"type":"user","cwd":"/elsewhere","isSidechain":true,"message":{"content":"a subagent"}}`+"\n"+
		`{"type":"last-prompt","lastPrompt":"two"}`+"\n")
	if ti := c.Info(path); ti.CWD != "/src/api" {
		t.Errorf("cwd %q, want the newest main-chain line's", ti.CWD)
	}
}

func TestTranscriptLineInProgress(t *testing.T) {
	path := copyTranscript(t, "ended.jsonl")
	testkit.AppendTranscript(t, path, `{"type":"user","message":{"content":"Half`)
	c := newTranscripts(t)
	if ti := c.Info(path); ti.Turn != TurnEnded {
		t.Errorf("with a torn last line: %+v", ti)
	}
	testkit.AppendTranscript(t, path, ` written"}}`+"\n")
	if ti := c.Info(path); ti.Turn != TurnResponding {
		t.Errorf("once complete: %+v", ti)
	}
}

func TestTranscriptRewrittenFile(t *testing.T) {
	path := copyTranscript(t, "ended.jsonl")
	c := newTranscripts(t)
	c.Info(path)
	asking, _ := os.ReadFile(testkit.FixtureTranscript("asking.jsonl"))
	tmp := path + ".tmp"
	testkit.WriteFile(t, tmp, strings.Repeat(string(asking), 3)) // replaced by a bigger file: a new inode
	if err := os.Rename(tmp, path); err != nil {
		t.Fatal(err)
	}
	if ti := c.Info(path); ti.Turn != TurnAsking || ti.Title != "" {
		t.Errorf("after a replace: %+v", ti)
	}
	prompt, _ := os.ReadFile(testkit.FixtureTranscript("prompt.jsonl"))
	if err := os.WriteFile(path, prompt, 0o644); err != nil { // truncated in place
		t.Fatal(err)
	}
	if ti := c.Info(path); ti.Turn != TurnResponding || ti.Title != "An older title" {
		t.Errorf("after a truncate: %+v", ti)
	}
}

func TestTranscriptsForgetUnusedFiles(t *testing.T) {
	a, b := copyTranscript(t, "ended.jsonl"), copyTranscript(t, "asking.jsonl")
	c := newTranscripts(t)
	c.Info(a)
	c.Info(b)
	c.End()
	c.Begin(t.TempDir())
	c.Info(a)
	c.End()
	if _, ok := c.files[b]; ok || len(c.files) != 1 {
		t.Errorf("files = %v", c.files)
	}
}

func TestTranscriptIndex(t *testing.T) {
	root := t.TempDir()
	testkit.WriteFile(t, filepath.Join(root, "-src-web", "id-1.jsonl"), "")
	testkit.WriteFile(t, filepath.Join(root, "-src-api", "id-2.jsonl"), "")
	testkit.WriteFile(t, filepath.Join(root, "-src-api", "notes.txt"), "")
	testkit.WriteFile(t, filepath.Join(root, "-src-api", "id-3", "subagents", "agent.jsonl"), "") // a session's side dir
	testkit.WriteFile(t, filepath.Join(root, "stray.jsonl"), "")
	var x TranscriptIndex
	x.Refresh(root)
	want := map[string]string{
		"id-1": filepath.Join(root, "-src-web", "id-1.jsonl"),
		"id-2": filepath.Join(root, "-src-api", "id-2.jsonl"),
	}
	if !maps.Equal(x.ByID, want) {
		t.Fatalf("byID = %v", x.ByID)
	}
	testkit.WriteFile(t, filepath.Join(root, "-src-web", "id-4.jsonl"), "")
	if err := os.RemoveAll(filepath.Join(root, "-src-api")); err != nil {
		t.Fatal(err)
	}
	x.Refresh(root)
	want = map[string]string{
		"id-1": filepath.Join(root, "-src-web", "id-1.jsonl"),
		"id-4": filepath.Join(root, "-src-web", "id-4.jsonl"),
	}
	if !maps.Equal(x.ByID, want) {
		t.Fatalf("after changes: byID = %v", x.ByID)
	}
}
