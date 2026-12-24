//go:build darwin || linux

package testkit

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// StandInTicket plays the ticket tool against the ledger copy: it logs each call's arguments
// (one per line, then ----), refuses to run while another call runs, and acts out the commands the
// routes use. board waits at the gate while it is shut (a Hold), until the test lets it go; space
// makes the ticket's space unless .space-fails exists in the ledger dir.
const StandInTicket = `#!/bin/sh
dir=@DIR@ log=@LOG@ gate=@GATE@ web=@WEB@ spaces=@SPACES@
mkdir "$dir/.busy" 2>/dev/null || { echo OVERLAP >> "$log"; exit 99; }
trap 'rmdir "$dir/.busy"' EXIT
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> "$log"; rm -f "$rec"
case "$1" in
start)
	key=$2 title= jira=
	shift 2
	while [ $# -gt 0 ]; do
		case "$1" in
		--title) title=$2; shift ;;
		--jira) jira=$2; shift ;;
		esac
		shift
	done
	case "$title" in *fail-start*) echo "ticket: cannot start $key" >&2; exit 1 ;; *no-entry*) echo "$key: research"; exit 0 ;; esac
	esc() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
	[ -f "$dir/$key.json" ] || printf '{"key": "%s", "title": "%s", "jira": "%s", "status": "research", "started": "2026-10-16", "updated": "2026-10-16T08:00:00Z", "completed": null, "repos": {}, "sessions": {}}\n' \
		"$key" "$(esc "$title")" "$(esc "$jira")" > "$dir/$key.json"
	echo "$key: research" ;;
repo) echo "$2: {\"pr\":\"$5\"}" ;;
board)
	if [ -e "$gate" ]; then : > "$gate.reached"; while [ -e "$gate" ]; do sleep 0.02; done; fi
	sed 's/"status": "implementing"/"status": "in-review"/' "$dir/T-1.json" > "$dir/T-1.tmp" && mv "$dir/T-1.tmp" "$dir/T-1.json"
	echo "Ticket board"
	echo "jira: twg batch read failed; statuses may be stale" >&2 ;;
set)
	sed "s/\"status\": \"[a-z-]*\"/\"status\": \"$4\"/" "$dir/$2.json" > "$dir/$2.tmp" && mv "$dir/$2.tmp" "$dir/$2.json"
	echo "$2: $3=$4" ;;
clean)
	if [ "$2" = T-5 ] && [ "$3" != --force ]; then printf 'ticket: T-5 not cleaned:\n  api: uncommitted changes in /x\n' >&2; exit 1; fi
	if [ "$3" = --force ]; then printf '%s cleaned:\n  api: remove /x (git worktree remove)\nforced; what it discarded is backed up in /b/%s\n' "$2" "$2"; exit 0; fi
	if [ "$3" = --dry-run ]; then printf '%s clean would:\n  web: delete merged branch me/%s\n' "$2" "$2"; exit 0; fi
	git -C "$web" branch -q -D "me/$2" 2>/dev/null
	printf '%s cleaned:\n  web: delete merged branch me/%s\n' "$2" "$2" ;;
archive) mkdir -p "$dir/archive" && mv "$dir/$2.json" "$dir/archive/$2.json" && echo "$2 archived to $dir/archive/$2.json" ;;
space)
	if [ -e "$dir/.space-fails" ]; then echo "ticket: cannot add the worktrees of $2" >&2; exit 1; fi
	mkdir -p "$spaces/$2" && echo "$2: space $spaces/$2" ;;
*) echo "ticket: unknown command $1" >&2; exit 1 ;;
esac
`

// StandInGH plays gh pr list for the branches of the fixture tickets, logging its arguments.
const StandInGH = `#!/bin/sh
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> @LOG@; rm -f "$rec"
repo= head=
while [ $# -gt 0 ]; do
	case "$1" in
	--repo) repo=$2; shift ;;
	--head) head=$2; shift ;;
	esac
	shift
done
case "$repo $head" in
'example/web me/T-1') echo '[{"number":9,"url":"https://github.com/example/web/pull/9","state":"CLOSED","mergedAt":null,"updatedAt":"2026-10-01T00:00:00Z"},{"number":11,"url":"https://github.com/example/web/pull/11","state":"MERGED","mergedAt":"2026-10-14T10:00:00Z","updatedAt":"2026-10-14T10:01:00Z"}]' ;;
'example/api me/T-1') echo '[{"number":8,"url":"https://github.com/example/api/pull/8","state":"MERGED","mergedAt":"2026-10-09T10:00:00Z","updatedAt":"2026-10-09T10:00:00Z"},{"number":12,"url":"https://github.com/example/api/pull/12","state":"OPEN","mergedAt":null,"updatedAt":"2026-10-15T08:00:00Z"}]' ;;
'example/web me/T-4') echo '[]' ;;
*) echo "GraphQL: Could not resolve to a Repository with the name '$repo'. (repository)" >&2; exit 1 ;;
esac
`

// CopyTicketFixtures copies testdata/tickets to dst, filling in the clones and spaces dirs.
func CopyTicketFixtures(t *testing.T, dst, src, spaces string) string {
	t.Helper()
	fill := strings.NewReplacer("{SRC}", src, "{SPACES}", spaces)
	ents, err := os.ReadDir(filepath.Join("testdata", "tickets"))
	if err != nil {
		t.Fatal(err)
	}
	for _, ent := range ents {
		data, err := os.ReadFile(filepath.Join("testdata", "tickets", ent.Name()))
		if err != nil {
			t.Fatal(err)
		}
		WriteFile(t, filepath.Join(dst, ent.Name()), fill.Replace(string(data)))
	}
	return dst
}

// CloneAt makes a main clone at dir with one commit on main and the given origin: a copy of the
// binary's clone template, modes kept (git's objects are read-only), its index refreshed, as one made
// by init, add and commit has it. A ticket env makes three, so one git run in place of four saves
// thousands in a package's tests.
func CloneAt(t *testing.T, dir, origin string) {
	t.Helper()
	template, err := cloneTemplate()
	if err != nil {
		t.Fatal(err)
	}
	if err := copyTree(dir, template); err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(filepath.Join(dir, ".git", "config"), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, err = fmt.Fprintf(f, "[remote \"origin\"]\n\turl = %s\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n", origin)
	if err = errors.Join(err, f.Close()); err != nil {
		t.Fatal(err)
	}
	Git(t, dir, "update-index", "-q", "--refresh")
}

// cloneTemplate makes, once, the repo CloneAt copies: README on main, with no hooks. Main removes it.
var cloneTemplate = sync.OnceValues(func() (string, error) {
	dir, err := os.MkdirTemp("", "testkit-clone-")
	if err != nil {
		return "", err
	}
	cloneTemplateDir = dir
	if err := os.WriteFile(filepath.Join(dir, "README"), []byte("x\n"), 0o644); err != nil {
		return "", err
	}
	for _, args := range [][]string{{"init", "-q", "-b", "main"}, {"add", "-A"}, {"commit", "-q", "-m", "init"}} {
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		cmd.Env = os.Environ()
		for _, kv := range gitEnv {
			cmd.Env = append(cmd.Env, kv[0]+"="+kv[1])
		}
		if out, err := cmd.CombinedOutput(); err != nil {
			return "", fmt.Errorf("clone template: git %v: %v\n%s", args, err, out)
		}
	}
	return dir, os.RemoveAll(filepath.Join(dir, ".git", "hooks"))
})

// copyTree copies the dirs and files under src to dst, each with its mode. The template holds no
// links (HEAD is a file; its hooks dir is gone), so one is refused rather than followed.
func copyTree(dst, src string) error {
	return filepath.WalkDir(src, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		to := filepath.Join(dst, rel)
		switch {
		case d.IsDir():
			return os.MkdirAll(to, info.Mode().Perm())
		case !info.Mode().IsRegular():
			return fmt.Errorf("clone template: %s is not a file or dir", rel)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(to, data, info.Mode().Perm())
	})
}

// cloneTemplateDir is cloneTemplate's dir once made, for Main to remove.
var cloneTemplateDir string

// holdCall is a stand-in's wait while HoldCLI holds the call, its arguments joined by spaces.
const holdCall = `while [ -e "$dir/.hold-$*" ]; do sleep 0.02; done`

// HoldCLI holds the calls named (their arguments joined by spaces) of the stand-in whose ledger dir is
// dir, StandInCloseOut or StandInTodo: each, logged, waits until let go, so that a test acts while
// it runs, however slow the machine. let(call) lets one go; the test's end lets go any still held.
func HoldCLI(t *testing.T, dir string, calls ...string) (let func(call string)) {
	t.Helper()
	let = func(call string) {
		if err := os.Remove(filepath.Join(dir, ".hold-"+call)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			t.Error(err)
		}
	}
	for _, c := range calls {
		WriteFile(t, filepath.Join(dir, ".hold-"+c), "")
		t.Cleanup(func() { let(c) })
	}
	return let
}

// Invocations reads a stand-in's log: the arguments of each call.
func Invocations(t *testing.T, path string) [][]string {
	t.Helper()
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "OVERLAP") {
		t.Errorf("two ticket commands ran at once:\n%s", data)
	}
	var calls [][]string
	var args []string
	for line := range strings.SplitSeq(strings.TrimSuffix(string(data), "\n"), "\n") {
		if line == "----" {
			calls, args = append(calls, args), nil
		} else if line != "" {
			args = append(args, line)
		}
	}
	return calls
}

func Joined(calls [][]string) []string {
	var out []string
	for _, c := range calls {
		out = append(out, strings.Join(c, " "))
	}
	return out
}

// StandInCloseOut plays the ticket CLI for close-outs, logging and refusing overlaps as StandInTicket
// does. board fails while .board-fails exists in the ledger dir; else it moves the tickets with a
// .merge-KEY to merged, those with a .review-KEY to in-review, and stamps every jira_sync checked now, as a Jira read does, unless
// .jira-fails exists: then it only warns. clean KEY refuses, printing .refuse-KEY, while that exists
// (its dry run lists the refusal's lines as blocking), fails printing .fail-KEY while that exists,
// and else has nothing to remove, or its dry run lists the lines of .plan-KEY; set fails while .refuse-set exists. While .slow exists, board
// sleeps for the seconds in it once it has done its work, and clean first. A call HoldCLI holds
// waits, logged, until the test lets it go.
const StandInCloseOut = `#!/bin/sh
dir=@DIR@ log=@LOG@
mkdir "$dir/.busy" 2>/dev/null || { echo OVERLAP >> "$log"; exit 99; }
trap 'rmdir "$dir/.busy"' EXIT
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> "$log"; rm -f "$rec"
` + holdCall + `
case "$1" in
board)
	if [ -e "$dir/.board-fails" ]; then echo 'ticket: gh: not logged in' >&2; exit 1; fi
	for m in "$dir"/.merge-*; do
		[ -e "$m" ] || continue
		f="$dir/${m##*/.merge-}.json"
		sed 's/"status": "[a-z-]*"/"status": "merged"/' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
	done
	for m in "$dir"/.review-*; do
		[ -e "$m" ] || continue
		f="$dir/${m##*/.review-}.json"
		sed 's/"status": "[a-z-]*"/"status": "in-review"/' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
	done
	if [ -e "$dir/.jira-fails" ]; then
		echo 'jira: twg batch read failed; statuses may be stale' >&2
	else
		now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
		for f in "$dir"/*.json; do
			sed "s/\"checked\": \"[^\"]*\"/\"checked\": \"$now\"/" "$f" > "$f.tmp" && mv "$f.tmp" "$f"
		done
	fi
	if [ -e "$dir/.slow" ]; then sleep "$(cat "$dir/.slow")"; fi
	echo "Ticket board" ;;
clean)
	if [ -e "$dir/.slow" ]; then sleep "$(cat "$dir/.slow")"; fi
	if [ "$3" = --dry-run ]; then
		printf '%s clean would:\n' "$2"
		if [ -e "$dir/.plan-$2" ]; then cat "$dir/.plan-$2"; else echo '  nothing to remove'; fi
		if [ -e "$dir/.refuse-$2" ]; then echo 'but is blocked by:'; sed 1d "$dir/.refuse-$2"; fi
		exit 0
	fi
	if [ -e "$dir/.refuse-$2" ]; then cat "$dir/.refuse-$2" >&2; exit 1; fi
	if [ -e "$dir/.fail-$2" ]; then cat "$dir/.fail-$2" >&2; exit 1; fi
	printf '%s cleaned:\n  nothing to remove\n' "$2" ;;
set)
	if [ -e "$dir/.refuse-set" ]; then echo 'ticket: the ledger is locked' >&2; exit 1; fi
	sed "s/\"status\": \"[a-z-]*\"/\"status\": \"$4\"/" "$dir/$2.json" > "$dir/$2.tmp" && mv "$dir/$2.tmp" "$dir/$2.json"
	echo "$2: $3=$4" ;;
*) echo "ticket: unknown command $1" >&2; exit 1 ;;
esac
`
