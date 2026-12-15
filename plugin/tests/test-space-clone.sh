#!/bin/bash
# Tests ticket space's clone of a repo that src_dir has no clone of. Each case runs the CLI in a scratch world of its
# own: a TICKET_ROOT ledger, a TICKET_SRC holding a main clone of web whose origin is a local bare repo, a
# TICKET_CLONE_BASE folder of bare repos standing in for the org, the wtg stand-in as TICKET_WTG, and XDG_DATA_HOME,
# HOME and git's global config in scratch, so that nothing it runs reaches the network, the user's clones, ~/.claude or wtg's
# state. stand-ins/bin/git, first on the CLI's PATH, logs the ls-remotes and clones the CLI runs, and can cut a
# clone off partway or hold it, stand-ins/bin/stat can put a folder on another filesystem, and stand-ins/bin/perl
# and mv can put something where a clone is about to be renamed to (see each).
#   test-space-clone.sh [TICKET]    TICKET: the CLI to test; the plugin's bin/ticket by default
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
RUN=$(mktemp -d "$SCRATCH/space-clone.XXXXXX") || exit 2
REAL_GIT=$(command -v git) || exit 2
export REAL_GIT
unset TICKET_BRANCH_PREFIX
unset CLAUDE_CONFIG_DIR CLAUDE_CODE_SESSION_ID GIT_STANDIN GIT_STANDIN_GATE STAT_STANDIN_DEVICE STAT_STANDIN_UNDER RENAME_RACE RENAME_RACE_KIND \
  GIT_DIR GIT_WORK_TREE

PASSED=0 FAILED=0 CASE="" OUT="" RC=0 FAILED_CASES=()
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
# t args...: the CLI under test, with the git stand-in first on its PATH; OUT holds stdout and stderr, RC the status.
t() { OUT=$(PATH="$STANDINS/bin:$PATH" "$TICKET" "$@" 2>&1); RC=$?; }
begin() { CASE=$1; OUT=""; printf '%s\n' "$2"; }

# bare name branch commits [file]: a bare repo of the org, name.git, its HEAD on branch, with that many commits,
# the first adding file too.
bare() {
  local seed=$W/seed/$1 i
  git init -q -b "$2" "$seed" || return 1
  if [[ -n ${4-} ]]; then mkdir -p "$(dirname "$seed/$4")" && echo '{}' >"$seed/$4" && git -C "$seed" add "$4" || return 1; fi
  for (( i = 1; i <= $3; i++ )); do
    echo "$1 $i" >"$seed/file.txt" && git -C "$seed" add file.txt && git -C "$seed" commit -q -m "$1 $i" || return 1
  done
  git clone -q --bare "$seed" "$ORG/$1.git"
}
# world name: a fresh scratch world for one case, its variables exported for the CLI and the stand-ins.
world() {
  W=$RUN/$1 ROOT=$RUN/$1/root SRC=$RUN/$1/src ORG=$RUN/$1/org
  mkdir -p "$ROOT" "$SRC" "$ORG" "$W/xdg" "$W/home" "$W/seed"
  export TICKET_ROOT=$ROOT TICKET_SRC=$SRC TICKET_CLONE_BASE=$ORG TICKET_WTG=$STANDINS/wtg XDG_DATA_HOME=$W/xdg \
    HOME=$W/home GIT_CONFIG_GLOBAL=$W/gitconfig GIT_CONFIG_NOSYSTEM=1 WTG_STANDIN_CONFIG=$W/wtg-config.toml \
    GIT_STANDIN_LOG=$W/git.log WTG_STANDIN_LOG=$W/wtg.log
  unset GIT_STANDIN GIT_STANDIN_GATE
  # The broken filter fails every checkout of a file marked with it, as a smudge filter that breaks does.
  printf '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n[filter "broken"]\n\tclean = cat\n\tsmudge = false\n\trequired = true\n' >"$GIT_CONFIG_GLOBAL"
  printf '[discovery]\nroot_dir = "%s"\n\n[spaces]\nroot_dir = "%s/ws"\n' "$SRC" "$SRC" >"$WTG_STANDIN_CONFIG"
  : >"$GIT_STANDIN_LOG"; : >"$WTG_STANDIN_LOG"
  {
    bare web main 2 package.json && bare worker main 3 && bare nomain master 2 && bare notaclone main 1 && bare linky main 1 \
      && git -C "$ORG/worker.git" branch release main~1 && git init -q --bare "$ORG/empty.git" \
      && git init -q -b main "$W/seed/broken" && printf '*.txt filter=broken\n' >"$W/seed/broken/.gitattributes" \
      && echo broken >"$W/seed/broken/b.txt" && git -C "$W/seed/broken" add .gitattributes b.txt \
      && git -C "$W/seed/broken" commit -q -m broken && git clone -q --bare "$W/seed/broken" "$ORG/broken.git" \
      && git clone -q "$ORG/web.git" "$SRC/web" && mkdir -p "$SRC/web/node_modules"
  } >/dev/null 2>&1 || { echo "  could not build the world $1" >&2; exit 2; }
}
# clones_are list: the git repos with a .git folder in the world, outside the seeds, are exactly the list.
clones_are() {
  local got; got=$(cd "$W" && find . -type d -name .git ! -path './seed/*' | sed 's|^\./||; s|/\.git$||' | sort | tr '\n' ' ')
  [[ $got == "$1" ]] || { OUT="clones: $got"; return 1; }
}
no_clone_tmp() { [[ ! -e $ROOT/.state/.clone ]]; }
logged() { grep -c "^$1 " "$GIT_STANDIN_LOG"; }
on_branch() { # worktree branch: the worktree has the branch checked out, at origin/main of the org's repo
  [[ "$(git -C "$1" branch --show-current 2>/dev/null)" == "$2" ]] \
    && [[ "$(git -C "$1" rev-parse HEAD 2>/dev/null)" == "$(git -C "$ORG/$(basename "$1").git" rev-parse main 2>/dev/null)" ]]
}
ledger_repo() { jq -r --arg r "$2" '.repos[$r].worktree // ""' "$ROOT/$1.json"; }

case_clones_missing() {
  begin clone "a missing repo is cloned, and its worktree made on the ticket's branch from origin/main"
  world clone; t start K-1; t space K-1 worker
  expect "space exits 0" same "$RC" 0
  expect "it says what it clones before it clones it" has "$OUT" "ticket: cloning $ORG/worker.git into $SRC/worker"$'\n'
  expect "it says what it cloned" has "$OUT" "ticket: cloned $ORG/worker.git into $SRC/worker"
  expect "the clone is full" same "$(git -C "$SRC/worker" rev-parse --is-shallow-repository 2>/dev/null)" false
  expect "the clone has main's history" same "$(git -C "$SRC/worker" rev-list --count origin/main 2>/dev/null)" 3
  expect "the clone has the org's other branches" \
    same "$(git -C "$SRC/worker" rev-parse origin/release 2>/dev/null)" "$(git -C "$ORG/worker.git" rev-parse release)"
  expect "the clone's origin is the org's repo" same "$(git -C "$SRC/worker" remote get-url origin 2>/dev/null)" "$ORG/worker.git"
  expect "the worktree is on the ticket's branch, at origin/main" on_branch "$SRC/ws/K-1/worker" alice/K-1
  expect "the ledger records the worktree" same "$(ledger_repo K-1 worker)" "$SRC/ws/K-1/worker"
  expect "the space line is printed" has "$OUT" "K-1 space: $SRC/ws/K-1"
  expect "the only clones are web and worker" clones_are "src/web src/worker "
  expect "no temporary clone is left" no_clone_tmp
}

case_clones_beside_existing() {
  begin mixed "a missing repo and a cloned one in one call: one clone, both worktrees"
  world mixed; t start K-1; t space K-1 web worker
  expect "space exits 0" same "$RC" 0
  expect "it clones worker once" same "$(grep -c 'ticket: cloned' <<<"$OUT")" 1
  expect "web's worktree is on the branch" on_branch "$SRC/ws/K-1/web" alice/K-1
  expect "worker's worktree is on the branch" on_branch "$SRC/ws/K-1/worker" alice/K-1
  expect "web's node_modules is linked, as the team's space.links says" same "$(readlink "$SRC/ws/K-1/web/node_modules")" "$SRC/web/node_modules"
}

case_already_cloned() {
  begin again "a repo already cloned isn't cloned again"
  world again; t start K-1; t space K-1 worker
  local inode; touch "$SRC/worker/.git/marker"; inode=$(stat -f %i "$SRC/worker"); : >"$GIT_STANDIN_LOG"
  t start K-2; t space K-2 worker
  expect "space exits 0" same "$RC" 0
  expect "it says nothing of a clone" lacks "$OUT" "ticket: clon"
  expect "the org isn't asked" not test -s "$GIT_STANDIN_LOG"
  expect "the clone is the same one" same "$(stat -f %i "$SRC/worker")" "$inode"
  expect "the clone keeps what it had" test -e "$SRC/worker/.git/marker"
  expect "the worktree is on the second ticket's branch" on_branch "$SRC/ws/K-2/worker" alice/K-2
}

case_not_plain() {
  begin names "a name that isn't plain is refused before anything happens"
  world names; t start N-1
  local name
  for name in ../evil /abs/worker git@github.com:acme/worker.git https://github.com/acme/worker file:worker \
      Worker ws .worker _worker -worker 'wor ker' a/b worker/ worker.git/.. worker.git; do
    t space N-1 web "$name"
    expect "$name is refused" not same "$RC" 0
    [[ $name == -* ]] && { expect "$name is taken for an option" has "$OUT" "unknown option $name"; continue; }
    expect "$name is refused as a bad repo" has "$OUT" "bad repo $name:"
  done
  expect "worker.git is refused with the name to use" has "$OUT" "bad repo worker.git: name the repo without .git, as worker"
  OUT=""
  expect "the org is never asked" not test -s "$GIT_STANDIN_LOG"
  expect "wtg is never run" not test -s "$WTG_STANDIN_LOG"
  expect "the wtg lock is never taken" not test -e "$ROOT/.state/wtg.lock"
  expect "web gets no branch" not git -C "$SRC/web" rev-parse --verify --quiet refs/heads/alice/N-1
  expect "no space is made" not test -e "$SRC/ws"
  expect "the ledger records no repo" same "$(jq -c .repos "$ROOT/N-1.json")" "{}"
  expect "nothing lands beside src" not test -e "$W/evil"
  expect "the only clone is web" clones_are "src/web "
}

case_missing_from_org() {
  begin org "a repo missing from the org, empty, or out of reach is refused and leaves no folder"
  world org; t start M-1
  t space M-1 ghost
  expect "ghost is refused" not same "$RC" 0
  expect "it says ghost isn't there or can't be reached" has "$OUT" "$ORG/ghost.git isn't there, or the user's access can't reach it"
  expect "it passes on git's reason" has "$OUT" "does not appear to be a git repository"
  t space M-1 worker ghost
  expect "worker with ghost is refused" not same "$RC" 0
  expect "it says nothing was cloned" has "$OUT" "nothing was cloned"
  expect "worker isn't cloned either" not test -e "$SRC/worker"
  t space M-1 empty
  expect "an empty repo is refused" not same "$RC" 0
  expect "it says the repo is empty" has "$OUT" "$ORG/empty.git is empty"
  chmod 000 "$ORG/worker.git"; t space M-1 worker; chmod 755 "$ORG/worker.git"
  expect "a repo out of reach is refused" not same "$RC" 0
  expect "it says worker can't be reached" has "$OUT" "$ORG/worker.git isn't there, or the user's access can't reach it"
  OUT=""
  expect "no folder for ghost, empty or worker" not test -e "$SRC/ghost" -o -e "$SRC/empty" -o -e "$SRC/worker"
  expect "the only clone is web" clones_are "src/web "
  expect "no temporary clone is left" no_clone_tmp
  expect "nothing is cloned" same "$(logged clone)" 0
  expect "no space is made" not test -e "$SRC/ws"
  expect "the ledger records no repo" same "$(jq -c .repos "$ROOT/M-1.json")" "{}"
}

case_clone_fails_partway() {
  begin partway "a clone that fails partway leaves no folder, and the next run clones afresh"
  world partway; t start P-1
  export GIT_STANDIN=partial; t space P-1 worker; unset GIT_STANDIN
  expect "a clone cut off is refused" not same "$RC" 0
  expect "it says the clone failed" has "$OUT" "git clone $ORG/worker.git failed, and left nothing in $SRC"
  expect "no folder for worker" not test -e "$SRC/worker"
  expect "no temporary clone is left" no_clone_tmp
  t space P-1 broken
  expect "a clone whose checkout breaks is refused" not same "$RC" 0
  expect "it passes on git's reason" has "$OUT" "smudge filter broken failed"
  expect "no folder for broken" not test -e "$SRC/broken"
  expect "no temporary clone is left after it" no_clone_tmp
  OUT=""
  expect "the only clone is web" clones_are "src/web "
  expect "no worktree is made" not test -e "$SRC/ws"
  expect "the ledger records no repo" same "$(jq -c .repos "$ROOT/P-1.json")" "{}"
  # What a run killed mid-clone leaves where clones are made.
  mkdir -p "$ROOT/.state/.clone/worker/.git" && echo half >"$ROOT/.state/.clone/worker/half.txt"
  t space P-1 worker
  expect "the next run clones it" has "$OUT" "ticket: cloned $ORG/worker.git into $SRC/worker"
  expect "the next run makes the worktree" on_branch "$SRC/ws/P-1/worker" alice/P-1
  expect "what the killed run left is gone" no_clone_tmp
  expect "the clones are web and worker" clones_are "src/web src/worker "
}

case_other_filesystem() {
  begin filesystem "a clone that can't be renamed into src whole is refused before cloning"
  world filesystem; t start FS-1
  export STAT_STANDIN_DEVICE=1 STAT_STANDIN_UNDER=$ROOT/.state; t space FS-1 worker; unset STAT_STANDIN_DEVICE STAT_STANDIN_UNDER
  expect "space fails" not same "$RC" 0
  expect "it says the clone folder is on another filesystem" has "$OUT" "$ROOT/.state/.clone is not on $SRC's filesystem"
  OUT=""
  expect "nothing is cloned" same "$(logged clone)" 0
  expect "no folder for worker" not test -e "$SRC/worker"
  expect "no temporary clone is left" no_clone_tmp
}

case_no_main() {
  begin nomain "a repo without main is refused before it is cloned, and one cloned by hand is reported"
  world nomain; t start NM-1; t space NM-1 nomain
  expect "space fails" not same "$RC" 0
  expect "it says the repo has no main" has "$OUT" "$ORG/nomain.git has no main branch, which a space branches from; nothing was cloned"
  OUT=""
  expect "nothing is cloned" same "$(logged clone)" 0
  expect "no folder for nomain" not test -e "$SRC/nomain"
  expect "no temporary clone is left" no_clone_tmp
  expect "no space is made" not test -e "$SRC/ws"
  git clone -q "$ORG/nomain.git" "$SRC/nomain" >/dev/null 2>&1
  t space NM-1 nomain
  expect "a clone made by hand fails" not same "$RC" 0
  expect "it reports the missing main" has "$OUT" "git fetch origin main failed in $SRC/nomain"
  expect "git says which ref" has "$OUT" "couldn't find remote ref main"
  OUT=""
  expect "no worktree is made" not test -e "$SRC/ws/NM-1/nomain"
  expect "no ticket branch is left" not git -C "$SRC/nomain" rev-parse --verify --quiet refs/heads/alice/NM-1
  expect "the ledger records no repo" same "$(jq -c .repos "$ROOT/NM-1.json")" "{}"
}

case_concurrent() {
  begin race "two ticket space runs needing the same clone: one clone, both spaces"
  world race; t start C-1; t start C-2
  export GIT_STANDIN=gate GIT_STANDIN_GATE=$W/gate
  local p1 p2 i
  ( PATH="$STANDINS/bin:$PATH" "$TICKET" space C-1 worker >"$W/c1.out" 2>&1; echo $? >"$W/c1.rc" ) & p1=$!
  ( PATH="$STANDINS/bin:$PATH" "$TICKET" space C-2 worker >"$W/c2.out" 2>&1; echo $? >"$W/c2.rc" ) & p2=$!
  # One run holds its clone while the other has found worker missing and asked the org for it.
  for (( i = 0; i < 600; i++ )); do
    [[ $(logged ls-remote) -ge 2 && $(logged clone) -ge 1 ]] && break
    kill -0 "$p1" 2>/dev/null || kill -0 "$p2" 2>/dev/null || break
    sleep 0.05
  done
  expect "both runs find worker missing before either clones it" same "$(logged ls-remote)" 2
  touch "$GIT_STANDIN_GATE"; wait "$p1" "$p2"; unset GIT_STANDIN GIT_STANDIN_GATE
  OUT="$(cat "$W/c1.out" "$W/c2.out" 2>/dev/null)"
  expect "the first run exits 0" same "$(cat "$W/c1.rc")" 0
  expect "the second run exits 0" same "$(cat "$W/c2.rc")" 0
  expect "one clone is made" same "$(logged clone)" 1
  expect "one run says it cloned" same "$(grep -c 'ticket: cloned' <<<"$OUT")" 1
  expect "the clones are web and worker" clones_are "src/web src/worker "
  expect "nothing is left inside the clone" same "$(git -C "$SRC/worker" status --porcelain --ignored 2>&1)" ""
  expect "C-1's worktree is on its branch" on_branch "$SRC/ws/C-1/worker" alice/C-1
  expect "C-2's worktree is on its branch" on_branch "$SRC/ws/C-2/worker" alice/C-2
  expect "no temporary clone is left" no_clone_tmp
}

case_waits_said() {
  begin wait "a clone says what it clones before it ends, and a run waiting for the wtg lock meanwhile says so"
  world wait; t start A-1; t start B-1
  export GIT_STANDIN=gate GIT_STANDIN_GATE=$W/gate
  local pa pb i
  ( PATH="$STANDINS/bin:$PATH" "$TICKET" space A-1 worker >"$W/a.out" 2>&1; echo $? >"$W/a.rc" ) & pa=$!
  for (( i = 0; i < 200; i++ )); do [[ $(logged clone) -ge 1 ]] && break; sleep 0.05; done
  expect "A-1 says it is cloning while its clone is held" has "$(cat "$W/a.out")" "ticket: cloning $ORG/worker.git into $SRC/worker"
  ( PATH="$STANDINS/bin:$PATH" "$TICKET" space B-1 web >"$W/b.out" 2>&1; echo $? >"$W/b.rc" ) & pb=$!
  for (( i = 0; i < 200; i++ )); do grep -q 'waiting for' "$W/b.out" 2>/dev/null && break; sleep 0.05; done
  expect "B-1, for a repo already cloned, says it waits for the wtg lock" \
    has "$(cat "$W/b.out")" "ticket: waiting for $ROOT/.state/wtg.lock, held by another ticket space or clean"
  expect "B-1 waits while A-1 clones" kill -0 "$pb"
  touch "$GIT_STANDIN_GATE"; wait "$pa" "$pb"; unset GIT_STANDIN GIT_STANDIN_GATE
  OUT="$(cat "$W/a.out" "$W/b.out" 2>/dev/null)"
  expect "A-1 exits 0" same "$(cat "$W/a.rc")" 0
  expect "B-1 exits 0" same "$(cat "$W/b.rc")" 0
  expect "A-1 says it cloned" has "$(cat "$W/a.out")" "ticket: cloned $ORG/worker.git into $SRC/worker"
  expect "A-1 never waited" lacks "$(cat "$W/a.out")" "waiting for"
  expect "A-1's worktree is on its branch" on_branch "$SRC/ws/A-1/worker" alice/A-1
  expect "B-1's worktree is on its branch" on_branch "$SRC/ws/B-1/web" alice/B-1
}

case_rename_race() {
  begin rename "what appears where the clone is renamed to, after the last look, is never cloned into or over"
  world rename; t start R-1
  export RENAME_RACE=$SRC/worker RENAME_RACE_KIND=folder; t space R-1 worker; unset RENAME_RACE RENAME_RACE_KIND
  expect "a folder that appeared is refused" not same "$RC" 0
  expect "it says the folder is not a clone" has "$OUT" "$SRC/worker is not a clone"
  expect "it never says it cloned" lacks "$OUT" "ticket: cloned"
  expect "the folder keeps just what it had" same "$(ls -A "$SRC/worker")" user-file.txt
  rm -rf "${SRC:?}/worker"
  export RENAME_RACE=$SRC/worker RENAME_RACE_KIND=link; t space R-1 worker; unset RENAME_RACE RENAME_RACE_KIND
  expect "a link that appeared is refused" not same "$RC" 0
  expect "it says the link is not a clone" has "$OUT" "$SRC/worker is not a clone"
  expect "the link stays as it was" same "$(readlink "$SRC/worker")" "$SRC/worker.nowhere"
  rm -f "${SRC:?}/worker"
  export RENAME_RACE=$SRC/worker RENAME_RACE_KIND=clone; t space R-1 worker; unset RENAME_RACE RENAME_RACE_KIND
  expect "a clone that appeared is used" same "$RC" 0
  expect "it says nothing of its own clone" lacks "$OUT" "ticket: cloned"
  expect "the clone that appeared keeps what it had" test -e "$SRC/worker/.git/raced"
  expect "the worktree is on the ticket's branch" on_branch "$SRC/ws/R-1/worker" alice/R-1
  OUT=""
  expect "every run ran a clone of its own" same "$(logged clone)" 3
  expect "the clones are web and worker" clones_are "src/web src/worker "
  expect "no temporary clone is left" no_clone_tmp
}

case_not_a_clone() {
  begin folder "an existing folder that is no clone still dies, and is never cloned over"
  world folder; t start F-1
  mkdir -p "$SRC/notaclone" && echo keep >"$SRC/notaclone/keep.txt"; ln -s "$W/nowhere" "$SRC/linky"
  t space F-1 notaclone
  expect "notaclone is refused" not same "$RC" 0
  expect "it says it is not a clone" has "$OUT" "$SRC/notaclone is not a clone"
  expect "the folder keeps what it had" same "$(ls -A "$SRC/notaclone")" keep.txt
  t space F-1 linky
  expect "a dangling link is refused" not same "$RC" 0
  expect "it says the link is not a clone" has "$OUT" "$SRC/linky is not a clone"
  expect "the link stays as it was" same "$(readlink "$SRC/linky")" "$W/nowhere"
  OUT=""
  expect "the org is never asked" not test -s "$GIT_STANDIN_LOG"
  expect "the only clone is web" clones_are "src/web "
}

case_existing_commands() {
  begin existing "ticket space for a cloned repo, growing the space with a missing one, and ticket help"
  world existing; t start E-1; t space E-1 web
  expect "space exits 0" same "$RC" 0
  expect "it says nothing of a clone" lacks "$OUT" "ticket: clon"
  expect "the org isn't asked" not test -s "$GIT_STANDIN_LOG"
  expect "the worktree is on the ticket's branch, at origin/main" on_branch "$SRC/ws/E-1/web" alice/E-1
  expect "the ledger records it" same "$(ledger_repo E-1 web)" "$SRC/ws/E-1/web"
  expect "web's node_modules is linked, as the team's space.links says" same "$(readlink "$SRC/ws/E-1/web/node_modules")" "$SRC/web/node_modules"
  expect "it prints the space and the repo's line" \
    has "$OUT" "E-1 space: $SRC/ws/E-1"$'\n'"  web        alice/E-1 at $(git -C "$SRC/web" rev-parse --short origin/main), 0 ahead, 0 behind origin/main"
  t space E-1 worker
  expect "growing the space with a missing repo exits 0" same "$RC" 0
  expect "it clones worker" has "$OUT" "ticket: cloned $ORG/worker.git into $SRC/worker"
  expect "wtg adds it to the space" grep -qx "add E-1 worker" "$WTG_STANDIN_LOG"
  expect "worker's worktree is on the branch" on_branch "$SRC/ws/E-1/worker" alice/E-1
  t space E-1 web worker
  expect "running it again exits 0" same "$RC" 0
  expect "running it again clones nothing" lacks "$OUT" "ticket: clon"
  # help names the team's clone_base, for which TICKET_CLONE_BASE stands in elsewhere.
  unset TICKET_CLONE_BASE; t help
  expect "help exits 0" same "$RC" 0
  expect "help shows space" has "$OUT" "space KEY REPO... [--base REF]"
  expect "help says where a missing repo is cloned from" has "$OUT" "git@github.com:acme/REPO.git"
}

echo "ticket: $TICKET"
case_clones_missing
case_clones_beside_existing
case_already_cloned
case_not_plain
case_missing_from_org
case_clone_fails_partway
case_other_filesystem
case_no_main
case_concurrent
case_waits_said
case_rename_race
case_not_a_clone
case_existing_commands
echo "passed $PASSED, failed $FAILED${FAILED_CASES[0]+ (cases: ${FAILED_CASES[*]})}"
if [[ $FAILED -eq 0 ]]; then
  [[ $RUN == "$SCRATCH"/space-clone.* ]] && rm -rf "${RUN:?}"
  exit 0
fi
echo "worlds kept in $RUN"
exit 1
