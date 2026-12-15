#!/bin/bash
# Tests parking a waiter in the dev queue: queue park, queue resume, lock revoke --to parked, and how the lock, the
# queue's other commands and its views treat a parked waiter. Each case runs the CLI in a scratch world of its own:
# a TICKET_ROOT ledger whose lock and queue files the case writes as it needs them, TICKET_CLAUDE_SESSIONS standing
# in for Claude Code's registry of its sessions, where a sleep stands in for a live session's process, and
# TICKET_SRC, TICKET_WTG, XDG_DATA_HOME and HOME in scratch, so that nothing it runs reaches the user's clones, ~/.claude or
# wtg's state. The lock's timings are set whole, the poll shortened for the waits a case runs.
#   test-queue-park.sh [TICKET]    TICKET: the CLI to test; the plugin's bin/ticket by default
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
RUN=$(mktemp -d "$SCRATCH/queue-park.XXXXXX") || exit 2
export TICKET_LOCK_TTL_MIN=90 TICKET_LOCK_GRANT_MIN=5 TICKET_LOCK_GRANT_IDLE_MIN=15 TICKET_LOCK_HEARTBEAT_S=1 \
  TICKET_QUEUE_GRACE_S=180 TICKET_REVOKE_KEEP_MIN=60 TICKET_LOCK_WAIT_CAP_S=43200
unset CLAUDE_CONFIG_DIR CLAUDE_CODE_SESSION_ID TICKET_JIRA

PASSED=0 FAILED=0 CASE="" OUT="" RC=0 FAILED_CASES=() SLEEPS=()
fail() {
  FAILED=$(( FAILED + 1 )); printf '  FAIL %s\n' "$1"
  [[ " ${FAILED_CASES[*]-} " == *" $CASE "* ]] || FAILED_CASES+=("$CASE")
  [[ -z $OUT ]] || printf '%s\n' "$OUT" | head -12 | sed 's/^/         | /'
}
expect() { local what=$1; shift; if "$@"; then PASSED=$(( PASSED + 1 )); else fail "$what"; fi; }
not() { ! "$@"; }
has() { [[ $1 == *"$2"* ]]; }
lacks() { [[ $1 != *"$2"* ]]; }
same() { [[ $1 == "$2" ]]; }
# t args...: the CLI under test; OUT holds stdout and stderr, RC the status.
t() { OUT=$("$TICKET" "$@" 2>&1); RC=$?; }
begin() { CASE=$1; OUT=""; printf '%s\n' "$2"; }
# The stand-in sessions' processes go with the run, however it ends.
stop_sleeps() { local p; for p in ${SLEEPS[@]+"${SLEEPS[@]}"}; do kill "$p" 2>/dev/null; done; }
trap stop_sleeps EXIT

# world name: a fresh scratch world for one case, its variables exported for the CLI, with the times its files are
# written at: NOW, OLD (two hours ago, past every grace and kept place), SOON (five minutes on) and LATER (an hour on).
world() {
  W=$RUN/$1 ROOT=$RUN/$1/root
  mkdir -p "$ROOT" "$W/src/ws" "$W/xdg" "$W/home" "$W/claude-sessions"
  export TICKET_ROOT=$ROOT TICKET_SRC=$W/src TICKET_WTG=$STANDINS/wtg TICKET_CLONE_BASE=$W/org XDG_DATA_HOME=$W/xdg \
    HOME=$W/home TICKET_CLAUDE_SESSIONS=$W/claude-sessions
  NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ) OLD=$(date -u -v-2H +%Y-%m-%dT%H:%M:%SZ)
  SOON=$(date -u -v+5M +%Y-%m-%dT%H:%M:%SZ) LATER=$(date -u -v+1H +%Y-%m-%dT%H:%M:%SZ)
}
# at jq-program: runs the program with the world's times as $now, $old, $soon and $later.
at() { jq -cn --arg now "$NOW" --arg old "$OLD" --arg soon "$SOON" --arg later "$LATER" "$@"; }
# waiter KEY [changes]: a queue entry, waiting since now and seen now, its changes a jq program over it, such as
# '.seen = $old | .parked = $now'.
waiter() { at --arg k "$1" "{ticket: \$k, reason: \"deploy + test\", since: \$now, seen: \$now} | ${2:-.}"; }
# queue_is ENTRY...: the queue file holds the entries, in order.
queue_is() { printf '%s\n' "$@" | jq -cs . >"$ROOT/dev.queue"; }
# lock_is KEY [changes]: the lock file is KEY's, taken now until an hour on, its changes a jq program over it.
lock_is() { at --arg k "$1" "{ticket: \$k, reason: \"deploy + test\", since: \$now, expires: \$later} | ${2:-.}" >"$ROOT/dev.lock"; }
# line: the tickets waiting in line, in turn; parked: the parked ones, by name; both space separated.
line() { jq -r '[.[] | select((.parked // "") == "") | .ticket] | join(" ")' "$ROOT/dev.queue" 2>/dev/null; }
parked() { jq -r '[.[] | select((.parked // "") != "") | .ticket] | sort | join(" ")' "$ROOT/dev.queue" 2>/dev/null; }
# entry_of KEY FIELD: the field of KEY's queue entry, "" when it has none.
entry_of() { jq -r --arg k "$1" --arg f "$2" '.[] | select(.ticket == $k) | .[$f] // ""' "$ROOT/dev.queue" 2>/dev/null; }
# lock_of FIELD: the lock's field, "" when it has none or there is no lock.
lock_of() { jq -r --arg f "$1" '.[$f] // "" | tostring' "$ROOT/dev.lock" 2>/dev/null; }
no_lock() { [[ ! -e $ROOT/dev.lock ]]; }
# live_session KEY: KEY gets a live Claude session: a sleep stands in for its process in the stand-in registry,
# recorded as Claude Code records one, and the session is registered to KEY as ticket start --session does.
live_session() {
  local id=sess-$1 pid
  sleep 600 >/dev/null 2>&1 & pid=$!; SLEEPS+=("$pid")
  at --argjson pid "$pid" --arg id "$id" --arg cwd "$W/home" --arg start "$(LC_ALL=C TZ=UTC ps -o lstart= -p "$pid")" \
    '{pid: $pid, sessionId: $id, cwd: $cwd, procStart: $start, kind: "interactive"}' >"$TICKET_CLAUDE_SESSIONS/$pid.json"
  "$TICKET" start "$1" --session "$id" >/dev/null 2>&1
}

case_skipped() {
  begin skipped "a parked waiter is passed by while the others are handed the lock in turn"
  world skipped; t start PROJ-3; t start PROJ-4
  lock_is PROJ-1; queue_is "$(waiter PROJ-2)" "$(waiter PROJ-3)" "$(waiter PROJ-4)"
  t queue park PROJ-2
  expect "park exits 0" same "$RC" 0
  expect "it says PROJ-2 is parked" has "$OUT" "dev queue: PROJ-2 parked"
  expect "PROJ-2 is parked, stamped now or later" same "$(parked)/$( [[ $(entry_of PROJ-2 parked) > "$OLD" ]] && echo stamped)" "PROJ-2/stamped"
  expect "the line is PROJ-3, then PROJ-4" same "$(line)" "PROJ-3 PROJ-4"
  expect "PROJ-2 keeps its other fields" same "$(entry_of PROJ-2 reason)/$(entry_of PROJ-2 since)" "deploy + test/$NOW"
  t unlock PROJ-1
  expect "unlock hands the lock to PROJ-3, past the parked PROJ-2" has "$OUT" "handed to PROJ-3"
  expect "the lock is PROJ-3's, not yet confirmed" same "$(lock_of ticket)/$(lock_of granted)" "PROJ-3/true"
  t lock PROJ-3
  expect "PROJ-3 takes it up" same "$RC/$(lock_of ticket)/$(lock_of granted)" "0/PROJ-3/"
  t unlock PROJ-3
  expect "PROJ-3's unlock hands it to PROJ-4" same "$(lock_of ticket)" PROJ-4
  t lock PROJ-4; t unlock PROJ-4
  expect "with only the parked PROJ-2 left, PROJ-4's unlock leaves the lock free" same "$RC/$OUT" "0/dev lock: released by PROJ-4; free"
  expect "the lock file is gone" no_lock
  expect "PROJ-2 is still parked, alone in the queue" same "$(parked)/$(line)" "PROJ-2/"
}

case_kept() {
  begin kept "a parked waiter stays though its wait stopped polling long ago and its ticket has no live session"
  world kept
  queue_is "$(waiter PROJ-2 '.seen = $old | .ended = $old | .parked = $old')" "$(waiter PROJ-3 '.seen = $old')" "$(waiter PROJ-4)"
  t queue settle
  expect "settle exits 0" same "$RC" 0
  expect "the free lock goes to PROJ-4, past the parked PROJ-2" same "$(lock_of ticket)/$(lock_of granted)" "PROJ-4/true"
  expect "PROJ-3, stale in line, is dropped as dead" same "$(line)" ""
  expect "PROJ-2, stale and sessionless, stays parked" same "$(parked)/$(entry_of PROJ-2 parked)" "PROJ-2/$OLD"
  t unlock PROJ-4 --force
  t queue settle
  expect "a later change keeps it too" same "$(parked)" PROJ-2
  t queue --json
  expect "the JSON has it alive, out of the line" \
    same "$(jq -c '.queue[] | select(.ticket == "PROJ-2") | [.alive, .pos, .session]' <<<"$OUT")" '[true,null,false]'
}

case_polls() {
  begin polls "a parked waiter's polls keep its seen fresh but leave it parked, its wait saying so once"
  world polls; t start PROJ-2
  lock_is PROJ-1; queue_is "$(waiter PROJ-2 '.seen = $old | .ended = $old | .parked = $old')"
  t lock PROJ-2 --wait 2 --reason "deploy + test"
  expect "the wait runs out without the lock" same "$RC" 1
  expect "it says once that the user parked it" same "$(grep -c '^dev lock: parked by the user since' <<<"$OUT")" 1
  expect "it says it waits on parked" has "$OUT" "stays parked by the user since $OLD"
  expect "PROJ-2 is still parked, since then" same "$(parked)/$(entry_of PROJ-2 parked)" "PROJ-2/$OLD"
  expect "its polls brought seen up to date" test "$(entry_of PROJ-2 seen)" '>' "$OLD"
  expect "the lock stays PROJ-1's" same "$(lock_of ticket)" PROJ-1
  rm -f "${ROOT:?}/dev.lock"
  t lock PROJ-2 --wait 2
  expect "with the lock free and nobody in line, the wait still doesn't take it" same "$RC" 1
  expect "the lock stays free" no_lock
  expect "PROJ-2 stays parked" same "$(parked)" PROJ-2
  queue_is "$(waiter PROJ-2 '.seen = $old | .passed = $old | .parked = $old')"
  t lock PROJ-2
  expect "lock without --wait is no turn either" same "$RC" 1
  expect "it refreshes seen and ends the pass-over, but leaves the park" \
    same "$( [[ $(entry_of PROJ-2 seen) > "$OLD" ]] && echo fresh)/$(entry_of PROJ-2 passed)/$(entry_of PROJ-2 parked)" "fresh//$OLD"
}

case_lock_refused() {
  begin nowait "lock without --wait never takes the lock for a parked ticket, while one not queued takes it"
  world nowait; t start PROJ-2; t start PROJ-5
  queue_is "$(waiter PROJ-2 '.parked = $now')"
  t lock PROJ-2
  expect "lock exits 1" same "$RC" 1
  expect "it says the lock is free and PROJ-2 parked" has "$OUT" "dev lock: free; PROJ-2 is parked by the user since $NOW"
  expect "the lock stays free" no_lock
  expect "PROJ-2 stays parked" same "$(parked)" PROJ-2
  lock_is PROJ-1
  t lock PROJ-2
  expect "lock is refused while another holds it" same "$RC" 1
  expect "it says who holds it and that PROJ-2 is parked" has "$OUT" "dev lock: held by PROJ-1 since $NOW"
  expect "it doesn't number a parked ticket's place" lacks "$OUT" "queued #"
  t lock PROJ-5
  expect "a ticket not queued is told how many wait in line and how many are parked" has "$OUT" "; 0 waiting, 1 parked; ticket lock PROJ-5 --wait forever joins the queue"
  rm -f "${ROOT:?}/dev.lock"
  t lock PROJ-5
  expect "a ticket not queued takes the free lock, as nobody waits in line" same "$RC/$(lock_of ticket)" "0/PROJ-5"
  t unlock PROJ-2
  expect "unlock refused for a parked ticket says it is parked" has "$OUT" "PROJ-2 is parked in the queue"
}

case_move() {
  begin move "queue move refuses a parked waiter, and counts places in the line alone"
  world move; lock_is PROJ-1
  queue_is "$(waiter PROJ-2)" "$(waiter PROJ-3 '.parked = $now')" "$(waiter PROJ-4)" "$(waiter PROJ-5)"
  t queue move PROJ-3 1
  expect "moving the parked PROJ-3 is refused" not same "$RC" 0
  expect "it says to resume it first" has "$OUT" "resume it first"
  expect "the queue is as it was" same "$(line)/$(parked)" "PROJ-2 PROJ-4 PROJ-5/PROJ-3"
  t queue move PROJ-2 3
  expect "PROJ-2 moves to #3 of the line of 3" same "$RC/$OUT" "0/dev queue: PROJ-2 is #3 of 3"
  expect "the line is PROJ-4, PROJ-5, PROJ-2" same "$(line)/$(parked)" "PROJ-4 PROJ-5 PROJ-2/PROJ-3"
  t queue move PROJ-2 1
  expect "and back to the front" same "$(line)" "PROJ-2 PROJ-4 PROJ-5"
}

# resume_world: PROJ-1 holds the lock, and PROJ-2, PROJ-4 and PROJ-5 wait in line while PROJ-3 is parked, after it
# was passed over.
resume_world() {
  lock_is PROJ-1
  queue_is "$(waiter PROJ-2)" "$(waiter PROJ-3 '.passed = $old | .parked = $now')" "$(waiter PROJ-4)" "$(waiter PROJ-5)"
}

case_resume() {
  begin resume "queue resume puts a parked waiter back in line: at the back by default, at the front, or at a place"
  world resume; resume_world
  t queue resume PROJ-3
  expect "resume exits 0" same "$RC" 0
  expect "it says where PROJ-3 is" has "$OUT" "dev queue: PROJ-3 resumed, #4 of 4 (back), no longer passed over"
  expect "PROJ-3 is at the back, after those who waited meanwhile" same "$(line)/$(parked)" "PROJ-2 PROJ-4 PROJ-5 PROJ-3/"
  expect "it is neither parked nor passed over" same "$(entry_of PROJ-3 parked)/$(entry_of PROJ-3 passed)" "/"
  expect "the lock stays PROJ-1's" same "$(lock_of ticket)" PROJ-1
  resume_world; t queue resume PROJ-3 --to front
  expect "--to front puts it first" same "$RC/$(line)" "0/PROJ-3 PROJ-2 PROJ-4 PROJ-5"
  expect "and says so" has "$OUT" "PROJ-3 resumed, #1 of 4 (front)"
  resume_world; t queue resume PROJ-3 --to 2
  expect "--to 2 puts it second" same "$RC/$(line)" "0/PROJ-2 PROJ-3 PROJ-4 PROJ-5"
  expect "and says so" has "$OUT" "PROJ-3 resumed, #2 of 4"
  resume_world; t queue resume PROJ-3 --to 9
  expect "a place past the end is the back" same "$RC/$(line)" "0/PROJ-2 PROJ-4 PROJ-5 PROJ-3"
  resume_world
  local to
  for to in 0 middle -1 ""; do
    t queue resume PROJ-3 --to "$to"
    expect "--to '$to' is refused" not same "$RC" 0
  done
  t queue resume PROJ-3 front
  expect "a place without --to is refused" not same "$RC" 0
  expect "the refusals leave PROJ-3 parked" same "$(parked)" PROJ-3
  t queue resume PROJ-9
  expect "a ticket not in the queue can't be resumed" same "$RC" 1
  expect "it says so" has "$OUT" "PROJ-9 is not in the dev queue"
}

case_handed_at_resume() {
  begin handon "a free lock goes to the first waiter once a resume puts one in line"
  world handon
  queue_is "$(waiter PROJ-2 '.parked = $now')"
  t queue resume PROJ-2
  expect "resume exits 0" same "$RC" 0
  expect "it says the free lock went to PROJ-2" has "$OUT" "handed the free dev lock to PROJ-2"
  expect "the lock is PROJ-2's, for it to take up" same "$(lock_of ticket)/$(lock_of granted)/$(lock_of idle)" "PROJ-2/true/"
  expect "the queue is empty" same "$(line)/$(parked)" "/"
  world handidle; live_session PROJ-3
  queue_is "$(waiter PROJ-3 '.seen = $old | .ended = $old | .parked = $now')"
  t queue resume PROJ-3
  expect "a waiter whose wait isn't running, kept by its session, resumes" same "$RC" 0
  expect "it is handed the free lock idle, for its session to take up" same "$(lock_of ticket)/$(lock_of granted)/$(lock_of idle)" "PROJ-3/true/true"
  expect "it says its session has the longer while" has "$OUT" "its wait isn't running: its Claude session has until"
  world handdead
  queue_is "$(waiter PROJ-4 '.seen = $old | .ended = $old | .parked = $now')" "$(waiter PROJ-5 '.parked = $now')"
  t queue resume PROJ-4
  expect "a waiter with no wait running and no session, which the line would drop, is refused" not same "$RC" 0
  expect "it says it stays parked, and why" has "$OUT" "PROJ-4 stays parked: its wait isn't running (last seen $OLD) and its ticket has no live Claude session"
  expect "it stays parked, and the lock stays free" same "$(line)/$(parked)/$(no_lock && echo free)" "/PROJ-4 PROJ-5/free"
  live_session PROJ-4
  t queue resume PROJ-4
  expect "once its ticket has a live session, it resumes" same "$RC/$(parked)" "0/PROJ-5"
  expect "and the free lock goes to it" same "$(lock_of ticket)/$(lock_of idle)" "PROJ-4/true"
}

case_park_granted() {
  begin granted "parking the ticket the lock is being handed to hands the lock on first; a holder is revoked instead"
  world granted
  lock_is PROJ-2 '.granted = true | .expires = $soon'; queue_is "$(waiter PROJ-3)"
  t queue park PROJ-2
  expect "park exits 0" same "$RC" 0
  expect "it says the lock goes on to PROJ-3" has "$OUT" "dev queue: PROJ-2 parked; the lock handed to it goes to PROJ-3"
  expect "the lock is PROJ-3's, not yet confirmed" same "$(lock_of ticket)/$(lock_of granted)" "PROJ-3/true"
  expect "PROJ-2 waits parked, out of the line" same "$(parked)/$(line)" "PROJ-2/"
  expect "PROJ-2 keeps the lock's reason" same "$(entry_of PROJ-2 reason)" "deploy + test"
  world grantedidle
  lock_is PROJ-2 '.granted = true | .idle = true | .expires = $old'
  t queue park PROJ-2
  expect "a lapsed idle hand-over with nobody in line" same "$RC" 0
  expect "leaves the lock free" no_lock
  expect "and PROJ-2 parked rather than passed over" same "$(parked)/$(entry_of PROJ-2 passed)" "PROJ-2/"
  expect "it says the lock is free" has "$OUT" "the lock handed to it is free"
  world holder; lock_is PROJ-1
  t queue park PROJ-1
  expect "the holder is not in the queue to park" not same "$RC" 0
  expect "it says how to park the holder" has "$OUT" "ticket lock revoke PROJ-1 --to parked"
  expect "the lock stays PROJ-1's" same "$(lock_of ticket)/$(lock_of granted)" "PROJ-1/"
  t queue park PROJ-9
  expect "a ticket not in the queue can't be parked" not same "$RC" 0
  expect "it says so" has "$OUT" "PROJ-9 is not in the dev queue"
}

case_revoke_parked() {
  begin revoke "lock revoke --to parked hands the lock on and parks its holder"
  world revoke; lock_is PROJ-1; queue_is "$(waiter PROJ-2)"
  t lock revoke PROJ-1 --to parked
  expect "revoke exits 0" same "$RC" 0
  expect "it says the lock went to PROJ-2" has "$OUT" "dev lock: revoked from PROJ-1; handed to PROJ-2"
  expect "it says PROJ-1 waits parked" has "$OUT" "PROJ-1 waits parked"
  expect "the lock is PROJ-2's, not yet confirmed" same "$(lock_of ticket)/$(lock_of granted)" "PROJ-2/true"
  expect "PROJ-1 is parked, out of the line" same "$(parked)/$(line)" "PROJ-1/"
  expect "its place is kept for its session to wait again, as any revoke's" test -n "$(entry_of PROJ-1 kept)"
  world revokefree; lock_is PROJ-1
  t lock revoke PROJ-1 --to parked
  expect "with nobody waiting, the lock is free" same "$RC/$(no_lock && echo free)" "0/free"
  expect "and PROJ-1 parked" same "$(parked)" PROJ-1
  world revokeplace; lock_is PROJ-1
  queue_is "$(waiter PROJ-2)" "$(waiter PROJ-3 '.parked = $now')" "$(waiter PROJ-4)"
  t lock revoke PROJ-1 --to 2
  expect "--to 2 counts the line alone" same "$RC/$(line)/$(parked)" "0/PROJ-4 PROJ-1/PROJ-3"
  expect "it says PROJ-1's place" has "$OUT" "PROJ-1 is queued again at #2 of 2"
  t lock revoke PROJ-2 --to nowhere
  expect "--to takes back, front, none, parked or a place" not same "$RC" 0
}

case_idempotent() {
  begin again "parking a parked waiter, and resuming one not parked, changes nothing and says so"
  world again; lock_is PROJ-1; queue_is "$(waiter PROJ-2 '.parked = $old')" "$(waiter PROJ-3)"
  t queue park PROJ-2
  expect "park again exits 0" same "$RC" 0
  expect "it says PROJ-2 is parked already" has "$OUT" "dev queue: PROJ-2 is parked already, since $OLD"
  expect "PROJ-2 stays parked since then" same "$(entry_of PROJ-2 parked)" "$OLD"
  t queue resume PROJ-3
  expect "resuming one not parked exits 0" same "$RC" 0
  expect "it says PROJ-3 is not parked, and where it is" has "$OUT" "dev queue: PROJ-3 is not parked; it is #1 of 1"
  expect "the queue is as it was" same "$(line)/$(parked)" "PROJ-3/PROJ-2"
  t queue resume PROJ-2; t queue resume PROJ-2
  expect "a second resume exits 0" same "$RC" 0
  expect "and says it is not parked" has "$OUT" "PROJ-2 is not parked; it is #2 of 2"
  expect "the line is PROJ-3, then PROJ-2" same "$(line)/$(parked)" "PROJ-3 PROJ-2/"
}

case_views() {
  begin views "queue --json gives each waiter parked and no place to a parked one; queue, devenv and board show them apart"
  world views; t start PROJ-1
  lock_is PROJ-1
  queue_is "$(waiter PROJ-2)" "$(waiter PROJ-3 '.parked = $now')" "$(waiter PROJ-4)" \
    "$(waiter PROJ-5 '.seen = $old | .ended = $old | .parked = $old | .reason = ""')"
  t queue --json
  expect "queue --json exits 0" same "$RC" 0
  expect "each waiter has parked, \"\" when it isn't" \
    same "$(jq -c '[.queue[] | .parked]' <<<"$OUT")" "[\"\",\"$NOW\",\"\",\"$OLD\"]"
  expect "the parked have no place, and the line's places skip them" \
    same "$(jq -c '[.queue[] | [.ticket, .pos]]' <<<"$OUT")" '[["PROJ-2",1],["PROJ-3",null],["PROJ-4",2],["PROJ-5",null]]'
  expect "the parked are alive" same "$(jq -c '[.queue[] | .alive]' <<<"$OUT")" '[true,true,true,true]'
  t queue
  expect "queue exits 0" same "$RC" 0
  expect "queue lists the line, then the parked apart" has "$OUT" "queue:
  #1 PROJ-2 since $NOW (deploy + test)
  #2 PROJ-4 since $NOW (deploy + test)
parked:
  PROJ-3 since $NOW (deploy + test)
  PROJ-5 since $OLD [not polling since $OLD, and its ticket has no live Claude session: resumed once its session waits again]"
  t devenv
  expect "devenv shows the line, then the parked" has "$OUT" "queue: #1 PROJ-2 since $NOW (deploy + test), #2 PROJ-4 since $NOW (deploy + test)
parked: PROJ-3 since $NOW (deploy + test), PROJ-5 since $OLD"
  t board
  expect "board exits 0" same "$RC" 0
  expect "board shows the parked apart" has "$OUT" "  parked: PROJ-3 since $NOW (deploy + test)"
  queue_is "$(waiter PROJ-3 '.parked = $now')"
  t queue
  expect "a queue of parked waiters alone has an empty line" has "$OUT" "queue: empty
parked:
  PROJ-3 since $NOW (deploy + test)"
  t help
  expect "help shows park" has "$OUT" "queue park KEY"
  expect "help shows resume" has "$OUT" "queue resume KEY [--to back|front|POS]"
  expect "help shows revoke --to parked" has "$OUT" "lock revoke KEY [--to back|front|POS|none|parked]"
}

case_remove() {
  begin remove "queue remove, and any clean of the ticket, take a parked waiter out of the queue; a plain clean leaves the rest be"
  world remove; lock_is PROJ-1; queue_is "$(waiter PROJ-2 '.parked = $now')" "$(waiter PROJ-3)"
  t queue remove PROJ-2
  expect "remove exits 0" same "$RC" 0
  expect "it says PROJ-2 left its parked place" has "$OUT" "dev queue: PROJ-2 removed from its parked place; 1 waiting"
  expect "PROJ-2 is out of the queue" same "$(line)/$(parked)" "PROJ-3/"
  world cleaned; t start PROJ-2; lock_is PROJ-1; queue_is "$(waiter PROJ-2 '.seen = $old | .parked = $now')"
  t clean PROJ-2 --reset
  expect "clean --reset exits 0" same "$RC" 0
  expect "it says it left the queue" has "$OUT" "dev: left the queue"
  expect "the queue is empty" not test -e "$ROOT/dev.queue"
  expect "the lock stays PROJ-1's" same "$(lock_of ticket)" PROJ-1
  world plain; t start PROJ-2; t set PROJ-2 status merged; lock_is PROJ-1
  queue_is "$(waiter PROJ-2 '.seen = $old | .ended = $old | .parked = $old')" "$(waiter PROJ-3)"
  t clean PROJ-2 --dry-run
  expect "a plain clean's plan names the parked place" has "$OUT" "dev: leave its parked place in the queue"
  expect "its dry run changes nothing" same "$(line)/$(parked)" "PROJ-3/PROJ-2"
  t clean PROJ-2
  expect "a plain clean of the finished ticket exits 0" same "$RC" 0
  expect "it says it left its parked place" has "$OUT" "dev: left its parked place in the queue"
  expect "PROJ-2 is out of the queue, PROJ-3 still in line" same "$(line)/$(parked)" "PROJ-3/"
  expect "the lock stays PROJ-1's" same "$(lock_of ticket)" PROJ-1
  t queue settle
  expect "PROJ-2 stays out after the next change" same "$(line)/$(parked)" "PROJ-3/"
  world reopen; t start PROJ-2; t set PROJ-2 status merged
  queue_is "$(waiter PROJ-2 '.seen = $old | .ended = $old | .parked = $old')"
  t clean PROJ-2; t archive PROJ-2; t start PROJ-2
  t lock PROJ-2 --wait 1 --reason "deploy + test"
  expect "started again after a clean, its wait takes the free lock, the old park gone with the clean" same "$RC/$(lock_of ticket)/$(parked)" "0/PROJ-2/"
  world plainline; t start PROJ-2; t set PROJ-2 status merged; t start PROJ-3; t set PROJ-3 status merged
  lock_is PROJ-2; queue_is "$(waiter PROJ-3)" "$(waiter PROJ-4)"
  t clean PROJ-2
  expect "a plain clean leaves the ticket's hold be" same "$RC/$(lock_of ticket)" "0/PROJ-2"
  t clean PROJ-3
  expect "and a place in line" same "$RC/$(line)" "0/PROJ-3 PROJ-4"
  expect "saying nothing of the dev env" lacks "$OUT" "dev:"
}

echo "ticket: $TICKET"
case_skipped
case_kept
case_polls
case_lock_refused
case_move
case_resume
case_handed_at_resume
case_park_granted
case_revoke_parked
case_idempotent
case_views
case_remove
echo "passed $PASSED, failed $FAILED${FAILED_CASES[0]+ (cases: ${FAILED_CASES[*]})}"
if [[ $FAILED -eq 0 ]]; then
  [[ $RUN == "$SCRATCH"/queue-park.* ]] && rm -rf "${RUN:?}"
  exit 0
fi
echo "worlds kept in $RUN"
exit 1
