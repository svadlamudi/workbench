package writes

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/textx"
)

// CodeFence is a fenced code block, fenced with more backticks than the code holds in a row.
func CodeFence(code, lang string) string {
	code = strings.TrimRight(strings.ReplaceAll(code, "\r\n", "\n"), "\n")
	if !codeLangRe.MatchString(lang) {
		lang = ""
	}
	fence := strings.Repeat("`", max(3, LongestRun(code, '`')+1))
	return fence + lang + "\n" + code + "\n" + fence
}

// DecodeWrite decodes a write's body: one JSON object of the route's fields alone, its action, when it
// names one, the route's own.
func DecodeWrite[T interface{ actionName() string }](body []byte, action string) (T, error) {
	var req T
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		return req, fmt.Errorf("bad JSON body: %w", err)
	}
	if dec.More() {
		return req, errors.New("bad JSON body: one object only")
	}
	if a := req.actionName(); a != "" && a != action {
		return req, fmt.Errorf("this route makes %s, not %s", action, a)
	}
	return req, nil
}

// LabelsWords words labels added (+) or removed (−): "+ label ui", "− labels wip, old".
func LabelsWords(sign string, labels []string) string {
	if len(labels) == 1 {
		return sign + " label " + labels[0]
	}
	return sign + " labels " + strings.Join(labels, ", ")
}

func LongestRun(s string, c byte) int {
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

// SafeURL is an http(s) address ready to be a link target, or "" for anything else.
func SafeURL(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return ""
	}
	return urlEscaper.Replace(u.String())
}

// WriteFail is a write refused or failed with err, code its status, the issue it names when it names
// one (key).
func WriteFail(code int, key string, err error) WriteDone {
	return WriteDone{code, writeFailed{Key: key, Error: err.Error()}, err.Error()}
}

// WriteLine checks a one-line text a write sends, name naming it: UTF-8 with no control characters,
// of 1 to max characters once its runs of white space are single spaces, which it answers.
func WriteLine(name, s string, max int) (string, error) {
	if !utf8.ValidString(s) || textx.HasControlChar(s) {
		return "", fmt.Errorf("%s must be one line of text", name)
	}
	s = strings.Join(strings.Fields(s), " ")
	switch n := utf8.RuneCountInString(s); {
	case n == 0:
		return "", fmt.Errorf("%s is empty", name)
	case n > max:
		return "", fmt.Errorf("%s is %d characters, at most %d", name, n, max)
	}
	return s, nil
}

// WriteOK is a write that went through, answering answer, which text words.
func WriteOK(answer any, text string) WriteDone { return WriteDone{http.StatusOK, answer, text} }

// WriteText checks a text a write sends as it is, name naming it: UTF-8 with no NULs, not blank, of
// at most max bytes.
func WriteText(name, s string, max int) error {
	switch {
	case !utf8.ValidString(s) || strings.ContainsRune(s, 0):
		return fmt.Errorf("%s must be UTF-8 text without NULs", name)
	case strings.TrimSpace(s) == "":
		return fmt.Errorf("%s is empty", name)
	case len(s) > max:
		return fmt.Errorf("%s is %d bytes, at most %d", name, len(s), max)
	}
	return nil
}

// CLIStep is a command the routes ran, with its output (stdout and stderr in order).
type CLIStep struct {
	Cmd      string `json:"cmd"`
	ExitCode int    `json:"exitCode"` // -1 when it could not start, was killed or timed out
	Output   string `json:"output"`
}

func (s CLIStep) OK() bool { return s.ExitCode == 0 }

// WriteAction is the action a write's request may name, as the card's proposal carries it.
type WriteAction struct {
	Action string `json:"action"`
}

func (a WriteAction) actionName() string { return a.Action }

// WriteDone is how a write went: its route's status and answer, and what became of its card, in
// words, as the card shows it and as the agent's next turn is told it.
type WriteDone struct {
	Code   int    `json:"-"`
	Answer any    `json:"-"`
	Text   string `json:"-"`
}

// writeFailed is a write's refusal, or its failure: the issue it names, when it names one, and why.
type writeFailed struct {
	Key   string `json:"key,omitempty"`
	Error string `json:"error"`
}

var codeLangRe = regexp.MustCompile(`^[A-Za-z0-9_+#.-]{1,32}$`)

const MaxWriteBody = 1 << 20 // bytes of a write route's JSON body, its texts' escapes and all

// urlEscaper keeps a link target in one piece for the renderer.
var urlEscaper = strings.NewReplacer("(", "%28", ")", "%29", "<", "%3C", ">", "%3E", " ", "%20", "`", "%60",
	`\`, "%5C", `"`, "%22", "'", "%27", "|", "%7C")

// WriteFailure answers a write refused before its card was claimed.
func WriteFailure(w http.ResponseWriter, code int, key string, err error) {
	httpx.WriteJSONCode(w, code, writeFailed{Key: key, Error: err.Error()})
}

// MergeStep is what moving a ticket to the merged lane did in Jira (toMergedStatus), or to the
// in-review lane (ToReviewStatus): a step of the ticket routes, its command the twg call that failed,
// else the read it went by last, and the statuses its issue was in as Jira said them, before the
// first transition and after each one made.
type MergeStep struct {
	CLIStep
	Statuses []string `json:"statuses"`
}

// WriteScope is whose card a write applies: a workspace's, at root, or the board's or the Today page's
// (workspace false), which write to any repo Workbench knows; or, with tab, no card's but a click on
// the PRs tab of the workspace at root, which writes to any repo Workbench knows and to the
// workspace's own (ghthread.go, reviewgithub.go).
type WriteScope struct {
	Workspace bool   `json:"-"`
	Root      string `json:"-"`
	Tab       bool   `json:"-"`
}

// WriteScopeKey keys a write's WriteScope in its context.
type WriteScopeKey struct{}
