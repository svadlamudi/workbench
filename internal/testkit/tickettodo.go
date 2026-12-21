//go:build darwin || linux

package testkit

import (
	"time"
)

// StandInTodo plays the ticket CLI for Back to To Do, logging and refusing overlaps as StandInTicket
// does. clean KEY --reset removes KEY's space, unless .refuse-KEY lists what blocks it (which its dry
// run lists under "but is blocked by:", and only --force gets past) or .fail-KEY makes it fail with
// what that holds; while .slow exists it sleeps for the seconds in it first, and a call HoldCLI holds
// waits, logged, until the test lets it go. set fails while
// .refuse-set exists and refuses status todo while KEY's space exists, as the CLI does; archive fails
// while .refuse-archive exists.
const StandInTodo = `#!/bin/sh
dir=@DIR@ log=@LOG@ spaces=@SPACES@
mkdir "$dir/.busy" 2>/dev/null || { echo OVERLAP >> "$log"; exit 99; }
trap 'rmdir "$dir/.busy"' EXIT
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> "$log"; rm -f "$rec"
` + holdCall + `
case "$1" in
clean)
	if [ -e "$dir/.slow" ]; then sleep "$(cat "$dir/.slow")"; fi
	[ "$3" = --reset ] || { echo "ticket: $2 is not merged or done" >&2; exit 1; }
	plan='  nothing to remove'
	if [ -d "$spaces/$2" ]; then plan="  web: remove $spaces/$2/web (git worktree remove)
  web: delete branch me/$2"; fi
	if [ "$4" = --dry-run ]; then
		printf '%s clean --reset would:\n%s\n' "$2" "$plan"
		if [ -e "$dir/.refuse-$2" ]; then echo 'but is blocked by:'; cat "$dir/.refuse-$2"; fi
		exit 0
	fi
	if [ -e "$dir/.refuse-$2" ] && [ "$4" != --force ]; then printf 'ticket: %s not cleaned:\n' "$2" >&2; cat "$dir/.refuse-$2" >&2; exit 1; fi
	if [ -e "$dir/.fail-$2" ]; then cat "$dir/.fail-$2" >&2; exit 1; fi
	rm -rf "$spaces/$2"
	printf '%s cleaned:\n%s\n' "$2" "$plan"
	if [ "$4" = --force ]; then echo "forced; what it discarded is backed up in /b/$2"; fi ;;
set)
	if [ -e "$dir/.refuse-set" ]; then echo 'ticket: the ledger is locked' >&2; exit 1; fi
	if [ "$4" = todo ] && [ -e "$spaces/$2" ]; then echo "ticket: $2 still has its space; run ticket clean $2 --reset first" >&2; exit 1; fi
	sed "s/\"status\": \"[a-z-]*\"/\"status\": \"$4\"/" "$dir/$2.json" > "$dir/$2.tmp" && mv "$dir/$2.tmp" "$dir/$2.json"
	echo "$2: $3=$4" ;;
archive)
	if [ -e "$dir/.refuse-archive" ]; then echo 'ticket: the archive is locked' >&2; exit 1; fi
	mkdir -p "$dir/archive" && mv "$dir/$2.json" "$dir/archive/$2.json" && echo "$2 archived to $dir/archive/$2.json" ;;
*) echo "ticket: unknown command $1" >&2; exit 1 ;;
esac
`

// TodoNow is the clock of the Back to To Do tests.
var TodoNow = time.Date(2026, 10, 19, 12, 0, 0, 0, time.UTC)
