package transcript

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"os"
)

// questionsTail is how much of a transcript's end PendingAsk reads: an open question is the last
// thing Claude wrote, so it sits well inside it.
const questionsTail = 2 << 20

// PendingOption is one answer a pending question offers.
type PendingOption struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}

// PendingQuestion is one question of a pending AskUserQuestion.
type PendingQuestion struct {
	Question    string          `json:"question"`
	Header      string          `json:"header,omitempty"`
	Options     []PendingOption `json:"options,omitempty"`
	MultiSelect bool            `json:"multiSelect,omitempty"`
}

// PendingAsk is an AskUserQuestion or ExitPlanMode call the user has not answered yet: every question
// with its options, or the plan ExitPlanMode asks to approve.
type PendingAsk struct {
	Tool      string            `json:"tool"`
	ToolUseID string            `json:"toolUseId"`
	At        string            `json:"at,omitempty"`
	Questions []PendingQuestion `json:"questions,omitempty"`
	Plan      string            `json:"plan,omitempty"`
}

type askLine struct {
	Type        string `json:"type"`
	Timestamp   string `json:"timestamp"`
	IsSidechain bool   `json:"isSidechain"`
	Message     *struct {
		ID      string          `json:"id"`
		Content json.RawMessage `json:"content"`
	} `json:"message"`
}

type askBlock struct {
	Type      string          `json:"type"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	ToolUseID string          `json:"tool_use_id"`
	Input     json.RawMessage `json:"input"`
}

// PendingAskOf reads the unanswered question at the end of a transcript file, nil for none.
func PendingAskOf(path string) (*PendingAsk, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, err
	}
	off := max(fi.Size()-questionsTail, 0)
	if _, err := f.Seek(off, io.SeekStart); err != nil {
		return nil, err
	}
	data, err := io.ReadAll(f)
	if err != nil {
		return nil, err
	}
	if off > 0 {
		if i := bytes.IndexByte(data, '\n'); i >= 0 {
			data = data[i+1:]
		}
	}
	return LastPendingAsk(data), nil
}

// LastPendingAsk is the last AskUserQuestion or ExitPlanMode call in transcript lines that no tool
// result answered and no later message of the main conversation moved past; nil for none.
func LastPendingAsk(data []byte) *PendingAsk {
	var pending *PendingAsk
	var pendingMsg string
	sc := bufio.NewScanner(bytes.NewReader(data))
	sc.Buffer(make([]byte, 0, 64<<10), questionsTail)
	for sc.Scan() {
		var ln askLine
		if json.Unmarshal(sc.Bytes(), &ln) != nil || ln.IsSidechain || ln.Message == nil {
			continue
		}
		var blocks []askBlock
		if json.Unmarshal(ln.Message.Content, &blocks) != nil {
			if ln.Type == "user" && pending != nil {
				pending = nil // a typed prompt: the turn moved on
			}
			continue
		}
		switch ln.Type {
		case "assistant":
			if pending != nil && ln.Message.ID != pendingMsg {
				pending = nil
			}
			for _, b := range blocks {
				if b.Type == "tool_use" && askTools[b.Name] {
					pending, pendingMsg = askOf(b, ln.Timestamp), ln.Message.ID
				}
			}
		case "user":
			for _, b := range blocks {
				if pending != nil && (b.Type == "tool_result" && b.ToolUseID == pending.ToolUseID || b.Type == "text") {
					pending = nil
				}
			}
		}
	}
	return pending
}

func askOf(b askBlock, at string) *PendingAsk {
	p := &PendingAsk{Tool: b.Name, ToolUseID: b.ID, At: at}
	var in struct {
		Questions []PendingQuestion `json:"questions"`
		Plan      string            `json:"plan"`
	}
	_ = json.Unmarshal(b.Input, &in)
	p.Questions, p.Plan = in.Questions, in.Plan
	return p
}
