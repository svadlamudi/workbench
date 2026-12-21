//go:build darwin || linux

package terminal

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"

	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// activityTail is how much of a transcript's end GET /api/sessions/activity reads.
const activityTail = 512 << 10

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerActivity) }

func registerActivity(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	sd, tm := newSessionDetail(s), NewTerminals(s)
	mux.HandleFunc("GET /api/sessions/activity", func(w http.ResponseWriter, r *http.Request) { handleActivity(sd, tm, w, r) })
}

// Subagents counts a session's Task calls and those that answered.
type Subagents struct {
	Done  int `json:"done"`
	Total int `json:"total"`
}

// Activity is what a session is doing, as the workspace header and the Agent feed show it: the file
// it writes last, its subagents, why its pane died, and its last tool call or line of text.
type Activity struct {
	Writing    string    `json:"writing"`
	Subagents  Subagents `json:"subagents"`
	ExitReason string    `json:"exitReason"`
	LastLine   string    `json:"lastLine"`
	Dead       bool      `json:"dead"`
	ExitCode   *int      `json:"exitCode,omitempty"`
}

var writeTools = map[string]bool{"Write": true, "Edit": true, "MultiEdit": true, "NotebookEdit": true}
var subagentTools = map[string]bool{"Task": true, "Agent": true}

type activityLine struct {
	Type    string `json:"type"`
	Message struct {
		Content json.RawMessage `json:"content"`
	} `json:"message"`
	IsSidechain bool `json:"isSidechain"`
}

type activityItem struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Input     json.RawMessage `json:"input"`
	ToolUseID string          `json:"tool_use_id"`
}

type toolInput struct {
	FilePath    string `json:"file_path"`
	Path        string `json:"notebook_path"`
	Command     string `json:"command"`
	Description string `json:"description"`
	Pattern     string `json:"pattern"`
	URL         string `json:"url"`
	Query       string `json:"query"`
}

// toolLine is a tool call as one line: its name and the argument that says what it does.
func toolLine(name string, raw json.RawMessage) (line, file string) {
	var in toolInput
	_ = json.Unmarshal(raw, &in)
	file = in.FilePath
	if file == "" {
		file = in.Path
	}
	detail := file
	for _, d := range []string{in.Description, in.Command, in.Pattern, in.URL, in.Query} {
		if detail == "" {
			detail = d
		}
	}
	detail, _, _ = strings.Cut(strings.TrimSpace(detail), "\n")
	return strings.TrimSpace(name + " " + detail), file
}

// ParseActivity reads a transcript's JSONL: the last file a Write or Edit named, the Task calls and
// the results that came back for them, and the last tool call or assistant line.
func ParseActivity(r io.Reader) Activity {
	var a Activity
	tasks := map[string]bool{}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64<<10), 16<<20)
	for sc.Scan() {
		var l activityLine
		if json.Unmarshal(sc.Bytes(), &l) != nil || l.IsSidechain || (l.Type != "assistant" && l.Type != "user") {
			continue
		}
		var items []activityItem
		if json.Unmarshal(l.Message.Content, &items) != nil {
			continue
		}
		for _, it := range items {
			switch {
			case it.Type == "tool_use":
				line, file := toolLine(it.Name, it.Input)
				a.LastLine = line
				if writeTools[it.Name] && file != "" {
					a.Writing = file
				}
				if subagentTools[it.Name] {
					tasks[it.ID] = false
					a.Subagents.Total++
				}
			case it.Type == "tool_result":
				if done, ok := tasks[it.ToolUseID]; ok && !done {
					tasks[it.ToolUseID] = true
					a.Subagents.Done++
				}
			case it.Type == "text" && l.Type == "assistant":
				if text := strings.TrimSpace(it.Text); text != "" {
					a.LastLine, _, _ = strings.Cut(text, "\n")
				}
			}
		}
	}
	return a
}

var exitReasons = []struct {
	re   *regexp.Regexp
	text string
}{
	{regexp.MustCompile(`(?i)oauth token (has )?expired|please run /login|authentication_error|not logged in|invalid api key`), "sign-in expired"},
	{regexp.MustCompile(`(?i)usage limit|rate limit|limit reached`), "usage limit reached"},
	{regexp.MustCompile(`(?i)credit balance`), "out of credits"},
	{regexp.MustCompile(`(?i)killed|sigkill|out of memory`), "killed"},
}

// paneDead is tmux's own last word on a dead pane, "Pane is dead (status 1, <date>)", which a
// narrow pane wraps over lines.
var paneDead = regexp.MustCompile(`Pane is dead \(\s*([^,)]*?)\s*(?:,[^)]*)?\)`)

// ExitReason words why a dead pane's program ended from the pane's last lines: a known cause, else
// its last line that says anything, else tmux's status or signal without its date.
func ExitReason(tail string) string {
	for _, e := range exitReasons {
		if e.re.MatchString(tail) {
			return e.text
		}
	}
	status := ""
	if m := paneDead.FindStringSubmatch(tail); m != nil {
		status = strings.Join(strings.Fields(m[1]), " ")
	}
	lines := strings.Split(strings.TrimSpace(paneDead.ReplaceAllString(tail, "")), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if l := strings.TrimSpace(lines[i]); l != "" && !strings.HasPrefix(l, "Pane is dead") {
			return l
		}
	}
	return status
}

// readTail opens path and returns its last n bytes from the start of a line.
func readTail(path string, n int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, err
	}
	off := max(fi.Size()-n, 0)
	buf := make([]byte, fi.Size()-off)
	k, _ := f.ReadAt(buf, off)
	buf = buf[:k]
	if off > 0 {
		if i := bytes.IndexByte(buf, '\n'); i >= 0 {
			buf = buf[i+1:]
		}
	}
	return buf, nil
}

// activityBatchMax is how many sessions one GET /api/sessions/activity?s=… answers for.
const activityBatchMax = 16

// SessionActivity is one session's activity in a batch answer, under the id and name it was asked by.
type SessionActivity struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Activity
}

// activityOf is the activity of claude session id (its transcript found as GET
// /api/sessions/transcript finds it), and with the tmux session name, whether its pane is dead and why.
func activityOf(sd *sessionDetail, tm *Terminals, id, name string) (Activity, error) {
	var a Activity
	if id == "" && name == "" {
		return a, errors.New("name a claude session id or a session name")
	}
	if id != "" && !UUIDRe.MatchString(id) {
		return a, fmt.Errorf("not a claude session id: %q", id)
	}
	if name != "" && !SessionNameRe.MatchString(name) {
		return a, errors.New("bad session name")
	}
	if id != "" {
		if path, err := sd.transcriptPath(id); err == nil {
			if buf, err := readTail(path, activityTail); err == nil {
				a = ParseActivity(bytes.NewReader(buf))
			}
		}
	}
	if name != "" && tm.Ready() == nil {
		if s, err := tm.Session(name); err == nil && s.Dead {
			a.Dead, a.ExitCode = true, s.DeadStatus
			tail, _ := tm.Tmux.Run([]string{"capture-pane", "-p", "-t", TargetPane(name), "-S", "-40"})
			a.ExitReason = ExitReason(tail)
		}
	}
	return a, nil
}

// ParseActivityBatch reads the s parameters of a batch request, each "<claude session id>~<tmux
// session name>" with either side empty, into the sessions asked for.
func ParseActivityBatch(specs []string) ([]SessionActivity, error) {
	if len(specs) > activityBatchMax {
		return nil, fmt.Errorf("at most %d sessions a request", activityBatchMax)
	}
	out := make([]SessionActivity, 0, len(specs))
	for _, spec := range specs {
		id, name, _ := strings.Cut(spec, "~")
		if id == "" && name == "" {
			return nil, errors.New("name a claude session id or a session name")
		}
		out = append(out, SessionActivity{ID: id, Name: name})
	}
	return out, nil
}

// handleActivity is GET /api/sessions/activity?id&name: the activity of one session. With s
// parameters instead (s=<id>~<name>, one per session) it answers {"sessions": [...]}, every session
// of a workspace in one request, in the order asked.
func handleActivity(sd *sessionDetail, tm *Terminals, w http.ResponseWriter, r *http.Request) {
	if specs := r.URL.Query()["s"]; len(specs) > 0 {
		batch, err := ParseActivityBatch(specs)
		for i := 0; err == nil && i < len(batch); i++ {
			batch[i].Activity, err = activityOf(sd, tm, batch[i].ID, batch[i].Name)
		}
		if err != nil {
			httpx.HTTPErr(w, http.StatusBadRequest, err)
			return
		}
		httpx.WriteJSON(w, map[string][]SessionActivity{"sessions": batch})
		return
	}
	a, err := activityOf(sd, tm, r.FormValue("id"), r.FormValue("name"))
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	httpx.WriteJSON(w, a)
}
