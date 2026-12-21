package review

import (
	"fmt"
	"strings"
)

// outcomeHead is what the head of an outcome or a re-review note says as data: its one-line
// summary, the commits it covers as the agent names them (a range or a list), and the checks it ran.
type outcomeHead struct {
	Summary string
	Commits string
	Results []RoundResult
}

// The states a head's check or QA line may name, as a RoundResult's.
var headStates = map[string]string{
	"pass": "pass", "passed": "pass", "ok": "pass", "green": "pass",
	"fail": "fail", "failed": "fail", "red": "fail",
	"run": "run", "running": "run",
}

// splitOutcomeHead takes the head off an outcome's Markdown. The head is a block of `key: value`
// lines between two `---` lines at the very top:
//
//	---
//	summary: Streamed the export; one web test still fails
//	check: go test ./... | pass | 42 passed | 14s
//	check: vitest | fail | names the month (src/export.test.ts)
//	qa: pass | 4 of 4 criteria
//	commits: 4c1e2a9..9f0b1d2
//	---
//
// A check is name | state | summary | took, the last two optional, the summary of a failing one
// naming the test that failed; qa is state | summary; commits may repeat, one per line. A text with
// no such block (every outcome written before the head existed, or one that opens with a rule) is
// all body. A key the head does not know is left alone, so a later one does not break an older
// Workbench; a check or QA line whose state is not pass, fail or run is an error the agent can fix.
func splitOutcomeHead(text string) (string, outcomeHead, error) {
	var head outcomeHead
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	if len(lines) < 3 || strings.TrimSpace(lines[0]) != "---" {
		return text, head, nil
	}
	end := -1
	for i := 1; i < len(lines); i++ {
		if strings.TrimSpace(lines[i]) == "---" {
			end = i
			break
		}
	}
	if end < 0 {
		return text, head, nil
	}
	var commits []string
	known := false
	for _, line := range lines[1:end] {
		key, value, ok := strings.Cut(line, ":")
		key, value = strings.ToLower(strings.TrimSpace(key)), strings.TrimSpace(value)
		if !ok || key == "" || strings.ContainsAny(key, " \t") {
			if strings.TrimSpace(line) == "" {
				continue
			}
			return text, outcomeHead{}, nil
		}
		switch key {
		case "summary":
			head.Summary = value
		case "commits", "commit":
			if value != "" {
				commits = append(commits, value)
			}
		case "check", "test", "ci":
			r, err := headResult(key, value, true)
			if err != nil {
				return "", outcomeHead{}, err
			}
			head.Results = append(head.Results, r)
		case "qa":
			r, err := headResult(key, value, false)
			if err != nil {
				return "", outcomeHead{}, err
			}
			head.Results = append(head.Results, r)
		default:
			continue
		}
		known = true
	}
	if !known {
		return text, outcomeHead{}, nil
	}
	head.Commits = strings.Join(commits, ", ")
	return strings.TrimSpace(strings.Join(lines[end+1:], "\n")), head, nil
}

// headResult reads a check line (name | state | summary | took) or a QA line (state | summary | took).
func headResult(key, value string, named bool) (RoundResult, error) {
	parts := strings.Split(value, "|")
	for i := range parts {
		parts[i] = strings.TrimSpace(parts[i])
	}
	at := func(i int) string {
		if i < len(parts) {
			return parts[i]
		}
		return ""
	}
	r := RoundResult{Name: "QA", Kind: "qa"}
	rest := 0
	if named {
		r = RoundResult{Name: at(0), Kind: "test"}
		if key == "ci" {
			r.Kind = "ci"
		}
		rest = 1
	}
	state, ok := headStates[strings.ToLower(at(rest))]
	switch {
	case r.Name == "":
		return r, fmt.Errorf("the head's %s line %q names no check: name | pass, fail or run | summary", key, value)
	case !ok && named:
		return r, fmt.Errorf("the head's %s line %q has no state: name | pass, fail or run | summary", key, value)
	case !ok:
		return r, fmt.Errorf("the head's qa line %q has no verdict: pass, fail or run | summary", value)
	}
	r.State, r.Summary, r.Took = state, at(rest+1), at(rest+2)
	return r, nil
}
