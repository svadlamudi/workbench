#!/bin/sh
# A stand-in for codex exec --json, for the agent's tests. It logs its directory and arguments to
# $AG_LOG as claude.sh does (fields end in \037, calls in \036), then plays a canned stream next to
# it with @THREAD@ and @ROOT@ filled in: the thread it resumes, else a new one. Like codex, it refuses
# -s and -C after resume, where only exec takes them. Like codex started by an interactive shell, it
# prints terminal escapes before its first line.
#   AG_CODEX      the stream to play: codex-answer (the default), codex-failed, or crash (fail at once)
#   AG_GATE       a hold (testkit.Hold): at its #gate line the stream marks <gate>.reached and
#                 waits while the file is there and the test that shut it runs (testkit.HoldSh)
#   AG_THREAD     the id of the thread a first turn starts
#   AG_NO_THREAD  set: refuse resume as codex does a session it does not have
#   AG_MCP_FAIL   set: fail codex mcp list, which the agent runs before each turn (never logged)
here=$(dirname "$0")
for arg in "$@"; do
	if [ "$arg" = mcp ]; then
		if [ -n "${AG_MCP_FAIL:-}" ]; then
			printf '\033[0;33m[oh-my-zsh] The github plugin is deprecated.\033[0m\n\n' >&2
			echo "Error: failed to load config" >&2
			exit 1
		fi
		printf '\033]1337;CurrentDir=%s\007' "$PWD"
		echo '[{"name": "goland", "enabled": true}]'
		exit 0
	fi
done
{ printf 'cwd=%s\037' "$PWD"; printf '%s\037' "$@"; printf '\036'; } >> "$AG_LOG"
thread=${AG_THREAD:-0199f1c2-7a3e-7d10-9b8e-5c4d3e2f1a0b} resumed= prev=
for arg in "$@"; do
	[ "$arg" = -- ] && break
	case "$prev:$arg" in
	resume:*) thread=$arg resumed=1 ;;
	esac
	if [ -n "$resumed" ] && { [ "$arg" = -s ] || [ "$arg" = -C ]; }; then
		echo "error: unexpected argument '$arg' found" >&2
		exit 2
	fi
	prev=$arg
done
printf '\033]1337;RemoteHost=me@devbox\007\033]1337;CurrentDir=%s\007' "$PWD"
if [ -n "$resumed" ] && [ -n "${AG_NO_THREAD:-}" ]; then
	echo "Error: No saved session found with ID $thread" >&2
	exit 1
fi
stream=${AG_CODEX:-codex-answer}
if [ "$stream" = crash ]; then
	echo "error: unexpected argument '--frobnicate' found" >&2
	exit 2
fi
sed -e "s|@THREAD@|$thread|g" -e "s|@ROOT@|$PWD|g" "$here/$stream.jsonl" |
	while IFS= read -r line; do
		if [ "$line" = '#gate' ]; then
			if { read -r hold_pid <"${AG_GATE:-}"; } 2>/dev/null; then : >"$AG_GATE.reached"; while [ -e "$AG_GATE" ] && kill -0 "$hold_pid" 2>/dev/null; do sleep 0.02; done; fi
			continue
		fi
		printf '%s\n' "$line"
	done
