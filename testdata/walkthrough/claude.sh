#!/bin/sh
# A stand-in for claude -p --output-format stream-json. It logs its directory and arguments to
# $WT_LOG (fields end in \037, calls in \036), its pid to $WT_PIDS and its ENABLE_CLAUDEAI_MCP_SERVERS
# to $WT_LOG.connectors, then plays the canned stream
# next to it that its prompt asks for, with @SESSION@ and @ROOT@ filled in. Like claude started by
# an interactive login shell, it prints terminal escapes before its first line and a warning on stderr.
#   WT_GENERATE, WT_FIX, WT_FINISH  the stream for a new walkthrough, for fixing one and for finishing
#                        a run cut off at its time limit (code: a tour of the main space's code
#                        across api and worker; ticket: of a ticket's workspace, its repo app;
#                        crash: fail at once)
#   WT_GATE              a hold (testkit.Hold): at its #gate line the stream marks <gate>.reached and
#                        waits while the file is there and the test that shut it runs (testkit.HoldSh)
#   WT_NEW_SESSION       the conversation id to report instead of the one asked for
#   WT_NO_CONVERSATION   set: refuse --resume as claude does a conversation it does not have
here=$(dirname "$0")
{ printf 'cwd=%s\037' "$PWD"; printf '%s\037' "$@"; printf '\036'; } >> "$WT_LOG"
if [ -n "${WT_PIDS:-}" ]; then echo $$ >> "$WT_PIDS"; fi
printf '%s' "${ENABLE_CLAUDEAI_MCP_SERVERS-unset}" > "$WT_LOG.connectors"
session= resume= prompt=
while [ $# -gt 0 ]; do
	case "$1" in
	--session-id) session=$2; shift ;;
	--resume) session=$2 resume=1; shift ;;
	--) prompt=$2; break ;;
	esac
	shift
done
case "$prompt" in
"The walkthrough JSON has problems"*) stream=${WT_FIX:-fix} ;;
"The reviewer asks"*) stream=ask ;;
"You ran out of time"*) stream=${WT_FINISH:-finish} ;;
*) stream=${WT_GENERATE:-generate} ;;
esac
printf '\033]1337;RemoteHost=me@devbox\007\033]1337;CurrentDir=%s\007' "$PWD"
printf '\033[33m[oh-my-zsh] The github plugin is deprecated.\033[39m\n' >&2
if [ -n "$resume" ] && [ -n "${WT_NO_CONVERSATION:-}" ]; then
	echo "No conversation found with session ID: $session" >&2
	exit 1
fi
if [ "$stream" = crash ]; then
	echo 'error: unknown option --frobnicate' >&2
	exit 3
fi
sed -e "s|@SESSION@|${WT_NEW_SESSION:-$session}|g" -e "s|@ROOT@|$PWD|g" "$here/$stream.jsonl" |
	while IFS= read -r line; do
		if [ "$line" = '#gate' ]; then
			if { read -r hold_pid <"${WT_GATE:-}"; } 2>/dev/null; then : >"$WT_GATE.reached"; while [ -e "$WT_GATE" ] && kill -0 "$hold_pid" 2>/dev/null; do sleep 0.02; done; fi
			continue
		fi
		printf '%s\n' "$line"
	done
