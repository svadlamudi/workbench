//go:build darwin || linux

package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/envs"
	"github.com/svadlamudi/workbench/internal/fsx"
)

const (
	// EnvCmdName is the subcommand's name: `workbench env`.
	EnvCmdName  = "env"
	envCmdUsage = `usage: workbench env <KEY or workspace path> [list]
       workbench env <KEY or workspace path> set <name> [--kind <kind>] [--title <text>] [--status <text>]
           [--tone ok|info|warn|bad|dim] [--url <url>] [--expires <RFC 3339 time>] [--note <text> | --note-file <file or ->]
           [--link <label>=<url>]... [--field <label>=<value>]... [--cmd <label>=<command>]... [--deployed <app>=<commit>[@<ref>]]...
           [--creds-file <file>] [--clear <field>]... [--replace] [--author <name>] [--patch <file or ->]
       workbench env <KEY or workspace path> remove <name> | --all

set changes only what it is given: --link, --field, --cmd and --deployed replace the item of their
label (app), an empty value removing it; --clear empties a field first; --replace starts the env afresh.
--patch reads the change as JSON, POST /api/envs/set's env without its name, the options applying after it.
A field never holds a secret: --creds-file names the 0600 file its tool keeps the logins in, a JSON array
of {role or label, email or user, password, url}, which the Env tab reads only as it shows them.`
	envCmdTimeout = time.Minute
)

func init() {
	agentrun.Subcommands[EnvCmdName] = func(args []string) int {
		return envCmd{getenv: os.Getenv, in: os.Stdin, out: os.Stdout, errOut: os.Stderr, now: time.Now}.run(args)
	}
}

// envCmd is a run of the command: where it reads its environment and --note-file -, and writes.
type envCmd struct {
	getenv      func(string) string
	in          io.Reader
	out, errOut io.Writer
	now         func() time.Time
}

// envCmdArgs are the command's arguments: the target, the verb, the env's name, and set's patch.
type envCmdArgs struct {
	target, verb, name  string
	all                 bool
	noteFile, patchFile string
	patch               envs.Patch
}

// envCmdOut is what the command prints: the workspace and its ticket's key, the env set, the envs
// removed, the workspace's envs, and why it stopped.
type envCmdOut struct {
	Workspace string      `json:"workspace,omitempty"`
	Key       string      `json:"key,omitempty"`
	Env       *envs.Env   `json:"env,omitempty"`
	Removed   []string    `json:"removed,omitempty"`
	Envs      *[]envs.Env `json:"envs,omitempty"`
	Error     string      `json:"error,omitempty"`
}

// parseEnvCmd reads the command's arguments, its options anywhere, as `--name value` or
// `--name=value`, with one dash or two.
func parseEnvCmd(args []string, now time.Time) (envCmdArgs, error) {
	var a envCmdArgs
	var words []string
	str := func(v string) *string { return &v }
	for i := 0; i < len(args); i++ {
		arg := args[i]
		name, value, joined := strings.Cut(strings.TrimPrefix(strings.TrimPrefix(arg, "-"), "-"), "=")
		if arg == "-" || !strings.HasPrefix(arg, "-") {
			words = append(words, arg)
			continue
		}
		switch name {
		case "h", "help", "replace", "all":
			if joined {
				return a, fmt.Errorf("--%s takes no value", name)
			}
		case "kind", "title", "status", "tone", "url", "expires", "note", "note-file", "link", "field", "cmd", "deployed", "clear", "author", "patch", "creds-file":
			if !joined {
				if i+1 == len(args) {
					return a, fmt.Errorf("--%s needs a value", name)
				}
				i++
				value = args[i]
			}
		default:
			return a, fmt.Errorf("unknown option %s", arg)
		}
		var err error
		p := &a.patch
		switch name {
		case "h", "help":
			return a, errWalkHelp
		case "replace":
			p.Replace = true
		case "all":
			a.all = true
		case "kind":
			p.Kind = str(value)
		case "title":
			p.Title = str(value)
		case "status":
			p.Status = str(value)
		case "tone":
			p.Tone = str(value)
		case "url":
			p.URL = str(value)
		case "expires":
			p.Expires = str(value)
		case "note":
			p.Note = str(value)
		case "note-file":
			a.noteFile = value
		case "patch":
			a.patchFile = value
		case "creds-file":
			if value != "" {
				abs, aerr := filepath.Abs(fsx.ExpandHome(value))
				if aerr != nil {
					return a, fmt.Errorf("bad --creds-file %q: %w", value, aerr)
				}
				value = abs
			}
			p.CredsFile = str(value)
		case "clear":
			p.Clear = append(p.Clear, value)
		case "author":
			p.Author = value
		case "link":
			var l, v string
			if l, v, err = pair("link", value); err == nil {
				p.Links = append(p.Links, envs.Link{Label: l, URL: v})
			}
		case "field":
			var l, v string
			if l, v, err = pair("field", value); err == nil {
				p.Fields = append(p.Fields, envs.Field{Label: l, Value: v})
			}
		case "cmd":
			var l, v string
			if l, v, err = pair("cmd", value); err == nil {
				p.Commands = append(p.Commands, envs.Command{Label: l, Cmd: v})
			}
		case "deployed":
			var app, v string
			if app, v, err = pair("deployed", value); err == nil {
				commit, ref, _ := strings.Cut(v, "@")
				d := envs.Deploy{App: app, Commit: strings.TrimSpace(commit), Ref: strings.TrimSpace(ref)}
				if d.Commit != "" || d.Ref != "" {
					d.At = now.UTC().Format(time.RFC3339)
				}
				p.Deployed = append(p.Deployed, d)
			}
		}
		if err != nil {
			return a, err
		}
	}
	if len(words) == 0 {
		return a, errors.New("name the workspace, by its ticket's key or a path in it")
	}
	a.target, words = words[0], words[1:]
	a.verb = "list"
	if len(words) > 0 {
		a.verb, words = words[0], words[1:]
	}
	setOnly := a.patch.Kind != nil || a.patch.Title != nil || a.patch.Status != nil || a.patch.Tone != nil || a.patch.URL != nil ||
		a.patch.Expires != nil || a.patch.Note != nil || a.noteFile != "" || len(a.patch.Links)+len(a.patch.Fields)+len(a.patch.Commands)+len(a.patch.Deployed)+len(a.patch.Clear) > 0 ||
		a.patch.Replace || a.patch.Author != "" || a.patchFile != "" || a.patch.CredsFile != nil
	switch a.verb {
	case "list":
		if len(words) > 0 {
			return a, fmt.Errorf("list takes no name, not %s", strings.Join(words, " "))
		}
	case "set", "remove":
		if len(words) > 1 {
			return a, fmt.Errorf("one env at a time, not %s", strings.Join(words, " and "))
		}
		if len(words) == 1 {
			a.name = words[0]
		}
	default:
		return a, fmt.Errorf("unknown verb %q: list, set or remove", a.verb)
	}
	switch {
	case a.verb != "set" && setOnly:
		return a, fmt.Errorf("the env's options go with set, not %s", a.verb)
	case a.verb != "remove" && a.all:
		return a, errors.New("--all goes with remove")
	case a.verb == "remove" && a.all && a.name != "":
		return a, errors.New("remove one env by its name, or --all, not both")
	case a.verb != "list" && !a.all && !envs.NameRe.MatchString(a.name):
		return a, fmt.Errorf("bad env name %q: lower-case letters, digits and dashes, starting with a letter, at most 32", a.name)
	case a.noteFile != "" && a.patch.Note != nil:
		return a, errors.New("--note or --note-file, not both")
	case a.noteFile == "-" && a.patchFile == "-":
		return a, errors.New("--note-file and --patch cannot both read stdin")
	}
	a.patch.Name = a.name
	return a, nil
}

// pair splits label=value at its first =.
func pair(flag, v string) (string, string, error) {
	label, value, ok := strings.Cut(v, "=")
	if !ok || strings.TrimSpace(label) == "" {
		return "", "", fmt.Errorf("bad --%s %q: give <label>=<value>", flag, v)
	}
	return strings.TrimSpace(label), strings.TrimSpace(value), nil
}

// run runs the command, returning its exit code: those of `workbench review`.
func (c envCmd) run(args []string) int {
	a, err := parseEnvCmd(args, c.now())
	if errors.Is(err, errWalkHelp) {
		fmt.Fprintln(c.out, envCmdUsage)
		return reviewExitOK
	}
	out := &envCmdOut{}
	if err != nil {
		fmt.Fprintln(c.errOut, envCmdUsage)
		return c.stop(out, reviewExitRefused, err)
	}
	if a.patchFile != "" {
		if err := c.readPatch(&a); err != nil {
			return c.stop(out, reviewExitRefused, fmt.Errorf("--patch: %w", err))
		}
	}
	if a.noteFile != "" {
		note, err := readCmdInput(a.noteFile, c.in)
		if err != nil {
			return c.stop(out, reviewExitRefused, fmt.Errorf("--note-file: %w", err))
		}
		a.patch.Note = &note
	}
	ctx, cancel := context.WithTimeout(context.Background(), envCmdTimeout)
	defer cancel()
	wc, ws, err := reviewCmd{getenv: c.getenv}.connect(ctx, a.target)
	if err != nil {
		return c.stop(out, reviewExitSetup, err)
	}
	out.Workspace = ws
	var ans struct {
		Key     string     `json:"key"`
		Env     *envs.Env  `json:"env"`
		Removed []string   `json:"removed"`
		Envs    []envs.Env `json:"envs"`
	}
	var code int
	var data []byte
	switch a.verb {
	case "list":
		code, data, err = wc.call(ctx, http.MethodGet, "/api/envs?"+url.Values{"workspace": {ws}}.Encode(), nil)
	case "set":
		code, data, err = wc.call(ctx, http.MethodPost, "/api/envs/set", map[string]any{"workspace": ws, "env": a.patch})
	case "remove":
		code, data, err = wc.call(ctx, http.MethodPost, "/api/envs/remove", map[string]any{"workspace": ws, "name": a.name, "all": a.all})
	}
	if err != nil || code != http.StatusOK {
		exit := reviewExitRefused
		if code == 0 || code == http.StatusNotFound && a.verb == "list" {
			exit = reviewExitSetup
		}
		return c.stop(out, exit, answerErr(a.verb, code, data, err))
	}
	if err := json.Unmarshal(data, &ans); err != nil {
		return c.stop(out, reviewExitSetup, fmt.Errorf("%s: Workbench's answer is no JSON: %w", a.verb, err))
	}
	list := ans.Envs
	if list == nil {
		list = []envs.Env{}
	}
	out.Key, out.Env, out.Removed, out.Envs = ans.Key, ans.Env, ans.Removed, &list
	c.print(out)
	return reviewExitOK
}

// readPatch reads --patch, a JSON object of what POST /api/envs/set takes as its env but the name,
// under the options given, which apply after it: a scalar replacing its, an item added to its lists.
func (c envCmd) readPatch(a *envCmdArgs) error {
	text, err := readCmdInput(a.patchFile, c.in)
	if err != nil {
		return err
	}
	var p envs.Patch
	dec := json.NewDecoder(strings.NewReader(text))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return fmt.Errorf("not an env's change: %w", err)
	}
	if p.Name != "" && p.Name != a.name {
		return fmt.Errorf("it names env %q, not %q", p.Name, a.name)
	}
	o := a.patch
	for _, f := range []struct{ dst, src **string }{{&p.Kind, &o.Kind}, {&p.Title, &o.Title}, {&p.Status, &o.Status}, {&p.Tone, &o.Tone},
		{&p.URL, &o.URL}, {&p.Expires, &o.Expires}, {&p.Note, &o.Note}, {&p.CredsFile, &o.CredsFile}} {
		if *f.src != nil {
			*f.dst = *f.src
		}
	}
	p.Links, p.Fields, p.Commands = append(p.Links, o.Links...), append(p.Fields, o.Fields...), append(p.Commands, o.Commands...)
	p.Deployed, p.Clear = append(p.Deployed, o.Deployed...), append(p.Clear, o.Clear...)
	p.Replace = p.Replace || o.Replace
	if o.Author != "" {
		p.Author = o.Author
	}
	p.Name = a.name
	a.patch = p
	return nil
}

// stop prints how far the command got and why it stopped, and returns its exit code.
func (c envCmd) stop(out *envCmdOut, exit int, err error) int {
	out.Error = err.Error()
	fmt.Fprintln(c.errOut, "env: "+out.Error)
	c.print(out)
	return exit
}

func (c envCmd) print(out *envCmdOut) {
	data, _ := json.MarshalIndent(out, "", "  ")
	fmt.Fprintln(c.out, string(data))
}
