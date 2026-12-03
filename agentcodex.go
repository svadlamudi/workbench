//go:build darwin || linux

package main

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// The agent's Codex conversations (agent.go) and the walkthroughs Codex writes (walkthrough.go): a
// turn runs codex exec headless in a read-only sandbox (a task space's in a workspace-write one held
// to its folder), and its JSONL events become the turn's events as claude's stream-json does in
// runClaude, so the page shows both agents alike. codex takes no system prompt to append: the rules
// go in as developer instructions (-c developer_instructions), on every turn, and a question's images
// as files codex reads itself (-i), on a later turn too. The model a turn leaves to codex is its
// config's, which codexConfigModel reads.

var (
	// tomlBareKey is a TOML key that needs no quotes.
	tomlBareKey = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	// termEscapeRe is a terminal escape an interactive shell may print before a command's output: OSC
	// (ended by BEL or ST) or CSI.
	termEscapeRe = regexp.MustCompile("\x1b\\][^\x07\x1b]*(?:\x07|\x1b\\\\)|\x1b\\[[0-9;?]*[ -/]*[@-~]")
)

// The sandboxes a turn runs codex in: read-only for the board, the Today page, the workspaces and the
// walkthroughs; workspace-write for a task space, which codex may write in.
const ()

// codexWriteSettings hold a workspace-write sandbox to its directory: not /tmp or $TMPDIR, which it
// would let codex write in too, and no network for the commands codex runs; codex's own web search
// is live, as every Agent tab's is (codexLive).
var codexWriteSettings = slices.Concat([]string{"sandbox_workspace_write.network_access=false", "sandbox_workspace_write.exclude_slash_tmp=true",
	"sandbox_workspace_write.exclude_tmpdir_env_var=true"}, codexLive)

// codexLive turns codex's own web search on, live, whatever its config says, for every Agent tab's
// turn; its sandbox still keeps the commands codex runs off the network.
var codexLive = []string{"web_search=" + tomlString("live")}

// tomlKey is name as one TOML key: bare when it can be, else quoted.
func tomlKey(name string) string {
	if tomlBareKey.MatchString(name) {
		return name
	}
	return tomlString(name)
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

// codexHeading is what a summary of codex's reasoning is about: its first line, its bold heading
// unmarked, cut short.
func codexHeading(s string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(s), "\n")
	return agentLine(strings.Trim(strings.ReplaceAll(line, "**", ""), " #:"), 120)
}
