#!/bin/bash
# Tests ticket-check, the generic runner, with the Acme example team (examples/acme: repos api and worker in Go, web
# in TypeScript): which checks run for which changed files, a repo the team doesn't declare, the environment a check gets, its exit codes (0 pass,
# 3 couldn't run, anything else a finding) and headings, a named lock, a timeout, the stage cache and --stage, the
# gate skipping tests, a repo with no checks, and the rules stage with no style guide, with one, and with one missing.
# Every tool a check runs is a stand-in on PATH that records its calls (go, gofmt, golangci-lint, node, eslint,
# vitest, claude); the real claude never runs.
#   test-check.sh [TICKET_CHECK]    TICKET_CHECK: the runner to test, the plugin's bin/ticket-check by default,
#                                   with the ticket tool beside it
# The worlds go in TEST_SCRATCH (TMPDIR by default), removed when every case passes.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd -P)
CHECK=${1:-$here/../bin/ticket-check}
[[ -f $CHECK ]] || { echo "no runner at $CHECK" >&2; exit 2; }
CHECK=$(cd "$(dirname "$CHECK")" && pwd -P)/$(basename "$CHECK")
ACME=$(cd "$here/../examples/acme" && pwd -P)
SCRATCH=${TEST_SCRATCH:-${TMPDIR:-/tmp}}
mkdir -p "$SCRATCH" && SCRATCH=$(cd "$SCRATCH" && pwd -P) || exit 2
RUN=$(mktemp -d "$SCRATCH/check.XXXXXX") || exit 2
KEY=PROJ-123 SESSION=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa BRANCH=jo/PROJ-123
export GIT_AUTHOR_NAME=Jo GIT_AUTHOR_EMAIL=you@example.com GIT_COMMITTER_NAME=Jo GIT_COMMITTER_EMAIL=you@example.com
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

PASSED=0 FAILED=0 CASE="" OUT="" FAILED_CASES=()
fail() {
  FAILED=$(( FAILED + 1 )); printf '  FAIL %s\n' "$1"
  [[ " ${FAILED_CASES[*]-} " == *" $CASE "* ]] || FAILED_CASES+=("$CASE")
  [[ -z $OUT ]] || printf '%s\n' "$OUT" | head -20 | sed 's/^/         | /'
}
expect() { local what=$1; shift; if "$@"; then PASSED=$(( PASSED + 1 )); else fail "$what"; fi; }
not() { ! "$@"; }
has() { [[ $1 == *"$2"* ]]; }
lacks() { [[ $1 != *"$2"* ]]; }
same() { [[ $1 == "$2" ]]; }
begin() { CASE=$1; OUT=""; printf '%s\n' "$2"; }

# --- stand-ins, each logging "<tool> [<repo>] <args>" to $CALLS and failing on a marker in the files it reads.
SB=$RUN/bin
mkdir -p "$SB" "$RUN/bin-golangci" "$RUN/node/bin"
prelude='log() { printf "%s\n" "$*" >>"$CALLS"; }
repo=$(basename "$(git rev-parse --show-toplevel 2>/dev/null || pwd)")
marked() { grep -rl --include="$2" --exclude-dir=node_modules -- "$1" . >/dev/null 2>&1; }'
standin() { printf '#!/bin/bash\n%s\n%s\n' "$prelude" "$2" >"$1"; chmod +x "$1"; }
standin "$SB/go" '
case $1 in
  build) log "go build [$repo] GOWORK=${GOWORK:-}"
    for v in TICKET REPO WORKTREE BASE FILES STATE TICKETS_DIR TICKET_CLI TEAM_DIR GOWORK; do printf "%s=%s\n" "$v" "${!v-<unset>}"; done >"$WORLD/env.$repo"
    printf "PWD=%s\n" "$PWD" >>"$WORLD/env.$repo"
    if marked BUILD_ERROR "*.go"; then for i in $(seq 1 100); do echo "build line $i"; done; exit 2; fi ;;
  test) held=free; lockf -t 0 "$TICKETS_DIR/.state/api-db.lock" true 2>/dev/null || held=held
    # With $WORLD/serial, the test marks itself busy (an overlap is logged) and runs until $WORLD/release, 10s at most.
    if [[ -f $WORLD/serial ]]; then
      mkdir "$WORLD/busy" 2>/dev/null || log "go test overlap [$TICKET]"
      echo "$TICKET" >>"$WORLD/order"
      for _ in $(seq 1 100); do [[ -f $WORLD/release ]] && break; sleep 0.1; done
      rmdir "$WORLD/busy" 2>/dev/null
    fi
    log "go test [$repo] ${*:2} api-db-lock=$held"
    marked TEST_FAIL "*.go" && { printf -- "--- FAIL: TestTotals (0.00s)\n    totals_test.go:9: TEST_FAIL want 3, got 2\nFAIL\n"; exit 1; }
    if [[ -f $WORLD/hang ]]; then echo $$ >"$WORLD/hang.pid"; sleep 30 & echo $! >"$WORLD/sleep.pid"; wait; exit 0; fi ;;
  *) log "go $*" ;;
esac
exit 0'
standin "$SB/gofmt" '
log "gofmt [$repo] $*"
shift; for f; do grep -q UNFORMATTED "$f" && echo "$f"; done; exit 0'
standin "$RUN/bin-golangci/golangci-lint" '
log "golangci-lint [$repo] $*"
marked LINT_ISSUE "*.go" && { echo "invoices/totals.go:3:1: LINT_ISSUE unused parameter (unparam)"; exit 1; }; exit 0'
standin "$RUN/node/bin/node" '
log "node [$repo] $*"
marked TSC_ERROR "*.ts*" && { echo "src/reports.ts(2,7): error TS2322: TSC_ERROR"; exit 2; }; exit 0'
standin "$RUN/eslint" '
log "eslint [$repo] node=$(command -v node) $*"
for f in "${@:2}"; do grep -q ESLINT "$f" && { echo "$f: 1:1 error ESLINT no-unused-vars"; exit 1; }; done; exit 0'
standin "$RUN/vitest" '
log "vitest [$repo] $*"
marked VITEST_FAIL "*.ts*" && { echo " FAIL  src/totals.test.ts > sums"; exit 1; }; exit 0'
standin "$SB/claude" '
prompt=$(cat)
mkdir -p "$WORLD/prompts"; n=$(ls "$WORLD/prompts" | wc -l | tr -d " ")
printf "%s" "$prompt" >"$WORLD/prompts/$n"
log "claude $*"
[[ -f $WORLD/claude-garbage ]] && { echo "overloaded"; exit 1; }
[[ -f $WORLD/claude-result ]] && { cat "$WORLD/claude-result"; echo "a warning on stderr" >&2; exit 1; }
if grep -q "^+.*RULE_BREAK" <<<"$prompt"; then
  echo "{\"structured_output\":{\"violations\":[{\"file\":\"invoices/totals.go\",\"line\":4,\"rule\":\"CLAUDE.md: comments\",\"detail\":\"RULE_BREAK restates the code\"}]}}"
else echo "{\"structured_output\":{\"violations\":[]}}"; fi'

# --- worlds: a scratch HOME with a ledger, a session registered to PROJ-123, the user config naming the Acme team
# and node_bin, and repos cloned from origins into the ticket's space on the ticket branch.
world() {
  WORLD=$RUN/$1 TEAM=$ACME
  mkdir -p "$WORLD/home" "$WORLD/tickets/sessions" "$WORLD/origins" "$WORLD/src/ws/$KEY"
  echo "$KEY" >"$WORLD/tickets/sessions/$SESSION"
  echo '{"key":"PROJ-123","repos":{}}' >"$WORLD/tickets/$KEY.json"
  jq -n --arg src "$WORLD/src" --arg tickets "$WORLD/tickets" --arg node "$RUN/node/bin" \
    '{schema: 1, branch_prefix: "jo/", src_dir: $src, tickets_dir: $tickets, node_bin: $node}' >"$WORLD/user.json"
}
# user_set [JQ ARGS...] JQ: change the world's user config.
user_set() { local tmp; tmp=$(jq "$@" "$WORLD/user.json") && printf '%s\n' "$tmp" >"$WORLD/user.json"; }
# team_set JQ: a copy of the Acme team, changed.
team_set() {
  [[ $TEAM == "$WORLD/team" ]] || { mkdir -p "$WORLD/team"; cp -R "$ACME/." "$WORLD/team/"; TEAM=$WORLD/team; }
  local tmp; tmp=$(jq "$@" "$TEAM/team.json") && printf '%s\n' "$tmp" >"$TEAM/team.json"
}
# repo NAME [--unrecorded] [path content]...: an origin with main holding the files, cloned into the space on the
# ticket branch and recorded in the ledger (not with --unrecorded).
repo() {
  local name=$1 seed=$WORLD/seed/$KEY/$1 record=1 tmp; shift
  [[ ${1:-} == --unrecorded ]] && { record=0; shift; }
  mkdir -p "$seed"; git init -q -b main "$seed"
  while [[ $# -ge 2 ]]; do mkdir -p "$(dirname "$seed/$1")"; printf '%s\n' "$2" >"$seed/$1"; shift 2; done
  git -C "$seed" add -A && git -C "$seed" commit -q -m seed
  git clone -q --bare "$seed" "$WORLD/origins/$KEY/$name.git"
  git clone -q "$WORLD/origins/$KEY/$name.git" "$WORLD/src/ws/$KEY/$name"
  git -C "$WORLD/src/ws/$KEY/$name" checkout -q -b "$BRANCH"
  [[ $record -eq 1 ]] || return 0
  tmp=$(jq --arg r "$name" --arg wt "$WORLD/src/ws/$KEY/$name" --arg b "$BRANCH" '.repos[$r] = {branch: $b, worktree: $wt}' "$WORLD/tickets/$KEY.json")
  printf '%s\n' "$tmp" >"$WORLD/tickets/$KEY.json"
}
api_repo() { repo "${1:-api}" go.mod "module example.com/${1:-api}" invoices/totals.go "package invoices" invoices/totals_test.go "package invoices" README.md "Acme ${1:-api}"; }
web_repo() {
  repo web .gitignore "node_modules/" package.json "{}" src/reports.ts "export const total = 1" src/exports/csv.ts "export const csv = 1"
  mkdir -p "$WORLD/src/ws/$KEY/web/node_modules/.bin" "$WORLD/src/ws/$KEY/web/node_modules/typescript/bin"
  cp "$RUN/eslint" "$RUN/vitest" "$WORLD/src/ws/$KEY/web/node_modules/.bin/"
  echo "// tsc" >"$WORLD/src/ws/$KEY/web/node_modules/typescript/bin/tsc"
}
put() { mkdir -p "$(dirname "$WORLD/src/ws/$KEY/$1/$2")"; printf '%s\n' "$3" >"$WORLD/src/ws/$KEY/$1/$2"; }
# runner [ARGS...]: the runner on the world, its stdin the session, its stdout and stderr this function's.
runner() {
  local path=$SB:/usr/bin:/bin:/usr/sbin:/sbin
  [[ -n ${GOLANGCI:-} ]] && path=$RUN/bin-golangci:$path
  env -i HOME="$WORLD/home" PATH="$path" USER=jo TMPDIR="$RUN" LANG=C WORLD="$WORLD" CALLS="$WORLD/calls" \
    TICKET_CONFIG="$WORLD/user.json" TICKET_TEAM="$TEAM" /bin/bash "$CHECK" "$@" <<<"{\"session_id\":\"${SID:-$SESSION}\"}"
}
# check [ARGS...]: the runner on the world; OUT its stdout and stderr, RC its status, CALLS what the stand-ins ran.
check() {
  : >"$WORLD/calls"
  OUT=$(runner "$@" 2>&1)
  RC=$?
  CALLS=$(cat "$WORLD/calls")
}
state() { cat "$WORLD/tickets/.state/$KEY/$1" 2>/dev/null; }
nap() { perl -e 'select undef, undef, undef, 0.1'; }
# gone PID: true once the process has exited, within 5 seconds.
gone() { for _ in $(seq 1 50); do kill -0 "$1" 2>/dev/null || return 0; nap; done; return 1; }
# until_true COMMAND...: true once the command is, within 10 seconds.
until_true() { for _ in $(seq 1 100); do "$@" && return 0; nap; done; return 1; }
# finish_bg PID...: wait for the runs this test started, 15 seconds at most each; any still running is killed.
finish_bg() {
  local p
  for p; do
    for _ in $(seq 1 150); do kill -0 "$p" 2>/dev/null || break; nap; done
    kill -0 "$p" 2>/dev/null && kill -TERM "$p" 2>/dev/null
    wait "$p" 2>/dev/null
  done
}
# second_ticket KEY SESSION: another ticket in the world with an api of its own changed, its session registered.
second_ticket() {
  echo "$1" >"$WORLD/tickets/sessions/$2"
  jq -n --arg k "$1" '{key: $k, repos: {}}' >"$WORLD/tickets/$1.json"
  mkdir -p "$WORLD/src/ws/$1"
  KEY=$1 BRANCH=jo/$1 api_repo
  KEY=$1 put api invoices/totals.go "package invoices // $1"
}
prompt() { cat "$WORLD/prompts/${1:-0}" 2>/dev/null; }

# ---
begin unregistered "a session no ticket registered checks nothing and says so"
world unregistered; api_repo; put api invoices/totals.go "package invoices // x"
SID=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb check
expect "status 1" same "$RC" 1
expect "says why" has "$OUT" "session 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' is not registered to a ticket"
expect "nothing ran" same "$CALLS" ""

begin nochanges "no changes against origin/main: nothing to check; local files don't count"
world nochanges; api_repo; put api ticket-docs/PROJ-123-plan.md "plan"; put api go.work "go 1.24"
check
expect "status 0" same "$RC" 0
expect "nothing to check" has "$OUT" '"systemMessage": "PROJ-123: no changes against origin/main in its worktrees; nothing to check."'
expect "nothing ran" same "$CALLS" ""

begin pass "a Go change in api runs its gate, lint and test checks, and the review, and passes"
world pass; api_repo; web_repo; put api invoices/totals.go "package invoices // sums"; GOLANGCI=1 check
expect "status 0" same "$RC" 0
expect "passes" has "$OUT" '"systemMessage": "PROJ-123 checks passed for changed worktrees: api."'
expect "go build" has "$CALLS" "go build [api] GOWORK=off"
expect "gofmt on the changed file" has "$CALLS" "gofmt [api] -l invoices/totals.go"
expect "golangci-lint since the merge base" has "$CALLS" "golangci-lint [api] run --new-from-rev=$(git -C "$WORLD/src/ws/$KEY/api" merge-base HEAD origin/main) ./..."
expect "go test on the package" has "$CALLS" "go test [api] ./invoices"
expect "no web check" lacks "$CALLS" "[web]"
expect "rules review" has "$CALLS" "claude -p --model claude-opus-5-5 --effort high"
expect "state passed" same "$(state passed)" "$(state gate.passed)"
for s in gate lint test rules; do expect "$s passed" test -n "$(state $s.passed)"; done
expect "no block" not test -e "$WORLD/tickets/.state/$KEY/blocked"
expect "no started left" not test -e "$WORLD/tickets/.state/$KEY/started"

begin env "a check gets the ticket, repo, worktree, merge base, its files, the state and the tool's paths"
env=$(cat "$WORLD/env.api")
wt=$WORLD/src/ws/$KEY/api
expect "TICKET" has "$env" "TICKET=PROJ-123"
expect "REPO" has "$env" "REPO=api"
expect "WORKTREE" has "$env" "WORKTREE=$wt"
expect "BASE" has "$env" "BASE=$(git -C "$wt" merge-base HEAD origin/main)"
expect "FILES" has "$env" "FILES=invoices/totals.go"
expect "STATE" has "$env" "STATE=$WORLD/tickets/.state/$KEY"
expect "TICKETS_DIR" has "$env" "TICKETS_DIR=$WORLD/tickets"
expect "TICKET_CLI" has "$env" "TICKET_CLI=$(dirname "$CHECK")/ticket"
expect "TEAM_DIR" has "$env" "TEAM_DIR=$ACME"
expect "GOWORK from ticket gowork" has "$env" "GOWORK=off"
expect "runs from the worktree" has "$env" "PWD=$wt"

begin lock "a check's named lock is held while it runs, in the tickets' shared state"
expect "lock held during go test" has "$CALLS" "api-db-lock=held"
expect "lock file" test -f "$WORLD/tickets/.state/api-db.lock"

begin cached "unchanged code answers from the cache; a change runs again"
check
expect "status 0" same "$RC" 0
expect "passed earlier" has "$OUT" "PROJ-123 checks passed earlier for these exact changes in: api."
expect "nothing ran" same "$CALLS" ""
put api invoices/totals.go "package invoices // sums again"; GOLANGCI=1 check
expect "fresh pass" has "$OUT" "checks passed for changed worktrees: api."
expect "ran again" has "$CALLS" "go build [api]"

begin files "a check runs only when its files regex matches a changed file that still exists"
world files; api_repo; web_repo; put api README.md "Acme api, documented"; git -C "$WORLD/src/ws/$KEY/api" rm -q invoices/totals_test.go
check
expect "passes" has "$OUT" "checks passed for changed worktrees: api."
expect "no Go check for a README or a deleted file" lacks "$CALLS" "go "
expect "no review of a README" lacks "$CALLS" "claude"
put web src/reports.ts "export const total = 2"
check
expect "both repos" has "$OUT" "checks passed for changed worktrees: api web."
expect "tsc with node_bin first on PATH" has "$CALLS" "node [web] node_modules/typescript/bin/tsc --noEmit"
expect "eslint on the file" has "$CALLS" "eslint [web] node=$RUN/node/bin/node --max-warnings=0 src/reports.ts"
expect "vitest on the file" has "$CALLS" "vitest [web] related --run --passWithNoTests --reporter=dot src/reports.ts"
expect "still no Go check" lacks "$CALLS" "go "

begin findings "exit 1 and 2 are findings under '## [repo] name', 3 under '## [env] [repo] name'; bodies are the last 80 lines"
world findings; api_repo; put api invoices/totals.go "package invoices // UNFORMATTED"; check
expect "status 0" same "$RC" 0
expect "blocks" has "$OUT" '"decision": "block"'
expect "gofmt finding" has "$OUT" '## [api] gofmt: files need formatting\ninvoices/totals.go\n\n'
expect "golangci-lint couldn't run" has "$OUT" '## [env] [api] golangci-lint (new issues)\ngolangci-lint is not installed; see https://golangci-lint.run\n\n'
expect "lint reason" has "$(state lint.reason)" "## [api] gofmt: files need formatting"
expect "card reason" has "$(state blocked.reason)" "PROJ-123 worktree checks failed. Fix these, or say why a finding doesn't apply:"
expect "blocked fingerprint" same "$(state blocked)" "$(state lint.blocked)"
put api invoices/totals.go "package invoices // BUILD_ERROR"; check
expect "exit 2 is a finding" has "$OUT" '## [api] go build ./...\nbuild line 21\n'
expect "only the last 80 lines" lacks "$OUT" 'build line 20\n'
expect "to the end" has "$OUT" 'build line 100\n\n'
expect "tests not run" has "$OUT" '# test\n\nNot run: the gate failed.'
expect "no go test" lacks "$CALLS" "go test"

begin stage "--stage runs one stage, and only its checks"
world stage; api_repo; put api invoices/totals.go "package invoices // LINT_ISSUE"; GOLANGCI=1 check --stage lint
expect "lint stage failed" has "$OUT" "PROJ-123 lint stage failed."
expect "golangci finding" has "$OUT" '## [api] golangci-lint (new issues)\ninvoices/totals.go:3:1: LINT_ISSUE unused parameter (unparam)'
expect "no build" lacks "$CALLS" "go build"
expect "no review" lacks "$CALLS" "claude"
check --stage test
expect "test stage passes" has "$OUT" "PROJ-123 test stage passed for changed worktrees: api."
expect "only go test" same "$(sed 's/ \[.*//' <<<"$CALLS" | sort -u)" "go test"
check --stage nope
expect "bad stage: usage" same "$RC" 2

begin test-failure "a failing test blocks the test stage"
world testfail; api_repo; put api invoices/totals_test.go "package invoices // TEST_FAIL"; check --stage test
expect "finding" has "$OUT" '## [api] go test on changed packages\n--- FAIL: TestTotals (0.00s)\n    totals_test.go:9: TEST_FAIL want 3, got 2\nFAIL'

begin norepo-checks "a repo the team declares no checks for has none; the review still reads its files"
world nochecks; repo lib main.go "package lib"; put lib main.go "package lib // RULE_BREAK"
check
expect "lib counted" has "$OUT" "PROJ-123 checks failed"
expect "no check ran" same "$(grep -v '^claude' <<<"$CALLS")" ""
expect "review finding" has "$OUT" '## [lib] repo rules + style guide review\n- invoices/totals.go:4 [CLAUDE.md: comments] RULE_BREAK restates the code'
expect "all files reviewed" has "$(prompt)" "+package lib // RULE_BREAK"

begin undeclared "review.undeclared_repos: review (the default) reviews an undeclared repo; skip leaves it out, fingerprint and all"
world undeclared; api_repo; repo lib main.go "package lib"; put api invoices/totals.go "package invoices // a"
team_set '.review.undeclared_repos = "skip"'
check --stage gate
expect "skip: api alone" has "$OUT" "PROJ-123 gate stage passed for changed worktrees: api."
api_only=$(state gate.passed)
put lib main.go "package lib // RULE_BREAK"; GOLANGCI=1 check
expect "skip: lib changes leave the gate's fingerprint" has "$OUT" "PROJ-123 checks passed for changed worktrees: api."
expect "skip: gate cached" lacks "$CALLS" "go build"
expect "skip: no review of lib" lacks "$(cat "$WORLD"/prompts/* 2>/dev/null)" "package lib"
expect "skip: same fingerprint" same "$(state passed)" "$api_only"
team_set '.review.undeclared_repos = "review"'
GOLANGCI=1 check
expect "review: lib counted" has "$OUT" '## [lib] repo rules + style guide review\n- invoices/totals.go:4 [CLAUDE.md: comments] RULE_BREAK restates the code'
expect "review: new fingerprint" not same "$(state blocked)" "$api_only"

begin unrecorded "a repo only the space holds is checked; a recorded checkout on another branch isn't"
world unrecorded; repo worker --unrecorded go.mod "module example.com/worker" jobs/run.go "package jobs"; put worker jobs/run.go "package jobs // x"
api_repo; put api invoices/totals.go "package invoices // BUILD_ERROR"; git -C "$WORLD/src/ws/$KEY/api" checkout -q -b elsewhere
check --stage gate
expect "worker checked" has "$OUT" "PROJ-123 gate stage passed for changed worktrees: worker."
expect "api not" lacks "$CALLS" "[api]"

begin rules-plain "the rules stage with no style guide: the repo's rules and the code rules, numbered, and no guide"
world rules; api_repo; put api CLAUDE.md "Use errors.Join for multiple errors."; put api invoices/totals.go "package invoices // RULE_BREAK"
put api invoices/totals_mock.go "package invoices // RULE_BREAK in a mock"
mkdir -p "$WORLD/src/ws/$KEY/api/.claude/rules"
printf -- '---\nglobs: ["invoices/**/*.go"]\n---\nInvoice rule.\n' >"$WORLD/src/ws/$KEY/api/.claude/rules/invoices.md"
printf -- '---\nglobs: ["exports/**"]\n---\nExport rule.\n' >"$WORLD/src/ws/$KEY/api/.claude/rules/exports.md"
check --stage rules
p=$(prompt)
expect "names the repo neutrally" has "$p" "You are reviewing a diff from the api repository for compliance with its rules only, not correctness."
expect "rule 1 without a guide" has "$p" $'1. The api repository\'s own agent rules in <repo_rules>.\n2. Code should be self-documenting.'
expect "code rules numbered on" has "$p" "4. Match the surrounding file's idiom"
expect "no guide rule" lacks "$p" "style guide section"
expect "no guide block" lacks "$p" "<styleguide>"
expect "repo rules file" has "$p" $'<rule file="CLAUDE.md">\nUse errors.Join for multiple errors.\n</rule>'
expect "matching rules file" has "$p" '<rule file=".claude/rules/invoices.md">'
expect "other rules file left out" lacks "$p" "Export rule."
expect "excluded files left out" lacks "$p" "totals_mock.go"
expect "finding" has "$OUT" '## [api] repo rules + style guide review\n- invoices/totals.go:4 [CLAUDE.md: comments] RULE_BREAK restates the code'
expect "model from review.model" has "$CALLS" "--model claude-opus-5-5"
touch "$WORLD/claude-garbage"; put api invoices/totals.go "package invoices // other"; check --stage rules
expect "no verdict is an env finding" has "$OUT" '## [env] [api] rules review did not return a verdict\noverloaded'

begin rules-error "a review call that fails says why in a few lines: the result's text, is_error, subtype, api_error and stderr"
world rulesErr; api_repo; put api invoices/totals.go "package invoices // e"
jq -n --arg pad "$(head -c 2000 </dev/zero | tr '\0' 'x')" '{type: "result", subtype: "success", is_error: true, api_error: "no_credential",
  result: "Not logged in · Please run /login", session_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", usage: {input_tokens: 0}, padding: $pad}' >"$WORLD/claude-result"
check --stage rules
expect "heading and the result" has "$OUT" '## [env] [api] rules review did not return a verdict\nNot logged in · Please run /login\n(is_error: true, subtype: success, api_error: no_credential)\na warning on stderr\n\n'
expect "no raw JSON" lacks "$OUT" "session_id"
jq -n '{type: "result", subtype: "error_during_execution", is_error: true, errors: ["first problem", "second problem"]}' >"$WORLD/claude-result"
put api invoices/totals.go "package invoices // e2"; check --stage rules
expect "no result: the errors" has "$OUT" 'did not return a verdict\nfirst problem; second problem\n(is_error: true, subtype: error_during_execution)\n'
seq 1 40 >"$WORLD/claude-result"
put api invoices/totals.go "package invoices // e3"; check --stage rules
expect "not JSON: as it is, ten lines at most" has "$OUT" 'did not return a verdict\n1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n\n'
printf '%s\n' "$(head -c 900 </dev/zero | tr '\0' 'y')" >"$WORLD/claude-result"
put api invoices/totals.go "package invoices // e4"; check --stage rules
expect "a long line cut at 300" has "$OUT" "did not return a verdict\\n$(head -c 300 </dev/zero | tr '\0' 'y')\\na warning on stderr"

begin web-env "a web repo without node_modules: its checks couldn't run, never a code finding"
world webEnv; web_repo; rm -rf "$WORLD/src/ws/$KEY/web/node_modules"; put web src/reports.ts "export const total = 5"
check
expect "tsc" has "$OUT" '## [env] [web] tsc errors\nnode_modules missing: run npm ci in web/'
expect "eslint" has "$OUT" '## [env] [web] eslint\nnode_modules missing: run npm ci in web/'
expect "no code finding" lacks "$OUT" '## [web] '
check --stage test
expect "vitest" has "$OUT" '## [env] [web] vitest (changed files)\nnode_modules missing: run npm ci in web/'

begin rules-guide "a configured style guide: the newest match by version, its sections for the diff's files"
world guide; api_repo; put api invoices/totals.go "package invoices // y"
for v in 1.9.0 1.10.0; do mkdir -p "$WORLD/guides/$v"; printf '# Intro\n# Go\nGo rule %s\n# Web\nWeb rule %s\n' "$v" "$v" >"$WORLD/guides/$v/GUIDE.md"; done
user_set --arg g "$WORLD/guides/*/GUIDE.md" '.review = {model: "claude-test-model", style_guide: $g,
  style_sections: [{files: "\\.go$", from: "^# Go", to: "^# Web"}, {files: "\\.tsx?$", from: "^# Web"}]}'
check --stage rules
p=$(prompt)
expect "rule 2 is the guide" has "$p" $'1. The api repository\'s own agent rules in <repo_rules>. Where they are more specific than the style guide, they win.\n2. The team\'s style guide section(s) in <styleguide>.\n3. Code should be self-documenting.'
expect "newest guide's Go section" has "$p" $'<styleguide>\n# Go\nGo rule 1.10.0\n\n</styleguide>'
expect "not the web section" lacks "$p" "Web rule"
expect "the configured model" has "$CALLS" "--model claude-test-model"

begin rules-missing-guide "a configured style guide that isn't there is an env finding, and no review runs"
user_set --arg g "$WORLD/nowhere/*/GUIDE.md" '.review.style_guide = $g'
put api invoices/totals.go "package invoices // z"; check --stage rules
expect "env finding" has "$OUT" "## [env] the style guide was not found at $WORLD/nowhere/*/GUIDE.md (review.style_guide); install it, then run the rules stage again"
expect "no review" lacks "$CALLS" "claude"

begin rules-chunks "a diff over 400000 characters is reviewed in parts split at file boundaries"
world chunks; api_repo
big=$(head -c 210000 </dev/zero | tr '\0' 'x')
put api invoices/a.go "package invoices // RULE_BREAK $big"; put api invoices/b.go "package invoices // RULE_BREAK $big"
check --stage rules
expect "two calls" same "$(grep -c '^claude' <<<"$CALLS")" 2
expect "part 1" has "$OUT" "## [api] repo rules + style guide review (part 1)"
expect "part 2" has "$OUT" "## [api] repo rules + style guide review (part 2)"
expect "a file per part" same "$(grep -c '^diff --git' <<<"$(prompt 0)")/$(grep -c '^diff --git' <<<"$(prompt 1)")" "1/1"

begin variants "a check's dir, a headed check's own findings, an unknown exit code and a timeout"
world variants; web_repo; api_repo
team_set '.repos.web.checks = [
  {stage: "lint", name: "in src", files: "\\.ts$", dir: "src", run: "printf \"%s\\n\" \"$FILES\" >\"$WORLD/files\"; pwd >>\"$WORLD/files\""},
  {stage: "lint", name: "own headings", files: "\\.ts$", headed: true, run: "printf \"## [web app] first\\nbody one\\n\\n## [web app] second\\n\"; exit 1"},
  {stage: "lint", name: "odd exit", files: "\\.ts$", run: "echo odd; exit 7"},
  {stage: "lint", name: "no folder", files: "\\.ts$", dir: "missing", run: "true"}]
  | .repos.api.checks = [{stage: "test", name: "slow", files: "\\.go$", run: "go test ./...", timeout: 1}]'
put web src/exports/csv.ts "export const csv = 2"; put web package.json '{"name": "web"}'
check --stage lint
expect "FILES relative to dir" same "$(cat "$WORLD/files")" "exports/csv.ts
$WORLD/src/ws/$KEY/web/src"
expect "own headings kept" has "$OUT" '## [web app] first\nbody one\n\n## [web app] second\n\n'
expect "own headings: no runner heading" lacks "$OUT" "## [web] own headings"
expect "exit 7 is a finding" has "$OUT" '## [web] odd exit\nodd\n\n'
expect "missing dir couldn't run" has "$OUT" "## [env] [web] no folder\\nno folder missing in $WORLD/src/ws/$KEY/web"
team_set '.repos.web.checks = [{stage: "lint", name: "outside dir", files: "\\.(ts|json)$", dir: "src/exports", run: "printf \"%s\\n\" \"$FILES\" >\"$WORLD/files\""}]'
put web src/reports.ts "export const total = 3"; check --stage lint
expect "outside dir as ../" same "$(cat "$WORLD/files")" "../../package.json
csv.ts
../../src/reports.ts"
touch "$WORLD/hang"; put api invoices/totals.go "package invoices // slow"; check --stage test
expect "timed out" has "$OUT" '## [api] slow\nticket-check: timed out after 1s'

begin headed "headed: true keeps a check's own sections and puts stray lines before them under a stderr section; without it, the usual heading"
world headed; web_repo
team_set '.repos.web.checks = [
  {stage: "lint", name: "noisy", files: "\\.ts$", headed: true, run: "echo warming up >&2; echo half a line; printf \"## [web app] found\\nbody\\n\"; exit 1"},
  {stage: "lint", name: "plain", files: "\\.ts$", headed: true, run: "echo just text; exit 1"},
  {stage: "lint", name: "not headed", files: "\\.ts$", run: "printf \"## looks headed\\nbody\\n\"; exit 1"},
  {stage: "lint", name: "quiet stray", files: "\\.ts$", headed: true, run: "echo; printf \"## [web app] alone\\n\"; exit 1"}]'
put web src/reports.ts "export const total = 4"; check --stage lint
expect "own section first" has "$OUT" '# lint\n\n## [web app] found\nbody\n\n## [env] [web] noisy: stderr\nwarming up\nhalf a line\n\n'
expect "no sections: the usual heading" has "$OUT" '## [web] plain\njust text\n\n'
expect "no sniffing without headed" has "$OUT" '## [web] not headed\n## looks headed\nbody\n\n'
expect "blank stray lines: no stderr section" has "$OUT" '## [web app] alone\n\n'
expect "blank stray lines: none" lacks "$OUT" "quiet stray: stderr"

begin env-exits "a team folder with a space runs its scripts; a missing or non-executable script couldn't run"
world envexits; api_repo
mkdir -p "$WORLD/acme team"; cp -R "$ACME/." "$WORLD/acme team/"; TEAM="$WORLD/acme team"
printf '#!/bin/bash\necho never\n' >"$TEAM/checks/noexec.sh"; chmod -x "$TEAM/checks/noexec.sh"
tmp=$(jq '.repos.api.checks = [
  {stage: "lint", name: "gofmt", files: "\\.go$", run: "{team_dir}/checks/gofmt.sh"},
  {stage: "lint", name: "missing", files: "\\.go$", run: "{team_dir}/checks/nope.sh"},
  {stage: "lint", name: "not executable", files: "\\.go$", run: "{team_dir}/checks/noexec.sh --flag"}]' "$TEAM/team.json") && printf '%s\n' "$tmp" >"$TEAM/team.json"
put api invoices/totals.go "package invoices // UNFORMATTED"; check --stage lint
expect "the script in a folder with a space ran" has "$OUT" '## [api] gofmt\ninvoices/totals.go\n\n'
expect "the script ran" has "$CALLS" "gofmt [api] -l invoices/totals.go"
expect "missing script: env" has "$OUT" '## [env] [api] missing\n'
expect "missing script: says so" has "$OUT" 'nope.sh: No such file or directory'
expect "not executable: env" has "$OUT" '## [env] [api] not executable\n'
expect "not executable: says so" has "$OUT" 'noexec.sh: Permission denied'
expect "never a code finding" lacks "$OUT" '## [api] missing'

begin timeout-config "a timeout that isn't a whole number of seconds is an env finding, and the check runs without one"
world tconfig; api_repo
team_set '.repos.api.checks = [{stage: "gate", name: "go build", files: "\\.go$", run: "go build ./...", timeout: "soon"},
  {stage: "gate", name: "half", files: "\\.go$", run: "true", timeout: 1.5}]'
put api invoices/totals.go "package invoices // t"; check --stage gate
expect "string timeout" has "$OUT" '## [env] [api] go build: timeout soon is not a whole number of seconds (repos.api.checks); it ran without one'
expect "fraction" has "$OUT" '## [env] [api] half: timeout 1.5 is not a whole number of seconds'
expect "it ran" has "$CALLS" "go build [api]"

begin fingerprint "the fingerprint covers the repo's checks, the team's check scripts and the code rules"
world fprint; api_repo; put api invoices/totals.go "package invoices // f"
GOLANGCI=1 check; GOLANGCI=1 check
expect "cached" has "$OUT" "passed earlier for these exact changes in: api."
team_set '.repos.api.checks[0].name = "go build (all packages)"'; GOLANGCI=1 check
expect "an edited check entry runs again" has "$OUT" "PROJ-123 checks passed for changed worktrees: api."
GOLANGCI=1 check
expect "then cached" has "$OUT" "passed earlier"
echo "# edited" >>"$TEAM/checks/gofmt.sh"; GOLANGCI=1 check
expect "an edited team script runs again" has "$OUT" "PROJ-123 checks passed for changed worktrees: api."
expect "an edited team script: tools ran" has "$CALLS" "gofmt [api]"
rm -rf "$WORLD/prompts"
user_set '.review.extra_code_rules = ["Totals are computed in cents, never floats."]'; GOLANGCI=1 check
expect "extra code rules run again" has "$OUT" "PROJ-123 checks passed for changed worktrees: api."
expect "extra rule after the team's" has "$(prompt)" $'4. Match the surrounding file\'s idiom: naming, hoisted constants, comment density, existing helper reuse.\n5. Totals are computed in cents, never floats.'

begin signals "a stopped runner stops a timed check too: no orphan, and its stage and named locks are free"
world signals; api_repo
team_set '.repos.api.checks = [{stage: "test", name: "hang", files: "\\.go$", run: "go test ./...", lock: "api-db", timeout: 120}]'
put api invoices/totals.go "package invoices // s"; touch "$WORLD/hang"
: >"$WORLD/calls"
perl -e 'setpgrp(0, 0); exec @ARGV' /bin/bash -c "$(declare -f runner); $(declare -p SB RUN WORLD SESSION TEAM CHECK); runner --stage test" >/dev/null 2>&1 &
group=$!
for _ in $(seq 1 100); do [[ -s $WORLD/sleep.pid ]] && break; perl -e 'select undef, undef, undef, 0.1'; done
expect "the check started" test -s "$WORLD/sleep.pid"
kill -TERM -- "-$group" 2>/dev/null
for _ in $(seq 1 50); do kill -0 "$group" 2>/dev/null || break; perl -e 'select undef, undef, undef, 0.1'; done
expect "the runner stopped" gone "$group"
expect "no orphaned check" gone "$(cat "$WORLD/hang.pid" 2>/dev/null || echo 0)"
expect "no orphaned child" gone "$(cat "$WORLD/sleep.pid" 2>/dev/null || echo 0)"
expect "the named lock is free" lockf -t 2 "$WORLD/tickets/.state/api-db.lock" true
expect "the stage lock is free" lockf -t 2 "$WORLD/tickets/.state/$KEY/test.lock" true
kill -KILL "$(cat "$WORLD/hang.pid" 2>/dev/null || echo 0)" "$(cat "$WORLD/sleep.pid" 2>/dev/null || echo 0)" 2>/dev/null

begin lock-contention "two tickets' test stages on one named lock run one after the other, and both pass"
world contend; api_repo; put api invoices/totals.go "package invoices // c1"
second_ticket PROJ-124 bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb
touch "$WORLD/serial"; : >"$WORLD/calls"
runner --stage test >"$WORLD/out1" 2>&1 & p1=$!
SID=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb runner --stage test >"$WORLD/out2" 2>&1 & p2=$!
expect "one test runs" until_true test -d "$WORLD/busy"
nap; nap; nap; nap; nap
expect "the other waits on the lock" same "$(grep -c '' "$WORLD/order")" 1
touch "$WORLD/release"
finish_bg "$p1" "$p2"
expect "both ran their tests" same "$(sort "$WORLD/order" | tr '\n' ' ')" "PROJ-123 PROJ-124 "
expect "never at once" lacks "$(cat "$WORLD/calls")" "overlap"
expect "PROJ-123 passed" has "$(cat "$WORLD/out1")" "PROJ-123 test stage passed for changed worktrees: api."
expect "PROJ-124 passed" has "$(cat "$WORLD/out2")" "PROJ-124 test stage passed for changed worktrees: api."
expect "the named lock is free" lockf -t 2 "$WORLD/tickets/.state/api-db.lock" true
expect "PROJ-123's stage lock is free" lockf -t 2 "$WORLD/tickets/.state/PROJ-123/test.lock" true
expect "PROJ-124's stage lock is free" lockf -t 2 "$WORLD/tickets/.state/PROJ-124/test.lock" true

begin stage-contention "two test stages of one ticket at once: the second waits on the stage lock and answers from the cache"
world samestage; api_repo; put api invoices/totals.go "package invoices // s1"
touch "$WORLD/serial"; : >"$WORLD/calls"
runner --stage test >"$WORLD/out1" 2>&1 & p1=$!
expect "the first runs its test" until_true test -d "$WORLD/busy"
runner --stage test >"$WORLD/out2" 2>&1 & p2=$!
nap; nap; nap; nap; nap
expect "the second waits" kill -0 "$p2"
expect "the second has said nothing yet" not test -s "$WORLD/out2"
touch "$WORLD/release"
finish_bg "$p1" "$p2"
expect "one test run" same "$(grep -c '^go test' "$WORLD/calls")" 1
expect "the first passed" has "$(cat "$WORLD/out1")" "PROJ-123 test stage passed for changed worktrees: api."
expect "the second from the cache" has "$(cat "$WORLD/out2")" "PROJ-123 test stage passed earlier for these exact changes in: api."
expect "the stage lock is free" lockf -t 2 "$WORLD/tickets/.state/$KEY/test.lock" true

begin relative-team "a relative TICKET_TEAM fails cleanly: nothing checked, no state"
world relteam; api_repo; put api invoices/totals.go "package invoices // r"
OUT=$(cd "$here/.." && TEAM=examples/acme runner 2>&1); RC=$?
expect "status 1" same "$RC" 1
expect "says the config failed" has "$OUT" "ticket-check: could not read the config"
expect "the tool's reason" has "$OUT" "relative path"
expect "no state" not test -e "$WORLD/tickets/.state"

echo
if [[ $FAILED -eq 0 ]]; then
  rm -rf "$RUN"
  echo "test-check: $PASSED passed, 0 failed"
else
  echo "test-check: $PASSED passed, $FAILED failed (${FAILED_CASES[*]}); worlds kept in $RUN"
  exit 1
fi
