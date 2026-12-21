//go:build darwin || linux

package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/asks"
)

const (
	// AskCmdName is the subcommand's name: `workbench ask`.
	AskCmdName  = "ask"
	askCmdUsage = `usage: workbench ask set --kind <kind> --title <text> [--workspace <KEY or path>] [--id <id>]
           [--option '<label>|<detail>|recommended']... [--explainer <file or ->] [--ref <R-04>] [--asked-by <who>]
           [--detail <text>] [--context <line>] [--session <tmux session>]
       workbench ask done|obsolete --id <id> [--why <text>] [--workspace <KEY or path>]

set raises an ask the Needs you tab shows until the user answers it (the answer comes to the session as a
message) or the agent marks it done or obsolete. The workspace is the current directory's unless named.`
	askCmdTimeout = time.Minute
)

func init() {
	agentrun.Subcommands[AskCmdName] = func(args []string) int {
		return askCmd{getenv: os.Getenv, in: os.Stdin, out: os.Stdout, errOut: os.Stderr}.run(args)
	}
}

type askCmd struct {
	getenv      func(string) string
	in          io.Reader
	out, errOut io.Writer
}

type askCmdArgs struct {
	verb, target, why, explainerFile string
	ask                              asks.Ask
}

type askCmdOut struct {
	Workspace string    `json:"workspace,omitempty"`
	Ask       *asks.Ask `json:"ask,omitempty"`
	Error     string    `json:"error,omitempty"`
}

var errAskHelp = errors.New("help")

func parseAskCmd(args []string) (askCmdArgs, error) {
	a := askCmdArgs{target: "."}
	if len(args) == 0 {
		return a, errors.New("name a verb: set, done or obsolete")
	}
	if args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		return a, errAskHelp
	}
	a.verb = args[0]
	if a.verb != "set" && a.verb != "done" && a.verb != "obsolete" {
		return a, fmt.Errorf("unknown verb %q", a.verb)
	}
	for i := 1; i < len(args); i++ {
		name, value, inline := strings.Cut(strings.TrimLeft(args[i], "-"), "=")
		if !strings.HasPrefix(args[i], "-") {
			return a, fmt.Errorf("unexpected %q", args[i])
		}
		if !inline {
			if i+1 >= len(args) {
				return a, fmt.Errorf("--%s needs a value", name)
			}
			i++
			value = args[i]
		}
		switch name {
		case "workspace":
			a.target = value
		case "id":
			a.ask.ID = value
		case "kind":
			a.ask.Kind = value
		case "title":
			a.ask.Title = value
		case "detail":
			a.ask.Detail = value
		case "context":
			a.ask.Context = value
		case "ref":
			a.ask.Ref = value
		case "asked-by":
			a.ask.AskedBy = value
		case "session":
			a.ask.Session = value
		case "explainer":
			a.explainerFile = value
		case "why":
			a.why = value
		case "option":
			parts := strings.SplitN(value, "|", 3)
			o := asks.Option{Label: strings.TrimSpace(parts[0])}
			if len(parts) > 1 {
				o.Detail = strings.TrimSpace(parts[1])
			}
			o.Recommended = len(parts) > 2 && strings.TrimSpace(parts[2]) == "recommended"
			a.ask.Options = append(a.ask.Options, o)
		default:
			return a, fmt.Errorf("unknown option --%s", name)
		}
	}
	if a.verb != "set" && a.ask.ID == "" {
		return a, fmt.Errorf("%s needs --id", a.verb)
	}
	return a, nil
}

func (c askCmd) run(args []string) int {
	a, err := parseAskCmd(args)
	if errors.Is(err, errAskHelp) {
		fmt.Fprintln(c.out, askCmdUsage)
		return reviewExitOK
	}
	out := &askCmdOut{}
	if err != nil {
		fmt.Fprintln(c.errOut, askCmdUsage)
		return c.stop(out, reviewExitRefused, err)
	}
	if a.explainerFile != "" {
		text, err := readCmdInput(a.explainerFile, c.in)
		if err != nil {
			return c.stop(out, reviewExitRefused, fmt.Errorf("--explainer: %w", err))
		}
		a.ask.Explainer = text
	}
	ctx, cancel := context.WithTimeout(context.Background(), askCmdTimeout)
	defer cancel()
	wc, ws, err := reviewCmd{getenv: c.getenv}.connect(ctx, a.target)
	if err != nil {
		return c.stop(out, reviewExitSetup, err)
	}
	out.Workspace = ws
	var code int
	var data []byte
	switch a.verb {
	case "set":
		code, data, err = wc.call(ctx, http.MethodPost, "/api/asks/set", map[string]any{"workspace": ws, "ask": a.ask})
	default:
		code, data, err = wc.call(ctx, http.MethodPost, "/api/asks/"+a.verb, map[string]any{"id": a.ask.ID, "why": a.why})
	}
	if err != nil || code != http.StatusOK {
		exit := reviewExitRefused
		if code == 0 {
			exit = reviewExitSetup
		}
		return c.stop(out, exit, answerErr(a.verb, code, data, err))
	}
	var ans struct {
		Ask asks.Ask `json:"ask"`
	}
	if err := json.Unmarshal(data, &ans); err != nil {
		return c.stop(out, reviewExitSetup, fmt.Errorf("%s: Workbench's answer is no JSON: %w", a.verb, err))
	}
	out.Ask = &ans.Ask
	c.print(out)
	return reviewExitOK
}

func (c askCmd) stop(out *askCmdOut, exit int, err error) int {
	out.Error = err.Error()
	fmt.Fprintln(c.errOut, "ask: "+out.Error)
	c.print(out)
	return exit
}

func (c askCmd) print(out *askCmdOut) {
	data, _ := json.MarshalIndent(out, "", "  ")
	fmt.Fprintln(c.out, string(data))
}
