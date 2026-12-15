#!/bin/bash
# Tests that the dev queue pushes to its waiters rather than leaving them to poll: a change to the lock or the line
# wakes a waiting lock --wait at once, a lock running out wakes it when it runs out, a heartbeat wakes nobody, and a
# wait leaves no wake pipe behind. The heartbeat is set far longer than any case runs, so whatever a waiter does
# within a case it did because it was woken; TICKET_LOCK_POLL_S slows the CLI from before the push alike. Each case runs the CLI in a scratch world of its own, as
# test-queue-park.sh does.
#   test-lock-push.sh [TICKET]    TICKET: the CLI to test; the plugin's bin/ticket by default
# The worlds go in TEST_SCRATCH (TMPDIR by default), removed when every case passes.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd -P)
TICKET=${1:-$here/../bin/ticket}
# The test team (fixtures/team: dev env dev, the Acme org's links, local files and shared Go module) and user
# config (fixtures/user.json), never the user's own.
export TICKET_TEAM=$here/fixtures/team TICKET_CONFIG=$here/fixtures/user.json
[[ -x $TICKET ]] || { echo "not executable: $TICKET" >&2; exit 2; }
TICKET=$(cd "$(dirname "$TICKET")" && pwd -P)/$(basename "$TICKET")
STANDINS=$here/stand-ins
SCRATCH=${TEST_SCRATCH:-${TMPDIR:-/tmp}}
mkdir -p "$SCRATCH" && SCRATCH=$(cd "$SCRATCH" && pwd -P) || exit 2
RUN=$(mktemp -d "$SCRATCH/lock-push.XXXXXX") || exit 2
HEARTBEAT_S=30 WOKEN_WITHIN_S=3
export TICKET_LOCK_TTL_MIN=90 TICKET_LOCK_GRANT_MIN=5 TICKET_LOCK_GRANT_IDLE_MIN=15 TICKET_LOCK_HEARTBEAT_S=$HEARTBEAT_S TICKET_LOCK_POLL_S=$HEARTBEAT_S \
  TICKET_QUEUE_GRACE_S=180 TICKET_REVOKE_KEEP_MIN=60 TICKET_LOCK_WAIT_CAP_S=43200
unset CLAUDE_CONFIG_DIR CLAUDE_CODE_SESSION_ID TICKET_JIRA

PASSED=0 FAILED=0 CASE="" OUT="" RC=0 FAILED_CASES=() WAITER_PIDS=$RUN/waiter-pids
fail() {
  FAILED=$(( FAILED + 1 )); printf '  FAIL %s\n' "$1"
  [[ " ${FAILED_CASES[*]-} " == *" $CASE "* ]] || FAILED_CASES+=("$CASE")
  [[ -z $OUT ]] || printf '%s\n' "$OUT" | head -12 | sed 's/^/         | /'
}
expect() { local what=$1; shift; if "$@"; then PASSED=$(( PASSED + 1 )); else fail "$what"; fi; }
has() { [[ $1 == *"$2"* ]]; }
same() { [[ $1 == "$2" ]]; }
within() { (( $1 <= $2 )); }
t() { OUT=$("$TICKET" "$@" 2>&1); RC=$?; }
begin() { CASE=$1; OUT=""; printf '%s\n' "$2"; }
# The waiters a case started go with it, and with the run, however it ends.
stop_waiters() {
  local p; [[ -f $WAITER_PIDS ]] || return 0
  while read -r p; do kill "$p" 2>/dev/null; done <"$WAITER_PIDS"; : >"$WAITER_PIDS"; sleep 0.3
}
trap stop_waiters EXIT

world() {
  W=$RUN/$1 ROOT=$RUN/$1/root
  mkdir -p "$ROOT" "$W/src/ws" "$W/xdg" "$W/home" "$W/claude-sessions"
  export TICKET_ROOT=$ROOT TICKET_SRC=$W/src TICKET_WTG=$STANDINS/wtg TICKET_CLONE_BASE=$W/org XDG_DATA_HOME=$W/xdg \
    HOME=$W/home TICKET_CLAUDE_SESSIONS=$W/claude-sessions
  NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ) LATER=$(date -u -v+1H +%Y-%m-%dT%H:%M:%SZ)
}
at() { jq -cn --arg now "$NOW" --arg later "$LATER" "$@"; }
lock_is() { at --arg k "$1" "{ticket: \$k, reason: \"deploy + test\", since: \$now, expires: \$later} | ${2:-.}" >"$ROOT/dev.lock"; }
entry_of() { jq -r --arg k "$1" --arg f "$2" '.[] | select(.ticket == $k) | .[$f] // ""' "$ROOT/dev.queue" 2>/dev/null; }
lock_of() { jq -r --arg f "$1" '.[$f] // "" | tostring' "$ROOT/dev.lock" 2>/dev/null; }
pipes() { ls "$ROOT/.dev-wake" 2>/dev/null | wc -l | tr -d ' '; }
# wait_in KEY ARGS...: KEY waits for the lock in the background, its output in $W/KEY.out and its status, once it
# ends, in $W/KEY.rc; returns once it is queued and holds its wake pipe.
wait_in() {
  local key=$1 i; shift
  ( "$TICKET" lock "$key" "$@" >"$W/$key.out" 2>&1 & echo $! >>"$WAITER_PIDS"; wait $!; echo $? >"$W/$key.rc" ) &
  for (( i = 0; i < 50; i++ )); do
    [[ -n $(entry_of "$key" ticket) ]] && compgen -G "$ROOT/.dev-wake/$key.*" >/dev/null && return 0
    sleep 0.1
  done
  return 1
}
# ended_within KEY SECS: KEY's wait ends within SECS; OUT holds what it said, RC its status, WAITED how long it took.
ended_within() {
  local start=$SECONDS
  while [[ ! -s $W/$1.rc ]] && (( SECONDS - start <= $2 )); do sleep 0.1; done
  OUT=$(cat "$W/$1.out" 2>/dev/null); RC=$(cat "$W/$1.rc" 2>/dev/null); WAITED=$(( SECONDS - start ))
  [[ -n $RC ]]
}

case_release() {
  begin release "a release wakes the first waiter, which confirms its turn at once"
  world release; t start PROJ-1; t start PROJ-2; lock_is PROJ-1
  expect "PROJ-2 joins the queue and holds a wake pipe" wait_in PROJ-2 --wait 60 --reason "deploy + test"
  t unlock PROJ-1
  expect "PROJ-2's wait ends within ${WOKEN_WITHIN_S}s of the release" ended_within PROJ-2 "$WOKEN_WITHIN_S"
  expect "it confirmed its turn" has "$OUT" "dev lock: PROJ-2 until"
  expect "and exits 0" same "$RC" 0
  expect "PROJ-2 holds the lock, confirmed" same "$(lock_of ticket)/$(lock_of granted)" "PROJ-2/"
  expect "its wake pipe is gone" same "$(pipes)" 0
}

case_removed() {
  begin removed "queue remove wakes the waiter it took out, which ends saying so"
  world removed; t start PROJ-1; t start PROJ-2; lock_is PROJ-1
  expect "PROJ-2 joins the queue" wait_in PROJ-2 --wait 60
  t queue remove PROJ-2
  expect "PROJ-2's wait ends within ${WOKEN_WITHIN_S}s" ended_within PROJ-2 "$WOKEN_WITHIN_S"
  expect "it says it is no longer in the queue" has "$OUT" "PROJ-2 is no longer in the queue"
  expect "and exits 1" same "$RC" 1
  expect "its wake pipe is gone" same "$(pipes)" 0
}

case_place() {
  begin place "a waiter ahead leaving wakes the next, which says its new place"
  world place; t start PROJ-1; t start PROJ-2; t start PROJ-3; lock_is PROJ-1
  expect "PROJ-2 joins first" wait_in PROJ-2 --wait 60
  expect "PROJ-3 joins behind it" wait_in PROJ-3 --wait 60
  t queue remove PROJ-2
  local start=$SECONDS
  while [[ $(grep -c "queued #1" "$W/PROJ-3.out") == 0 ]] && (( SECONDS - start <= WOKEN_WITHIN_S )); do sleep 0.1; done
  OUT=$(cat "$W/PROJ-3.out")
  expect "PROJ-3 says it is #1 within ${WOKEN_WITHIN_S}s" has "$OUT" "dev lock: queued #1 behind PROJ-1"
}

case_expiry() {
  begin expiry "a lock running out wakes the waiter behind it, which takes its turn"
  world expiry; t start PROJ-1; t start PROJ-2
  lock_is PROJ-1 ".expires = (now + 2 | todate)"
  expect "PROJ-2 joins the queue" wait_in PROJ-2 --wait 60
  expect "PROJ-2's wait ends within ${WOKEN_WITHIN_S}s of the lock running out" ended_within PROJ-2 $(( 2 + WOKEN_WITHIN_S ))
  expect "it took the lock" has "$OUT" "dev lock: PROJ-2 until"
}

case_heartbeat() {
  begin heartbeat "a waiter's heartbeat wakes nobody: with nothing changing, the waiters stay asleep"
  world heartbeat; t start PROJ-1; t start PROJ-2; t start PROJ-3; lock_is PROJ-1
  expect "PROJ-2 joins" wait_in PROJ-2 --wait 60
  expect "PROJ-3 joins" wait_in PROJ-3 --wait 60
  sleep 1.5
  local seen2 seen3; seen2=$(entry_of PROJ-2 seen) seen3=$(entry_of PROJ-3 seen)
  sleep 3
  expect "PROJ-2 polled no more" same "$(entry_of PROJ-2 seen)" "$seen2"
  expect "PROJ-3 polled no more" same "$(entry_of PROJ-3 seen)" "$seen3"
  expect "both still wait" same "$(pipes)" 2
}

case_deadline() {
  begin deadline "a wait shorter than the heartbeat still ends at its deadline"
  world deadline; t start PROJ-1; t start PROJ-2; lock_is PROJ-1
  expect "PROJ-2 joins" wait_in PROJ-2 --wait 2
  expect "PROJ-2's wait ends by its deadline" ended_within PROJ-2 $(( 2 + WOKEN_WITHIN_S ))
  expect "it says it had no turn" has "$OUT" "no turn within 2 s"
  expect "its wake pipe is gone" same "$(pipes)" 0
}

case_stopped() {
  begin stopped "a wait stopped while it sleeps marks its entry ended at once and takes its pipe with it"
  world stopped; t start PROJ-1; t start PROJ-2; lock_is PROJ-1
  expect "PROJ-2 joins" wait_in PROJ-2 --wait 60
  pkill -TERM -f "$TICKET lock PROJ-2"
  local start=$SECONDS
  while [[ -z $(entry_of PROJ-2 ended) ]] && (( SECONDS - start <= WOKEN_WITHIN_S )); do sleep 0.1; done
  expect "its entry is marked ended within ${WOKEN_WITHIN_S}s" test -n "$(entry_of PROJ-2 ended)"
  expect "its wake pipe is gone" same "$(pipes)" 0
}

case_stale_pipe() {
  begin stale_pipe "a pipe left by a waiter killed outright is cleared by the next change, which never blocks on it"
  world stale_pipe; t start PROJ-1; lock_is PROJ-1
  mkdir -p "$ROOT/.dev-wake"; mkfifo "$ROOT/.dev-wake/PROJ-9.999999"
  local start=$SECONDS
  t unlock PROJ-1
  expect "the release went through" has "$OUT" "released by PROJ-1"
  expect "without waiting on the pipe" within $(( SECONDS - start )) 2
  expect "the dead waiter's pipe is gone" same "$(pipes)" 0
}

for c in release removed place expiry heartbeat deadline stopped stale_pipe; do "case_$c"; stop_waiters; done
printf '\npassed %d, failed %d\n' "$PASSED" "$FAILED"
if (( FAILED == 0 )); then rm -rf "$RUN"; exit 0; fi
printf 'failed cases: %s; their worlds are in %s\n' "${FAILED_CASES[*]}" "$RUN"
exit 1
