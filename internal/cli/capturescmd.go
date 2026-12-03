//go:build darwin || linux

package cli

import (
	"cmp"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/svadlamudi/workbench/internal/agentrun"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/textx"
)

const (
	capturesCmdName  = "captures"
	capturesCmdUsage = "usage: workbench captures [<KEY>… | --all] --from <folder> [--dry-run]"
)

// The exit codes of `workbench captures`.
const (
	capturesExitOK      = 0
	capturesExitFailed  = 1
	CapturesExitRefused = 2
)

// errCapturesHelp asks for the command's usage.
var errCapturesHelp = errors.New("help")

func init() {
	agentrun.Subcommands[capturesCmdName] = func(args []string) int {
		return capturesCmd{getenv: os.Getenv, out: os.Stdout, errOut: os.Stderr}.run(args)
	}
}

// capturesCmd is a run of the command: where it reads its environment and writes.
type capturesCmd struct {
	getenv      func(string) string
	out, errOut io.Writer
}

// capturesArgs are the command's arguments: the tickets' keys or all, the folder to move from, and
// whether it only says what would move.
type capturesArgs struct {
	keys   []string
	all    bool
	from   string
	dryRun bool
}

// parseCapturesCmd reads the command's arguments, its options before or after the keys, as `--name
// value` or `--name=value`, with one dash or two; a key named twice counts once.
func parseCapturesCmd(args []string) (capturesArgs, error) {
	var a capturesArgs
	for i := 0; i < len(args); i++ {
		arg := args[i]
		name, value, joined := strings.Cut(strings.TrimPrefix(strings.TrimPrefix(arg, "-"), "-"), "=")
		switch {
		case !strings.HasPrefix(arg, "-"):
			if !slices.Contains(a.keys, arg) {
				a.keys = append(a.keys, arg)
			}
		case (name == "h" || name == "help") && !joined:
			return a, errCapturesHelp
		case name == "all" && !joined:
			a.all = true
		case name == "dry-run" && !joined:
			a.dryRun = true
		case name == "from":
			if !joined {
				if i+1 == len(args) {
					return a, errors.New("--from needs a folder")
				}
				i++
				value = args[i]
			}
			a.from = value
		default:
			return a, fmt.Errorf("unknown option %s", arg)
		}
	}
	switch {
	case a.from == "":
		return a, errors.New("name the folder to move them from: --from <folder>")
	case a.all && len(a.keys) > 0:
		return a, errors.New("name the tickets or --all, not both")
	case !a.all && len(a.keys) == 0:
		return a, errors.New("name the tickets, by their keys, or --all")
	}
	return a, nil
}

// run runs the command, returning its exit code.
func (c capturesCmd) run(args []string) int {
	a, err := parseCapturesCmd(args)
	if errors.Is(err, errCapturesHelp) {
		fmt.Fprintln(c.out, capturesCmdUsage)
		return capturesExitOK
	}
	if err == nil {
		a.from, err = capturesFolder(a.from)
	}
	if err != nil {
		fmt.Fprintln(c.errOut, "captures: "+err.Error())
		fmt.Fprintln(c.errOut, capturesCmdUsage)
		return CapturesExitRefused
	}
	path := cmp.Or(c.getenv(configpkg.AgentConfigEnv), configpkg.DefaultConfigPath(c.getenv))
	cfg, err := configpkg.ReadConfig(path)
	if err != nil {
		fmt.Fprintf(c.errOut, "captures: cannot read the config %s: %v\n", path, err)
		return CapturesExitRefused
	}
	ents, err := os.ReadDir(a.from)
	if err != nil {
		fmt.Fprintf(c.errOut, "captures: cannot read %s: %v\n", a.from, err)
		return CapturesExitRefused
	}
	if !a.all {
		exit := capturesExitOK
		for _, key := range a.keys {
			exit = max(exit, c.ticket(cfg, key, a, ents, true))
		}
		return exit
	}
	exit, found := capturesExitOK, false
	for _, t := range (&ledgerpkg.Ledger{}).Read(cfg.EffectiveTicketsDir()) {
		if spaces.TicketSpace(cfg, t.Key) != "" && len(capturesOf(t.Key, ents)) > 0 {
			found = true
			exit = max(exit, c.ticket(cfg, t.Key, a, ents, false))
		}
	}
	if !found {
		fmt.Fprintf(c.out, "no captures of a ticket with a workspace in %s\n", a.from)
	}
	return exit
}

// capturesFolder is the folder to move from, absolute, ~ expanded; an error for one that is none.
func capturesFolder(from string) (string, error) {
	dir, err := filepath.Abs(fsx.ExpandHome(from))
	if err == nil {
		var fi os.FileInfo
		if fi, err = os.Stat(dir); err == nil && !fi.IsDir() {
			err = errors.New("not a folder")
		}
	}
	if err != nil {
		return "", fmt.Errorf("%s is not a folder", cmp.Or(dir, from))
	}
	return dir, nil
}

// capturesOf are the names of key's captures among a folder's entries: regular files named for it as
// the Artifacts listing names them (ArtifactName).
func capturesOf(key string, ents []fs.DirEntry) []string {
	var names []string
	for _, e := range ents {
		if _, ok := review.ArtifactName(key, e.Name()); ok && e.Type().IsRegular() {
			names = append(names, e.Name())
		}
	}
	return names
}

// ticket moves ticket key's captures among the folder's entries into its space's <docs folder>/qa,
// or with --dry-run lists them, and prints its line; one without captures is said only when it was
// named (named). It answers the command's exit code for the ticket.
func (c capturesCmd) ticket(cfg *configpkg.Config, key string, a capturesArgs, ents []fs.DirEntry, named bool) int {
	if !spaces.ArtifactKey(key) {
		fmt.Fprintf(c.errOut, "%s: not a ticket's key\n", key)
		return CapturesExitRefused
	}
	dir, refused := spaces.SpaceCapturesDir(cfg, key)
	switch {
	case dir == "":
		fmt.Fprintf(c.errOut, "%s: no workspace at %s\n", key, filepath.Join(cfg.EffectiveSpacesDir(), key))
		return CapturesExitRefused
	case refused != "":
		fmt.Fprintf(c.errOut, "%s: %s is %s\n", key, refused, spaces.ErrNotOwnFolder)
		return CapturesExitRefused
	}
	names := capturesOf(key, ents)
	if len(names) == 0 {
		if named {
			fmt.Fprintf(c.out, "%s: no captures in %s\n", key, a.from)
		}
		return capturesExitOK
	}
	if a.dryRun {
		c.dryRun(key, dir, names)
		return capturesExitOK
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		fmt.Fprintf(c.errOut, "%s: cannot make %s: %v\n", key, dir, err)
		return capturesExitFailed
	}
	moved, skipped, failed := 0, 0, 0
	for _, name := range names {
		switch err := fsx.MoveFile(filepath.Join(a.from, name), filepath.Join(dir, name)); {
		case errors.Is(err, fs.ErrExist):
			skipped++
		case err != nil:
			failed++
			fmt.Fprintf(c.errOut, "%s: cannot move %s: %v\n", key, name, err)
		default:
			moved++
		}
	}
	fmt.Fprintf(c.out, "%s: %s moved%s\n", key, textx.CountNoun(moved, "capture"), capturesTail(skipped, failed))
	if failed > 0 {
		return capturesExitFailed
	}
	return capturesExitOK
}

// dryRun says which of key's captures would move into dir, its <docs folder>/qa, and which it would
// skip as dir holds their names, each on a line of its own.
func (c capturesCmd) dryRun(key, dir string, names []string) {
	var lines []string
	skipped := 0
	for _, name := range names {
		if _, err := os.Lstat(filepath.Join(dir, name)); err == nil {
			skipped++
			name += " (exists)"
		}
		lines = append(lines, "  "+name+"\n")
	}
	fmt.Fprintf(c.out, "%s: %s would move into %s%s\n%s", key, textx.CountNoun(len(names)-skipped, "capture"), dir, capturesTail(skipped, 0), strings.Join(lines, ""))
}

// capturesTail is what a ticket's line says after its captures moved: those skipped and those that
// failed.
func capturesTail(skipped, failed int) string {
	var tail string
	if skipped > 0 {
		tail += fmt.Sprintf(", %d skipped (exists)", skipped)
	}
	if failed > 0 {
		tail += fmt.Sprintf(", %d failed", failed)
	}
	return tail
}
