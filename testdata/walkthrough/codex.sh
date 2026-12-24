#!/bin/sh
# A stand-in for codex exec --json, for the walkthrough's tests. It answers codex mcp list with one
# server; otherwise it logs its directory and arguments to $WT_LOG as claude.sh does (fields end in
# \037, calls in \036) and its pid to $WT_PIDS, then plays the canned stream next to it that its
# prompt asks for, with @THREAD@ and @ROOT@ filled in: the thread it resumes, else a new one. Like
# codex, it refuses -s and -C after resume, where only exec takes them, and like codex started by an
# interactive login shell, it prints terminal escapes before its first line.
#   WT_GENERATE, WT_FIX, WT_FINISH  the stream for a new walkthrough, for fixing one and for
#                finishing a run cut off at its time limit (codex-generate unless set; codex-code:
#                a tour of the main space's code across api and worker)
#   WT_GATE      a hold (testkit.Hold): at its #gate line the stream marks <gate>.reached and
#                waits while the file is there and the test that shut it runs (testkit.HoldSh)
#   WT_MCP_FAIL  set: fail codex mcp list, which runs before each turn (never logged)
here=$(dirname "$0")
for arg in "$@"; do
	if [ "$arg" = mcp ]; then
		if [ -n "${WT_MCP_FAIL:-}" ]; then echo "Error: failed to load config" >&2; exit 1; fi
		printf '\033]1337;CurrentDir=%s\007' "$PWD"
		echo '[{"name": "goland", "enabled": true}]'
		exit 0
	fi
done
{ printf 'cwd=%s\037' "$PWD"; printf '%s\037' "$@"; printf '\036'; } >> "$WT_LOG"
if [ -n "${WT_PIDS:-}" ]; then echo $$ >> "$WT_PIDS"; fi
thread=0199f1c2-7a3e-7d10-9b8e-5c4d3e2f1a0c resumed= prev= prompt=
while [ $# -gt 0 ]; do
	if [ "$1" = -- ]; then prompt=$2; break; fi
	if [ "$prev" = resume ]; then thread=$1 resumed=1; fi
	if [ -n "$resumed" ] && { [ "$1" = -s ] || [ "$1" = -C ]; }; then
		echo "error: unexpected argument '$1' found" >&2
		exit 2
	fi
	prev=$1
	shift
done
case "$prompt" in
"The walkthrough JSON has problems"*) stream=${WT_FIX:-codex-generate} ;;
"The reviewer asks"*) stream=codex-ask ;;
"You ran out of time"*) stream=${WT_FINISH:-codex-generate} ;;
*) stream=${WT_GENERATE:-codex-generate} ;;
esac
printf '\033]1337;RemoteHost=me@devbox\007\033]1337;CurrentDir=%s\007' "$PWD"
sed -e "s|@THREAD@|$thread|g" -e "s|@ROOT@|$PWD|g" "$here/$stream.jsonl" |
	while IFS= read -r line; do
		if [ "$line" = '#gate' ]; then
			if { read -r hold_pid <"${WT_GATE:-}"; } 2>/dev/null; then : >"$WT_GATE.reached"; while [ -e "$WT_GATE" ] && kill -0 "$hold_pid" 2>/dev/null; do sleep 0.02; done; fi
			continue
		fi
		printf '%s\n' "$line"
	done
