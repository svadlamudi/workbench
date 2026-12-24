#!/bin/sh
# A stand-in for claude -p --output-format stream-json, for the agent's tests. It logs its
# directory and arguments to $AG_LOG (fields end in \037, calls in \036), the GH_BROWSER the
# commands it runs would get to $AG_LOG.browser and its ENABLE_CLAUDEAI_MCP_SERVERS to
# $AG_LOG.connectors, then plays a canned stream next to it with
# @SESSION@ and @ROOT@ filled in. Like claude started by an interactive shell, it prints terminal
# escapes before its first line and a warning on stderr.
#   AG_STREAM       the stream to play: answer (the default), error, or crash (fail at once)
#   AG_GATE         a hold (testkit.Hold): at its #gate line the stream marks <gate>.reached and
#                   waits while the file is there and the test that shut it runs (testkit.HoldSh)
#   AG_NEW_SESSION  the conversation id to report instead of the one asked for
#   AG_NO_CONVERSATION  set: refuse --resume as claude does a conversation it does not have
here=$(dirname "$0")
{ printf 'cwd=%s\037' "$PWD"; printf '%s\037' "$@"; printf '\036'; } >> "$AG_LOG"
printf '%s' "${GH_BROWSER-unset}" > "$AG_LOG.browser"
printf '%s' "${ENABLE_CLAUDEAI_MCP_SERVERS-unset}" > "$AG_LOG.connectors"
session= resume=
while [ $# -gt 0 ]; do
	case "$1" in
	--session-id) session=$2; shift ;;
	--resume) session=$2 resume=1; shift ;;
	--) break ;;
	esac
	shift
done
printf '\033]1337;RemoteHost=me@devbox\007\033]1337;CurrentDir=%s\007' "$PWD"
printf '\033[33m[oh-my-zsh] The github plugin is deprecated.\033[39m\n' >&2
if [ -n "$resume" ] && [ -n "${AG_NO_CONVERSATION:-}" ]; then
	echo "No conversation found with session ID: $session" >&2
	exit 1
fi
stream=${AG_STREAM:-answer}
if [ "$stream" = crash ]; then
	echo 'error: unknown option --frobnicate' >&2
	exit 3
fi
sed -e "s|@SESSION@|${AG_NEW_SESSION:-$session}|g" -e "s|@ROOT@|$PWD|g" "$here/$stream.jsonl" |
	while IFS= read -r line; do
		if [ "$line" = '#gate' ]; then
			if { read -r hold_pid <"${AG_GATE:-}"; } 2>/dev/null; then : >"$AG_GATE.reached"; while [ -e "$AG_GATE" ] && kill -0 "$hold_pid" 2>/dev/null; do sleep 0.02; done; fi
			continue
		fi
		printf '%s\n' "$line"
	done
