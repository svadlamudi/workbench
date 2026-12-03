package main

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
)

// codeFence is a fenced code block, fenced with more backticks than the code holds in a row.
func codeFence(code, lang string) string {
	code = strings.TrimRight(strings.ReplaceAll(code, "\r\n", "\n"), "\n")
	if !codeLangRe.MatchString(lang) {
		lang = ""
	}
	fence := strings.Repeat("`", max(3, longestRun(code, '`')+1))
	return fence + lang + "\n" + code + "\n" + fence
}

// decodeWrite decodes a write's body: one JSON object of the route's fields alone, its action, when it
// names one, the route's own.
func decodeWrite[T interface{ actionName() string }](body []byte, action string) (T, error) {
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

// labelsWords words labels added (+) or removed (−): "+ label ui", "− labels wip, old".
func labelsWords(sign string, labels []string) string {
	if len(labels) == 1 {
		return sign + " label " + labels[0]
	}
	return sign + " labels " + strings.Join(labels, ", ")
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

// safeURL is an http(s) address ready to be a link target, or "" for anything else.
func safeURL(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return ""
	}
	return urlEscaper.Replace(u.String())
}

// writeFail is a write refused or failed with err, code its status, the issue it names when it names
// one (key).
func writeFail(code int, key string, err error) writeDone {
	return writeDone{code, writeFailed{Key: key, Error: err.Error()}, err.Error()}
}

// writeLine checks a one-line text a write sends, name naming it: UTF-8 with no control characters,
// of 1 to max characters once its runs of white space are single spaces, which it answers.
func writeLine(name, s string, max int) (string, error) {
	if !utf8.ValidString(s) || hasControlChar(s) {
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

// writeOK is a write that went through, answering answer, which text words.
func writeOK(answer any, text string) writeDone { return writeDone{http.StatusOK, answer, text} }

// writeText checks a text a write sends as it is, name naming it: UTF-8 with no NULs, not blank, of
// at most max bytes.
func writeText(name, s string, max int) error {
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

// cliStep is a command the routes ran, with its output (stdout and stderr in order).
type cliStep struct {
	Cmd      string `json:"cmd"`
	ExitCode int    `json:"exitCode"` // -1 when it could not start, was killed or timed out
	Output   string `json:"output"`
}

func (s cliStep) ok() bool { return s.ExitCode == 0 }

// writeAction is the action a write's request may name, as the card's proposal carries it.
type writeAction struct {
	Action string `json:"action"`
}

func (a writeAction) actionName() string { return a.Action }

// writeDone is how a write went: its route's status and answer, and what became of its card, in
// words, as the card shows it and as the agent's next turn is told it.
type writeDone struct {
	code   int
	answer any
	text   string
}

// writeFailed is a write's refusal, or its failure: the issue it names, when it names one, and why.
type writeFailed struct {
	Key   string `json:"key,omitempty"`
	Error string `json:"error"`
}

var codeLangRe = regexp.MustCompile(`^[A-Za-z0-9_+#.-]{1,32}$`)

const maxWriteBody = 1 << 20 // bytes of a write route's JSON body, its texts' escapes and all

// urlEscaper keeps a link target in one piece for the renderer.
var urlEscaper = strings.NewReplacer("(", "%28", ")", "%29", "<", "%3C", ">", "%3E", " ", "%20", "`", "%60",
	`\`, "%5C", `"`, "%22", "'", "%27", "|", "%7C")

// writeFailure answers a write refused before its card was claimed.
func writeFailure(w http.ResponseWriter, code int, key string, err error) {
	writeJSONCode(w, code, writeFailed{Key: key, Error: err.Error()})
}

// mergeStep is what moving a ticket to the merged lane did in Jira (toMergedStatus), or to the
// in-review lane (toReviewStatus): a step of the ticket routes, its command the twg call that failed,
// else the read it went by last, and the statuses its issue was in as Jira said them, before the
// first transition and after each one made.
type mergeStep struct {
	cliStep
	Statuses []string `json:"statuses"`
}

// writeScope is whose card a write applies: a workspace's, at root, or the board's or the Today page's
// (workspace false), which write to any repo Workbench knows; or, with tab, no card's but a click on
// the PRs tab of the workspace at root, which writes to any repo Workbench knows and to the
// workspace's own (ghthread.go, reviewgithub.go).
type writeScope struct {
	workspace bool
	root      string
	tab       bool
}

// writeScopeKey keys a write's writeScope in its context.
type writeScopeKey struct{}
