#!/bin/bash
# Tests the ticket tool's config: the built-in defaults, a team's team.json and the user's config.json merged deep,
# the TICKET_* variables over them, a team named as an installed plugin, config --check, and what the config
# drives: the dev env's name (its files, ledger key, messages and the ticket <name> alias), the QA env adapter
# (sandbox, sandboxes, clean's delete, help), the brief and Jira links of start, gowork's shared Go module, the
# space's local files, board --obsidian and a team with no clone_base. Each case runs the CLI in a scratch world of
# its own, HOME, XDG_DATA_HOME and git's global config in it, with TICKET_CONFIG naming a file of the case's.
#   test-config.sh [TICKET]    TICKET: the CLI to test; the plugin's bin/ticket by default
# The worlds go in TEST_SCRATCH (TMPDIR by default), removed when every case passes.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd -P)
TICKET=${1:-$here/../bin/ticket}
[[ -x $TICKET ]] || { echo "not executable: $TICKET" >&2; exit 2; }
TICKET=$(cd "$(dirname "$TICKET")" && pwd -P)/$(basename "$TICKET")
FIXTURES=$here/fixtures
SCRATCH=${TEST_SCRATCH:-${TMPDIR:-/tmp}}
mkdir -p "$SCRATCH" && SCRATCH=$(cd "$SCRATCH" && pwd -P) || exit 2
RUN=$(mktemp -d "$SCRATCH/config.XXXXXX") || exit 2
unset CLAUDE_CONFIG_DIR CLAUDE_CODE_SESSION_ID TICKET_ROOT TICKET_SRC TICKET_CLONE_BASE TICKET_BRANCH_PREFIX TICKET_JIRA TICKET_WORKBENCH \
  TICKET_TEAM TICKET_PLUGINS_FILE XDG_CONFIG_HOME GIT_DIR GIT_WORK_TREE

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
# t args...: the CLI under test; OUT holds stdout and stderr, RC the status.
t() { OUT=$("$TICKET" "$@" 2>&1); RC=$?; }
begin() { CASE=$1; OUT=""; printf '%s\n' "$2"; }

# world name: a fresh scratch world for one case, its HOME and git config in it, the user config $W/user.json
# (missing until the case writes it), no team, and a ledger in $W/tickets.
world() {
  W=$RUN/$1
  mkdir -p "$W/home" "$W/xdg" "$W/src"
  export HOME=$W/home XDG_DATA_HOME=$W/xdg GIT_CONFIG_GLOBAL=$W/gitconfig GIT_CONFIG_NOSYSTEM=1 USER=dave \
    TICKET_CONFIG=$W/user.json TICKET_ROOT=$W/tickets TICKET_PLUGINS_FILE=$W/installed_plugins.json \
    TICKET_CLAUDE_SESSIONS=$W/claude-sessions TICKET_WTG=$here/stand-ins/wtg WTG_STANDIN_CONFIG=$W/wtg.toml
  unset TICKET_TEAM TICKET_SRC TICKET_CLONE_BASE TICKET_BRANCH_PREFIX TICKET_JIRA ADAPTER_FAIL ADAPTER_HELP_FAIL
  wtg_config "\"$HOME/src\"" "\"$HOME/src/ws\""
  printf '[user]\n\tname = Test\n\temail = you@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n' >"$GIT_CONFIG_GLOBAL"
}
# wtg_config DISCOVERY SPACES: wtg's config, with its two roots as TOML values (quotes and all); none for unset.
wtg_config() {
  { printf '# wtg configuration\n[discovery]\n'; [[ $1 == none ]] || printf 'root_dir = %s  # where the clones are\nmax_depth = 1\n' "$1"
    printf '\n[spaces]\n'; [[ $2 == none ]] || printf 'root_dir = %s\n' "$2"
    printf '\n[git]\nbranch_prefix = "dave/"\n'; } >"$WTG_STANDIN_CONFIG"
}
# team dir json: a team folder with the team.json given.
team() { mkdir -p "$1" && printf '%s\n' "$2" >"$1/team.json"; }
user() { printf '%s\n' "$1" >"$TICKET_CONFIG"; }
value() { "$TICKET" config "$1" 2>&1; }

case_defaults() {
  begin defaults "with no team and no user config, the built-in defaults, ~ and the placeholders filled in"
  world defaults; unset TICKET_ROOT
  local claude=$HOME/.claude
  t config
  expect "config exits 0" same "$RC" 0
  expect "config prints JSON" same "$(jq -r .schema <<<"$OUT" 2>/dev/null)" 1
  expect "tickets_dir is in Claude Code's folder" same "$(value tickets_dir)" "$claude/tickets"
  expect "src_dir is ~/src" same "$(value src_dir)" "$HOME/src"
  expect "spaces_dir is in src_dir" same "$(value spaces_dir)" "$HOME/src/ws"
  expect "docs_dir is in tickets_dir" same "$(value docs_dir)" "$claude/tickets/docs"
  expect "brief_ref is in docs_dir" same "$(value brief_ref)" "$claude/tickets/docs/{key}-brief.md"
  expect "CLAUDE_CONFIG_DIR moves Claude Code's folder, and the ledger in it" \
    same "$(CLAUDE_CONFIG_DIR=$W/claude value claude_dir)/$(CLAUDE_CONFIG_DIR=$W/claude value tickets_dir)" "$W/claude/$W/claude/tickets"
  expect "claude_dir is ~/.claude" same "$(value claude_dir)" "$claude"
  expect "the dev env is dev" same "$(value dev_env.name)" dev
  expect "the space's docs are ticket-docs" same "$(value space.docs)" ticket-docs
  expect "there is no QA env adapter" same "$(value qa_env.adapter)" ""
  expect "no clone_base" same "$(value clone_base)" ""
  expect "the branch prefix is the user's name" same "$(value branch_prefix)" dave/
  git config --global github.user carol
  expect "the branch prefix is git's github.user when it has one" same "$(value branch_prefix)" carol/
  expect "an array is a line an item" same "$(value review.code_rules | wc -l | tr -d ' ')" 3
  expect "an object is JSON" same "$(value space.links)" "{}"
  expect "a missing key is nothing, and exits 0" same "$(value no.such.key; echo "rc=$?")" "rc=0"
  t config --files
  expect "config --files names no team" has "$OUT" "team: none"
  expect "config --files names the user file, missing" has "$OUT" "user: $W/user.json (missing)"
  OUT=$(env -u TICKET_CONFIG XDG_CONFIG_HOME="$W/xdgc" "$TICKET" config --files 2>&1)
  expect "without TICKET_CONFIG the user file is XDG_CONFIG_HOME's" has "$OUT" "user: $W/xdgc/ticket/config.json"
  t config --check
  expect "the defaults check out" same "$RC/$OUT" "0/config ok"
}

case_merge() {
  begin merge "the team's team.json over the defaults, the user's config over both, merged deep"
  world merge
  team "$W/team" '{"schema": 1, "clone_base": "git@github.com:acme", "jira": {"browse": "https://example.atlassian.net/browse",
    "merged_statuses": ["Ready to Ship"]}, "space": {"docs": "notes", "local_files": ["notes/", "go.work"]},
    "review": {"heavy": ["billing"], "code_rules": ["Keep it short."]}, "dev_env": {"name": "qa", "hosts": "{env}-{app}.example.test"},
    "docs_dir": "{src_dir}/web/notes", "session_dir": "{src_dir}/web"}'
  user '{"schema": 1, "team": "'"$W/team"'", "src_dir": "~/code", "jira": {"merged_statuses": ["Released"]},
    "space": {"captures": "shots"}, "dev_env": {"name": "stage"}}'
  expect "the team's value stands where the user sets none" same "$(value clone_base)" git@github.com:acme
  expect "a nested key of the team's stays beside the user's" same "$(value jira.browse)" https://example.atlassian.net/browse
  expect "the user's array replaces the team's" same "$(value jira.merged_statuses)" Released
  expect "the user's nested key wins" same "$(value space.captures)" shots
  expect "the team's nested keys stay" same "$(value space.docs)/$(value space.local_files | paste -s -d , -)" "notes/notes/,go.work"
  expect "a team's array replaces the default's" same "$(value review.code_rules)" "Keep it short."
  expect "the default's other keys stay" same "$(value review.model)" claude-opus-5-5
  expect "the user's dev env name beats the team's" same "$(value dev_env.name)" stage
  expect "the team's dev env hosts stay" same "$(value dev_env.hosts)" "{env}-{app}.example.test"
  expect "src_dir takes ~ from the user's config" same "$(value src_dir)" "$HOME/code"
  expect "spaces_dir follows the user's src_dir" same "$(value spaces_dir)" "$HOME/code/ws"
  expect "the team's docs_dir is in the user's src_dir" same "$(value docs_dir)" "$HOME/code/web/notes"
  expect "the team's session_dir is too" same "$(value session_dir)" "$HOME/code/web"
  t config --files
  expect "config --files names the team's file" has "$OUT" "team: $W/team/team.json"
  expect "config --files names the user's file" same "$(tail -1 <<<"$OUT")" "user: $W/user.json"
  TICKET_TEAM=$W/elsewhere t ls
  expect "TICKET_TEAM beats the user config's team, and a team that isn't a folder stops the tool" \
    same "$RC/$OUT" "1/ticket: team: $W/elsewhere is not a folder"
  mkdir -p "$W/elsewhere"
  TICKET_TEAM=$W/elsewhere t ls
  expect "and so does a folder with no team.json" same "$RC/$OUT" "1/ticket: team: $W/elsewhere has no team.json"
  TICKET_TEAM=$W/elsewhere t config --files
  expect "config --files names the problem in the team's place, and exits 1" \
    same "$RC/$OUT" "1/defaults: built in (schema 1)"$'\n'"team: $W/elsewhere has no team.json"$'\n'"user: $W/user.json"
}

case_env() {
  begin env "the TICKET_* variables over the config"
  world env
  user '{"schema": 1, "src_dir": "~/code", "spaces_dir": "~/spaces", "tickets_dir": "~/tickets", "clone_base": "git@github.com:acme",
    "branch_prefix": "carol/", "jira": {"browse": "https://example.atlassian.net/browse"}}'
  unset TICKET_ROOT
  expect "the user's spaces_dir stands" same "$(value spaces_dir)" "$HOME/spaces"
  expect "TICKET_ROOT moves tickets_dir" same "$(TICKET_ROOT=$W/ledger value tickets_dir)" "$W/ledger"
  expect "TICKET_SRC moves src_dir" same "$(TICKET_SRC=$W/src value src_dir)" "$W/src"
  expect "TICKET_SRC moves spaces_dir into it" same "$(TICKET_SRC=$W/src value spaces_dir)" "$W/src/ws"
  expect "TICKET_CLONE_BASE moves clone_base" same "$(TICKET_CLONE_BASE=$W/org value clone_base)" "$W/org"
  expect "an empty TICKET_CLONE_BASE empties it" same "$(TICKET_CLONE_BASE='' value clone_base)" ""
  expect "TICKET_BRANCH_PREFIX moves branch_prefix" same "$(TICKET_BRANCH_PREFIX=bob/ value branch_prefix)" bob/
  expect "TICKET_JIRA moves jira.browse" same "$(TICKET_JIRA=https://jira.example.test/browse value jira.browse)" https://jira.example.test/browse
  expect "TICKET_WORKBENCH moves workbench.cli" same "$(TICKET_WORKBENCH=$W/wb value workbench.cli)" "$W/wb"
  expect "the ledger goes where tickets_dir says" test -d "$HOME/tickets/sessions"
}

case_plugin_team() {
  begin plugin "a team named as an installed plugin, its newest install"
  world plugin
  team "$W/cache/acme-team/1.0.0" '{"schema": 1, "github_org": "acme-old"}'
  team "$W/cache/acme-team/1.1.0" '{"schema": 1, "github_org": "acme"}'
  team "$W/cache/acme/9.9.9" '{"schema": 1, "github_org": "not-this-one"}'
  jq -n --arg old "$W/cache/acme-team/1.0.0" --arg new "$W/cache/acme-team/1.1.0" --arg other "$W/cache/acme/9.9.9" '{version: 2, plugins: {
    "acme-team@acme-plugins": [{scope: "user", installPath: $new, version: "1.1.0", lastUpdated: "2026-06-01T00:00:00.000Z"},
                               {scope: "project", installPath: $old, version: "1.0.0", lastUpdated: "2026-01-01T00:00:00.000Z"}],
    "acme@acme-plugins": [{scope: "user", installPath: $other, version: "9.9.9", lastUpdated: "2026-12-01T00:00:00.000Z"}]}}' >"$TICKET_PLUGINS_FILE"
  user '{"schema": 1, "team": "acme-team"}'
  expect "the plugin's newest install is the team" same "$(value github_org)" acme
  expect "team_dir is that install" same "$(value team_dir)" "$W/cache/acme-team/1.1.0"
  expect "TICKET_TEAM names a plugin too" same "$(TICKET_TEAM=acme value github_org)" not-this-one
  user '{"schema": 1, "team": "~/teams/acme"}'
  team "$HOME/teams/acme" '{"schema": 1, "github_org": "acme-home"}'
  expect "a team folder takes ~" same "$(value github_org)" acme-home
  user '{"schema": 1, "team": "nobody-installed"}'
  local missing="team: nobody-installed is neither a folder nor an installed plugin" c
  for c in ls queue board devenv "config team_dir" "start PROJ-1"; do
    # shellcheck disable=SC2086
    t $c
    expect "a team that isn't installed stops $c" same "$RC/$OUT" "1/ticket: $missing"
  done
  expect "and starts no ticket" not test -e "$TICKET_ROOT/PROJ-1.json"
  t config --check
  expect "config --check says so" same "$RC/$OUT" "1/$missing"
  t config --files
  expect "config --files says so" same "$RC/$(sed -n 2p <<<"$OUT")" "1/$missing"
  t help
  expect "help still runs" same "$RC/$(head -1 <<<"$OUT")" "0/ticket: $missing"
  expect "help shows the usage after the problem" has "$OUT" "usage: ticket <command>"
  TICKET_TEAM=ghost t config --check
  expect "config --check names TICKET_TEAM's team over the user config's" \
    same "$RC/$OUT" "1/team: ghost is neither a folder nor an installed plugin"
  TICKET_PLUGINS_FILE=$W/none.json t ls
  expect "with no installed_plugins.json, it says so" \
    same "$RC/$OUT" "1/ticket: $missing (there is no $W/none.json)"
  printf 'not json\n' >"$W/bad-plugins.json"
  TICKET_PLUGINS_FILE=$W/bad-plugins.json t ls
  expect "an unreadable installed_plugins.json, too" same "$RC/$OUT" "1/ticket: $missing (cannot read $W/bad-plugins.json)"
  user '{"schema": 1, "team": 5}'
  t ls
  expect "a team that isn't a string stops the tool" same "$RC/$OUT" "1/ticket: team: 5 must be a string"
  user '{"schema": 1}'
  expect "with no team, no team folder" same "$(value team_dir)" ""
  expect "and the defaults stand" same "$(value github_org)/$(value space.docs)/$(value dev_env.name)" "/ticket-docs/dev"
}

case_plugin_scope() {
  begin scope "a plugin's user-scope install first, else a project-scope one for this folder or one above it"
  world scope
  team "$W/cache/acme/1.0.0" '{"schema": 1, "github_org": "acme-user"}'
  team "$W/cache/acme/2.0.0" '{"schema": 1, "github_org": "acme-project"}'
  team "$W/cache/acme/3.0.0" '{"schema": 1, "github_org": "acme-deeper"}'
  mkdir -p "$W/proj/sub/deep" "$W/other"
  user '{"schema": 1, "team": "acme"}'
  jq -n --arg u "$W/cache/acme/1.0.0" --arg p "$W/cache/acme/2.0.0" --arg proj "$W/proj" '{version: 2, plugins: {
    "acme@acme-plugins": [{scope: "project", projectPath: $proj, installPath: $p, lastUpdated: "2026-12-01T00:00:00.000Z"},
                          {scope: "user", installPath: $u, lastUpdated: "2026-01-01T00:00:00.000Z"}]}}' >"$TICKET_PLUGINS_FILE"
  OUT=$(cd "$W/proj/sub" && "$TICKET" config github_org 2>&1)
  expect "a user-scope install wins, even inside a project with its own" same "$OUT" acme-user
  jq -n --arg p "$W/cache/acme/2.0.0" --arg d "$W/cache/acme/3.0.0" --arg proj "$W/proj" --arg deeper "$W/proj/sub" '{version: 2, plugins: {
    "acme@acme-plugins": [{scope: "project", projectPath: $proj, installPath: $p, lastUpdated: "2026-12-01T00:00:00.000Z"},
                          {scope: "local", projectPath: $deeper, installPath: $d, lastUpdated: "2026-06-01T00:00:00.000Z"}]}}' >"$TICKET_PLUGINS_FILE"
  OUT=$(cd "$W/proj" && "$TICKET" config github_org 2>&1)
  expect "a project-scope install serves its project's folder" same "$OUT" acme-project
  OUT=$(cd "$W/proj/sub/deep" && "$TICKET" config github_org 2>&1)
  expect "and the folders under it, the nearest project's first" same "$OUT" acme-deeper
  ln -s "$W/proj" "$W/proj-link"
  OUT=$(cd "$W/proj-link" && "$TICKET" config github_org 2>&1)
  expect "a symlinked folder of the project is the project's" same "$OUT" acme-project
  OUT=$(cd "$W/other" && "$TICKET" ls 2>&1); RC=$?
  expect "elsewhere, the tool says the install is the projects' only" \
    same "$RC/$OUT" "1/ticket: team: acme is neither a folder nor an installed plugin (only a project-scope install, for $W/proj, $W/proj/sub)"
}

case_team_relative() {
  begin relative "a relative team is in the user config's folder; TICKET_TEAM takes none"
  world relative
  team "$W/teams/acme" '{"schema": 1, "github_org": "acme-relative"}'
  user '{"schema": 1, "team": "teams/acme"}'
  expect "the user config's relative team is beside it" same "$(value team_dir)" "$W/teams/acme"
  OUT=$(cd "$W/teams" && "$TICKET" config github_org 2>&1)
  expect "wherever the tool runs" same "$OUT" acme-relative
  TICKET_TEAM=teams/acme t ls
  expect "a relative TICKET_TEAM stops the tool" \
    same "$RC/$OUT" "1/ticket: TICKET_TEAM: teams/acme is a relative path; give an absolute path or a plugin's name"
  user '{"schema": 1, "qa_env": {"adapter": "bin/stub-adapter"}}'
  t ls
  expect "with no team, a relative adapter stops the tool" \
    same "$RC/$OUT" '1/ticket: qa_env.adapter: "bin/stub-adapter" is relative, and there is no team folder to resolve it against'
  user '{"schema": 1, "references": ["references/repos.md", "/elsewhere/a.md"]}'
  t ls
  expect "and so does a relative reference" \
    same "$RC/$OUT" '1/ticket: references: "references/repos.md" is relative, and there is no team folder to resolve it against'
  t config --check
  expect "config --check names it" same "$RC/$OUT" '1/references: "references/repos.md" is relative, and there is no team folder to resolve it against'
  user '{"schema": 1, "qa_env": {"adapter": "~/bin/stub-adapter"}, "references": ["~/refs/a.md"]}'
  expect "an adapter takes ~" same "$(value qa_env.adapter)" "$HOME/bin/stub-adapter"
  expect "a reference takes ~" same "$(value references)" "$HOME/refs/a.md"
}

case_types() {
  begin types "a value of the wrong type: a string from a number or true/false, \"\" from null, a stop for the rest"
  world types
  user '{"schema": 1, "clone_base": ["git@github.com:acme"]}'
  t ls
  expect "a list where the commands read a string stops them, naming the key" \
    same "$RC/$OUT" '1/ticket: clone_base: ["git@github.com:acme"] must be a string'
  user '{"schema": 1, "jira": {"browse": {"url": "https://example.atlassian.net/browse"}}}'
  t ls
  expect "and so does an object" same "$RC/$OUT" '1/ticket: jira.browse: {"url":"https://example.atlassian.net/browse"} must be a string'
  user '{"schema": 1, "workbench": "http://localhost:7878"}'
  t ls
  expect "a string where an object belongs stops them too" same "$RC/$OUT" '1/ticket: workbench: "http://localhost:7878" must be an object'
  user '{"schema": 1, "github_org": null, "clone_base": null}'
  t ls
  expect "null is no stop" same "$RC" 0
  expect "null is an empty string" same "$(value github_org)/$(value clone_base)" /
  user '{"schema": 1, "github_org": 42, "go": {"common_repo": true}}'
  expect "a number is a string" same "$(value github_org)" 42
  expect "true is a string" same "$(value go.common_repo)" true
  user '{"schema": 1, "space": {"docs": "notes", "flag": false}, "extra": null}'
  expect "config KEY prints false" same "$(value space.flag)" false
  expect "and nothing for null" same "$(value extra)" ""
  user '{"schema": 1, "dev_env": {"name": 5}, "branch_prefix": 7, "qa_env": {"default": "nope"}, "review": {"heavy": "billing"}}'
  t config --check
  expect "config --check names a dev env name that isn't a string" has "$OUT" "dev_env.name: 5 must be a string"
  expect "and a branch prefix that isn't one" has "$OUT" "branch_prefix: 7 must be a string"
  expect "and a list that isn't one" has "$OUT" "review.heavy: must be a list of strings"
  expect "and the checks after them still run" has "$OUT" 'qa_env.default: "nope" is none of none, sandbox, dev'
  expect "and it exits 1" same "$RC" 1
  t ls
  expect "a dev env name that cannot name its files stops the tool" \
    same "$RC/$OUT" "1/ticket: dev_env.name: 5 must be lowercase letters and digits, starting with a letter"
  user '{"schema": 1, "dev_env": {"name": "Dev-1"}}'
  t ls
  expect "with --check's words" same "$RC/$OUT" '1/ticket: dev_env.name: "Dev-1" must be lowercase letters and digits, starting with a letter'
  user '{"schema": 1, "src_dir": ""}'
  t ls
  expect "an empty folder stops the tool, and one made of it" \
    same "$RC/$OUT" '1/ticket: src_dir: "" must name a folder'$'\n''ticket: session_dir: "{src_dir}" must name a folder'
  user '{"schema": "1"}'
  t ls
  expect "a schema that is a string stops every command" same "$RC/$OUT" "1/ticket: $W/user.json: schema \"1\" must be the number 1"
  user '{"schema": "2"}'
  t config --check
  expect "config --check too" same "$RC/$OUT" "1/ticket: $W/user.json: schema \"2\" must be the number 1"
  user '[1]'
  t ls
  expect "a config that isn't an object stops every command" same "$RC/$OUT" "1/ticket: $W/user.json is not a JSON object"
  user '{"schema": 1}'
  OUT=$(PATH=/nonexistent "$BASH" "$TICKET" ls 2>&1); RC=$?
  expect "with no jq, the tool says so" same "$RC/$OUT" "1/ticket: jq is missing; install it (brew install jq)"
}

case_dev_split() {
  begin split "a ledger holding another dev env's lock or queue: a warning, nothing more"
  world split
  user '{"schema": 1, "dev_env": {"name": "qa1"}}'
  t start PROJ-1
  printf '{"ticket": "PROJ-9", "reason": "", "since": "2026-12-01T00:00:00Z", "expires": "2099-01-01T00:00:00Z"}\n' >"$TICKET_ROOT/dev.lock"
  printf '[{"ticket": "PROJ-8", "since": "2026-12-01T00:00:00Z"}]\n' >"$TICKET_ROOT/stage.queue"
  local c
  for c in queue board devenv qa1 "lock PROJ-1"; do
    # shellcheck disable=SC2086
    t $c
    expect "$c warns of dev's lock" has "$OUT" "ticket: the ledger holds dev's lock; this config's dev env is qa1"
    expect "$c warns of stage's queue" has "$OUT" "ticket: the ledger holds stage's queue; this config's dev env is qa1"
  done
  expect "the lock is taken, as the warning is only that" same "$(jq -r .ticket "$TICKET_ROOT/qa1.lock")" PROJ-1
  expect "the other env's lock stays" same "$(jq -r .ticket "$TICKET_ROOT/dev.lock")" PROJ-9
  t ls
  expect "ls doesn't warn" lacks "$OUT" "the ledger holds"
  t queue
  expect "nor for this env's own lock" lacks "$OUT" "qa1's"
}

case_check() {
  begin check "config --check: a line per problem, exit 1"
  world check
  team "$W/team" '{"schema": 1, "branch_prefix": "carol", "dev_env": {"name": "Dev-1"}, "qa_env": {"default": "sandbox"},
    "repos": {"api": {"checks": [{"stage": "build", "name": "go build", "run": "go build ./..."}, {"stage": "test", "name": "go test"}]}}}'
  user '{"schema": 1, "team": "'"$W/team"'"}'
  t config --check
  expect "config --check exits 1" same "$RC" 1
  expect "it names a bad dev env name" has "$OUT" 'dev_env.name: "Dev-1" must be lowercase letters and digits'
  expect "it names a branch prefix with no /" has "$OUT" 'branch_prefix: "carol" should end in /'
  expect "it names sandbox with no adapter" has "$OUT" "qa_env.default is sandbox but qa_env.adapter names no adapter"
  expect "it names a check's stage" has "$OUT" 'repos.api.checks: go build has stage "build", none of gate, lint, test'
  expect "it names a check with nothing to run" has "$OUT" "repos.api.checks: go test has nothing to run"
  expect "a line a problem" same "$(wc -l <<<"$OUT" | tr -d ' ')" 5
  team "$W/team" '{"schema": 2}'
  t ls
  expect "a team file of a newer schema stops every command" \
    same "$RC/$OUT" "1/ticket: $W/team/team.json is schema 2, newer than this tool reads (1): update the ticket plugin"
  user '{"schema": 3}'
  t config --check
  expect "and so does a user file of one" same "$RC/$OUT" "1/ticket: $W/user.json is schema 3, newer than this tool reads (1): update the ticket plugin"
  user '{"schema": 1, "team": "'"$W/team"'"}'
  team "$W/team" '{"schema": 1, "dev_env": {"name": "board"}, "qa_env": {"adapter": "bin/missing"}}'
  t config --check
  expect "it names a dev env that shadows a command" has "$OUT" 'dev_env.name: "board" is a ticket command already'
  expect "it names an adapter that won't run" has "$OUT" "qa_env.adapter: $W/team/bin/missing is not executable"
  team "$W/team" '{"schema": 1, "branch_prefix": "carol/"}'
  t config --check
  expect "a good team checks out" same "$RC/$OUT" "0/config ok"
  expect "review.extra_code_rules is none by default" same "$("$TICKET" config | jq -c .review.extra_code_rules)" "[]"
  user '{"schema": 1, "team": "'"$W/team"'", "review": {"extra_code_rules": ["Name tests for the behaviour."]}}'
  expect "the user's extra rules stand beside the team's" \
    same "$(value review.extra_code_rules)/$(value review.code_rules | wc -l | tr -d ' ')" "Name tests for the behaviour./3"
  t config --check
  expect "a list of strings checks out" same "$RC/$OUT" "0/config ok"
  user '{"schema": 1, "team": "'"$W/team"'", "review": {"extra_code_rules": "Name tests for the behaviour."}}'
  t config --check
  expect "extra rules that aren't a list are a problem" same "$RC/$OUT" "1/review.extra_code_rules: must be a list of strings"
  user '{"schema": 1, "team": "'"$W/team"'", "review": {"extra_code_rules": ["ok", 7]}}'
  t config --check
  expect "and so is a list with a rule that isn't a string" same "$RC/$OUT" "1/review.extra_code_rules: must be a list of strings"
  user '{"schema": 1, "team": "'"$W/team"'"}'
  team "$W/team" '{"schema": 1, "branch_prefix": "carol/", "repos": {"api": {"checks": [
    {"stage": "test", "name": "unit", "run": "go test ./...", "timeout": 600},
    {"stage": "test", "name": "slow", "run": "go test -tags slow ./...", "timeout": 1.5},
    {"stage": "lint", "name": "vet", "run": "go vet ./...", "timeout": "30"},
    {"stage": "gate", "name": "build", "run": "go build ./...", "timeout": 0},
    {"stage": "gate", "name": "gen", "run": "go generate ./...", "timeout": -5}]}}}'
  t config --check
  expect "a timeout that isn't a whole number of seconds above 0 is a problem, by repo and check" \
    same "$RC/$OUT" '1/repos.api.checks: slow has timeout 1.5, not a whole number of seconds above 0'$'\n''repos.api.checks: vet has timeout "30", not a whole number of seconds above 0'$'\n''repos.api.checks: build has timeout 0, not a whole number of seconds above 0'$'\n''repos.api.checks: gen has timeout -5, not a whole number of seconds above 0'
}

case_not_json() {
  begin notjson "a team.json or config.json that isn't JSON stops every command"
  world notjson
  team "$W/team" '{"schema": 1,'
  user '{"schema": 1, "team": "'"$W/team"'"}'
  t ls
  expect "a team.json that isn't JSON stops ls" same "$RC/$OUT" "1/ticket: $W/team/team.json is not JSON"
  t config
  expect "and config" same "$RC" 1
  user 'team: acme'
  t ls
  expect "a config.json that isn't JSON stops ls" same "$RC/$OUT" "1/ticket: $W/user.json is not JSON"
}

case_team_paths() {
  begin paths "references and the adapter resolved against the team folder, placeholders filled in"
  world paths
  mkdir -p "$W/team"; cp "$FIXTURES/adapter/team.json" "$W/team/"
  jq '. + {space: {links: {"web/node_modules": "{src_dir}/web/node_modules"}}, review: {style_guide: "{team_dir}/STYLE.md"}}' \
    "$W/team/team.json" >"$W/team/t.json" && mv "$W/team/t.json" "$W/team/team.json"
  user '{"schema": 1, "team": "'"$W/team"'", "src_dir": "~/code"}'
  expect "a relative reference is the team's" same "$(value references | head -1)" "$W/team/references/qa-env.md"
  expect "an absolute reference stays" same "$(value references | tail -1)" /elsewhere/repos.md
  expect "the adapter is the team's" same "$(value qa_env.adapter)" "$W/team/bin/stub-adapter"
  expect "{team_dir} is filled in" same "$(value review.style_guide)" "$W/team/STYLE.md"
  expect "a link's target takes {src_dir}" same "$(value space.links | jq -r '.["web/node_modules"]')" "$HOME/code/web/node_modules"
}

case_user_references() {
  begin userrefs "the user's references, beside the team's: ~ and the user config's folder resolved, each checked"
  world userrefs
  expect "none by default" same "$(value user_references)" ""
  expect "the merged JSON has them, empty" same "$("$TICKET" config | jq -c .user_references)" "[]"
  team "$W/team" '{"schema": 1, "references": ["references/repos.md"]}'
  user '{"schema": 1, "team": "'"$W/team"'", "user_references": ["~/notes/preferences.md", "mine/style.md", "/elsewhere/rules.md"]}'
  expect "~ is the home folder, a relative one the user config's folder, an absolute one stays" \
    same "$(value user_references)" "$HOME/notes/preferences.md"$'\n'"$W/mine/style.md"$'\n'/elsewhere/rules.md
  expect "the team's references stay beside them" same "$(value references)" "$W/team/references/repos.md"
  expect "the merged JSON has them resolved" same "$("$TICKET" config | jq -r '.user_references[1]')" "$W/mine/style.md"
  t config --check
  expect "config --check names each missing one" \
    same "$RC/$OUT" "1/user_references: $HOME/notes/preferences.md is not a file"$'\n'"user_references: $W/mine/style.md is not a file"$'\n'"user_references: /elsewhere/rules.md is not a file"
  mkdir -p "$HOME/notes" "$W/mine" && touch "$HOME/notes/preferences.md" "$W/mine/style.md"
  user '{"schema": 1, "user_references": ["~/notes/preferences.md", "mine/style.md"]}'
  t config --check
  expect "references that are there check out" same "$RC/$OUT" "0/config ok"
  mkdir -p "$W/sub" && printf '{"schema": 1, "user_references": ["style.md"]}\n' >"$W/sub/user.json"
  OUT=$(cd "$W" && TICKET_CONFIG=sub/user.json "$TICKET" config user_references 2>&1)
  expect "a relative TICKET_CONFIG's folder is taken from where the tool runs" same "$OUT" "$W/sub/style.md"
  user '{"schema": 1, "user_references": "~/notes/preferences.md"}'
  t config --check
  expect "a user_references that isn't a list is a problem, not a stop" same "$RC/$OUT" "1/user_references: must be a list of file paths"
}

case_dev_env() {
  begin devenv "the dev env's name: its files, the ledger's deploy, the messages, the board and ticket <name>"
  world devenv
  user '{"schema": 1, "dev_env": {"name": "qa1"}}'
  t start PROJ-1 --title "Export invoices as CSV"
  t deploy PROJ-1 api web
  expect "deploy says so under the env's name" same "$RC/$OUT" "0/qa1: PROJ-1 build of api web recorded"
  expect "the ledger's deploy is the env's" same "$(jq -c '.deploy.qa1.apps' "$TICKET_ROOT/PROJ-1.json")" '["api","web"]'
  expect "the env's record is <name>.json" same "$(jq -r .ticket "$TICKET_ROOT/qa1.json")" PROJ-1
  t devenv
  expect "devenv shows the env" has "$OUT" "on qa1: PROJ-1 build of api, web since "
  local shown=$OUT
  t qa1
  expect "ticket <name> shows the same" same "$RC/$OUT" "0/$shown"
  t dev
  expect "the default name is no command once the env has another" same "$RC/$OUT" "1/ticket: unknown command dev (ticket help)"
  t lock PROJ-1 --reason "deploy + test"
  expect "the lock speaks of the env" has "$OUT" "qa1 lock: PROJ-1 until "
  expect "the lock is <name>.lock" test -f "$TICKET_ROOT/qa1.lock"
  t board
  expect "the board's column is the env's name" has "$OUT" "QA1"
  expect "the board's deploy cell is the env's" has "$OUT" "qa1 $(date +%m-%d)"
  expect "the board lists no ticket for the env's record" lacks "$(jq -r '.[].key' <<<"$("$TICKET" board --json)")" qa1
  t unlock PROJ-1
  expect "unlock speaks of the env" same "$OUT" "qa1 lock: released by PROJ-1; free"
  t help
  expect "help names devenv and the env" has "$OUT" "  devenv, qa1                                         what is on qa1"
}

case_adapter() {
  begin adapter "sandbox and sandboxes run the team's QA env adapter; clean deletes through it; help shows its lines"
  world adapter
  mkdir -p "$W/team"; cp -R "$FIXTURES/adapter/." "$W/team/"
  export ADAPTER_LOG=$W/adapter.log TICKET_WTG=$here/stand-ins/wtg TICKET_SRC=$W/src WTG_STANDIN_CONFIG=$W/wtg.toml
  : >"$ADAPTER_LOG"; : >"$WTG_STANDIN_CONFIG"
  t start PROJ-1
  t sandbox PROJ-1
  expect "with no team, sandbox has no adapter" same "$RC/$OUT" "1/ticket: this team has no QA env adapter (qa_env.adapter)"
  t sandboxes
  expect "and sandboxes" same "$RC/$OUT" "1/ticket: this team has no QA env adapter (qa_env.adapter)"
  t help
  expect "help says the team has none" has "$OUT" "(qa_env.adapter), which this team has none of"
  jq '.sandbox = {id: "s1"} | .status = "merged"' "$TICKET_ROOT/PROJ-1.json" >"$W/l.json" && mv "$W/l.json" "$TICKET_ROOT/PROJ-1.json"
  t clean PROJ-1
  expect "clean with no adapter keeps the sandbox, and says how to delete it" \
    has "$OUT" "sandbox: s1 stays: this team has no QA env adapter (qa_env.adapter); run ticket sandbox PROJ-1 delete"
  user '{"schema": 1, "team": "'"$W/team"'"}'
  t sandbox PROJ-1 create --days 2
  expect "sandbox runs the adapter" same "$RC/$OUT" "0/stub: sandbox PROJ-1 create --days 2"
  expect "with the same arguments and TICKET_CLI naming the tool" same "$(tail -1 "$ADAPTER_LOG")" "sandbox PROJ-1 create --days 2 | TICKET_CLI=$TICKET"
  t sandboxes
  expect "sandboxes runs it too" same "$RC/$OUT" "0/stub: sandboxes"
  ADAPTER_FAIL=1 t sandbox PROJ-1 status
  expect "the adapter's failure is the command's" same "$RC/$OUT" "1/ticket: the stub was told to fail"
  t help
  expect "help shows the adapter's lines" has "$OUT" "  sandbox KEY stub "
  expect "in place of the generic ones" lacks "$OUT" "which this team has none of"
  ADAPTER_HELP_FAIL=1 t help
  expect "help whose adapter's help fails shows none of its lines" lacks "$OUT" "  sandbox KEY stub "
  expect "only the generic ones, once" same "$(grep -c '^  sandbox KEY COMMAND' <<<"$OUT")/$(grep -c "whose help didn't run" <<<"$OUT")" 1/1
  t clean PROJ-1 --dry-run
  expect "clean's plan names the delete" has "$OUT" "  sandbox: delete s1"
  ADAPTER_FAIL=1 t clean PROJ-1
  expect "a delete that fails leaves the sandbox, saying why" \
    has "$OUT" "sandbox: s1 stays: the stub was told to fail; run ticket sandbox PROJ-1 delete"
  t clean PROJ-1
  expect "clean exits 0" same "$RC" 0
  expect "clean deletes through the adapter" same "$(tail -1 "$ADAPTER_LOG")" "sandbox PROJ-1 delete --for-clean | TICKET_CLI=$TICKET"
  expect "and says what the adapter said" has "$OUT" "PROJ-1: stub sandbox deleted, beside dev"
  expect "the adapter forgot it, through the tool's own functions" same "$(jq -r '.sandbox // "none"' "$TICKET_ROOT/PROJ-1.json")" none
  chmod -x "$W/team/bin/stub-adapter"
  t sandbox PROJ-1
  expect "an adapter that won't run says so" same "$RC/$OUT" "1/ticket: the QA env adapter $W/team/bin/stub-adapter is not executable (qa_env.adapter)"
}

case_start_links() {
  begin start "start's Jira link and an nt- item's brief, from jira.browse and brief_ref"
  world start
  t start PROJ-1
  expect "no jira.browse records no link" same "$(jq -r .jira "$TICKET_ROOT/PROJ-1.json")" ""
  t start nt-export-csv
  expect "an nt- item's brief is in docs_dir by default" same "$(jq -r .jira "$TICKET_ROOT/nt-export-csv.json")" "$TICKET_ROOT/docs/nt-export-csv-brief.md"
  team "$W/team" '{"schema": 1, "jira": {"browse": "https://example.atlassian.net/browse"}, "brief_ref": "web ticket-docs/{key}-brief.md"}'
  user '{"schema": 1, "team": "'"$W/team"'"}'
  t start PROJ-2
  expect "jira.browse links the key" same "$(jq -r .jira "$TICKET_ROOT/PROJ-2.json")" https://example.atlassian.net/browse/PROJ-2
  t start nt-show-totals
  expect "the team's brief_ref names the brief" same "$(jq -r .jira "$TICKET_ROOT/nt-show-totals.json")" "web ticket-docs/nt-show-totals-brief.md"
  t help
  expect "help says where a brief is" has "$OUT" "whose --jira defaults to its brief (web ticket-docs/<key>-brief.md)"
}

# repo dir: a main clone with one commit, origin/main at it, and a go.mod.
repo() {
  git init -q -b main "$1" && printf 'module example.test/%s\n\ngo 1.22\n' "$(basename "$1")" >"$1/go.mod" \
    && git -C "$1" add go.mod && git -C "$1" commit -q -m base && git -C "$1" update-ref refs/remotes/origin/main HEAD
}

case_gowork() {
  begin gowork "gowork pairs a repo with the ticket's changed shared Go module, and only that; local files aren't changes"
  world gowork
  team "$W/team" '{"schema": 1, "go": {"common_repo": "lib"}, "space": {"local_files": ["ticket-docs/", "go.work", "go.work.sum"]}}'
  user '{"schema": 1, "team": "'"$W/team"'"}'
  repo "$W/api" && repo "$W/lib" || { fail "could not make the repos"; return; }
  t start PROJ-1; t repo PROJ-1 api --worktree "$W/api"; t repo PROJ-1 lib --worktree "$W/lib"
  mkdir -p "$W/lib/ticket-docs" && echo plan >"$W/lib/ticket-docs/plan.md" && echo sum >"$W/lib/go.work.sum"
  t gowork PROJ-1 api
  expect "the shared module with only local files changed is no change" same "$RC/$OUT" "0/off"
  echo 'package lib' >"$W/lib/lib.go"
  t gowork PROJ-1 api
  expect "a changed shared module pairs the repo with it" same "$RC/$OUT" "0/$TICKET_ROOT/.state/PROJ-1/api.work"
  expect "the work file uses both" same "$(grep -c "$W/api\|$W/lib" "$OUT")" 2
  t gowork PROJ-1 lib
  expect "the shared module itself builds off" same "$OUT" off
  team "$W/team" '{"schema": 1}'
  t gowork PROJ-1 api
  expect "a team with no shared module builds off" same "$OUT" off
  echo 'go 1.22' >"$W/api/go.work"
  t gowork PROJ-1 api
  expect "a worktree's own go.work wins" same "$OUT" "$W/api/go.work"
}

case_jira_refresh() {
  begin jira "board --refresh asks Jira for the user's work in progress less the team's merged statuses"
  world jira
  mkdir -p "$W/bin"
  printf '#!/bin/bash\nprintf "%%s\\n" "$*" >>"%s"\necho "{\\"data\\": []}"\n' "$W/twg.log" >"$W/bin/twg" && chmod +x "$W/bin/twg"
  t start PROJ-1
  OUT=$(PATH="$W/bin:$PATH" "$TICKET" board --refresh 2>&1); RC=$?
  expect "board --refresh exits 0" same "$RC" 0
  expect "with no merged statuses the query has no status list" \
    has "$(tail -1 "$W/twg.log")" 'statusCategory = "In Progress" ORDER BY updated DESC'
  team "$W/team" '{"schema": 1, "jira": {"merged_statuses": ["Ready to Ship", "Released"]}}'
  user '{"schema": 1, "team": "'"$W/team"'"}'
  OUT=$(PATH="$W/bin:$PATH" "$TICKET" board --refresh 2>&1); RC=$?
  expect "the team's merged statuses are left out" \
    has "$(tail -1 "$W/twg.log")" 'statusCategory = "In Progress" AND status NOT IN ("Ready to Ship","Released") ORDER BY updated DESC'
}

case_obsidian() {
  begin obsidian "board --obsidian writes to obsidian_board, and says how to set it when there is none"
  world obsidian
  t start PROJ-1 --title "Show totals on the reports page"
  t board --obsidian
  expect "with no obsidian_board it refuses" not same "$RC" 0
  expect "and says to set it in the user config" has "$OUT" "obsidian_board, which the user config ($W/user.json) doesn't set"
  user '{"schema": 1, "obsidian_board": "~/notes/Board.md"}'
  t board --obsidian
  expect "it writes the board" same "$RC" 0
  expect "it says where" has "$OUT" "wrote $HOME/notes/Board.md"
  expect "the board names the ledger" grep -q "Source of truth: \`$TICKET_ROOT\`" "$HOME/notes/Board.md"
  expect "the board lists the ticket" grep -q "Show totals on the reports page" "$HOME/notes/Board.md"
}

case_no_clone_base() {
  begin noclone "a team with no clone_base never clones, and says so"
  world noclone
  export TICKET_SRC=$W/src TICKET_WTG=$here/stand-ins/wtg
  t start PROJ-1
  t space PROJ-1 api
  expect "space refuses" not same "$RC" 0
  expect "it says why" same "$OUT" "ticket: no clone of api in $W/src, and the team sets no clone_base to clone it from: clone it there first"
  expect "nothing is cloned" not test -e "$W/src/api"
  t help
  expect "help says so" has "$OUT" "a REPO with no clone in $W/src is refused: the team sets no clone_base"
}

case_claude_dir() {
  begin claude "Claude Code's folder: CLAUDE_CONFIG_DIR, else the user config's claude_dir, else ~/.claude"
  world claude; unset TICKET_ROOT TICKET_PLUGINS_FILE
  team "$W/alt/plugins/cache/acme/1.0.0" '{"schema": 1, "github_org": "acme-alt"}'
  team "$W/home/.claude/plugins/cache/acme/1.0.0" '{"schema": 1, "github_org": "acme-home"}'
  mkdir -p "$W/env/plugins"
  jq -n --arg p "$W/alt/plugins/cache/acme/1.0.0" '{version: 2, plugins: {"acme@acme-plugins": [{scope: "user", installPath: $p, lastUpdated: "2026-12-01T00:00:00.000Z"}]}}' \
    >"$W/alt/plugins/installed_plugins.json"
  jq -n --arg p "$W/home/.claude/plugins/cache/acme/1.0.0" '{version: 2, plugins: {"acme@acme-plugins": [{scope: "user", installPath: $p, lastUpdated: "2026-12-01T00:00:00.000Z"}]}}' \
    >"$HOME/.claude/plugins/installed_plugins.json"
  user '{"schema": 1, "team": "acme"}'
  expect "with no claude_dir, the team's plugin is in ~/.claude" same "$(value github_org)" acme-home
  user '{"schema": 1, "team": "acme", "claude_dir": "alt"}'
  expect "claude_dir names the folder, a relative one in the user config's folder" same "$(value claude_dir)" "$W/alt"
  expect "the team's plugin is looked up there" same "$(value github_org)" acme-alt
  expect "and the ledger is there" same "$(value tickets_dir)" "$W/alt/tickets"
  user '{"schema": 1, "team": "acme", "claude_dir": "~/.claude"}'
  expect "claude_dir takes ~" same "$(value claude_dir)/$(value github_org)" "$HOME/.claude/acme-home"
  user '{"schema": 1, "claude_dir": "alt"}'
  OUT=$(CLAUDE_CONFIG_DIR=$W/env "$TICKET" config claude_dir 2>&1)
  expect "CLAUDE_CONFIG_DIR beats claude_dir" same "$OUT" "$W/env"
  user '{"schema": 1, "team": "acme", "claude_dir": "alt"}'
  OUT=$(CLAUDE_CONFIG_DIR=$W/env "$TICKET" ls 2>&1); RC=$?
  expect "and the plugins are looked up in it" \
    same "$RC/$OUT" "1/ticket: team: acme is neither a folder nor an installed plugin (there is no $W/env/plugins/installed_plugins.json)"
  user '{"schema": 1, "claude_dir": ["alt"]}'
  t ls
  expect "a claude_dir that isn't a string stops the tool" same "$RC/$OUT" '1/ticket: claude_dir: ["alt"] must be a string'
  user '{"schema": 1, "claude_dir": "nowhere"}'
  TICKET_ROOT=$W/tickets t config --check
  expect "config --check names a claude_dir that isn't a folder" same "$RC/$OUT" "1/claude_dir: $W/nowhere, from claude_dir, is not a folder"
  user '{"schema": 1, "claude_dir": 5}'
  t config --check
  expect "and one that isn't a string" has "$OUT" "claude_dir: 5 must be a string"
}

case_wtg() {
  begin wtg "wtg's discovery.root_dir and spaces.root_dir must be src_dir and spaces_dir, for space and config --check"
  world wtg
  user '{"schema": 1, "src_dir": "~/code"}'
  git init --quiet "$HOME/code/api"
  wtg_config '"~/code"' '"~/code/ws"'
  t config --check
  expect "roots that match check out, ~ and all" same "$RC/$OUT" "0/config ok"
  ln -s "$HOME/code" "$W/code-link"
  wtg_config "'$W/code-link/'" "\"\$HOME/code/ws/\""
  t config --check
  expect "so do single quotes, \$HOME, a trailing / and a link to src_dir" same "$RC/$OUT" "0/config ok"
  wtg_config none none
  local why="wtg's config $W/wtg.toml has discovery.root_dir ~/repos and spaces.root_dir ~/spaces; set them to ~/code and ~/code/ws (or run /ticket:setup)"
  t config --check
  expect "wtg's defaults are no match" same "$RC/$OUT" "1/$why"
  t start PROJ-1
  t space PROJ-1 api
  expect "space stops before wtg runs, saying how to fix it" same "$RC/$OUT" "1/ticket: $why"
  expect "nothing is made" not test -e "$HOME/code/ws/PROJ-1"
  wtg_config '"~/code"' '"~/spaces"'
  t config --check
  expect "one root off is a problem too" \
    same "$RC/$OUT" "1/wtg's config $W/wtg.toml has discovery.root_dir ~/code and spaces.root_dir ~/spaces; set them to ~/code and ~/code/ws (or run /ticket:setup)"
  rm "$WTG_STANDIN_CONFIG"
  t config --check
  expect "no wtg config" same "$RC/$OUT" "1/wtg has no config at $W/wtg.toml; write one with discovery.root_dir ~/code and spaces.root_dir ~/code/ws (or run /ticket:setup)"
  wtg_config '"~/code"' '"~/code/ws"'
  TICKET_WTG=$W/no-wtg t config --check
  expect "no wtg" same "$RC/$OUT" "1/wtg is required for spaces; install: go install github.com/geoffamey/wtg@latest"
  TICKET_WTG=$W/no-wtg t space PROJ-1 api
  expect "space says how to install it" has "$RC/$OUT" "1/ticket: TICKET_WTG=$W/no-wtg is not executable"$'\n'"ticket: wtg is required for spaces; install: go install github.com/geoffamey/wtg@latest"
}

case_no_dev_env() {
  begin nodev "dev_env: null is no dev env: no lock, queue or deploy, and a board without it"
  world nodev
  team "$W/team" '{"schema": 1, "dev_env": null}'
  user '{"schema": 1, "team": "'"$W/team"'"}'
  expect "config dev_env prints null" same "$(value dev_env)" null
  expect "and its name nothing" same "$(value dev_env.name)" ""
  expect "the merged JSON holds null" same "$("$TICKET" config | jq -c .dev_env)" null
  t config --check
  expect "it checks out" same "$RC/$OUT" "0/config ok"
  t start PROJ-1 --title "Export invoices as CSV"
  printf '{"ticket": "PROJ-9", "reason": "", "since": "2026-12-01T00:00:00Z", "expires": "2099-01-01T00:00:00Z"}\n' >"$TICKET_ROOT/dev.lock"
  local c
  for c in "lock PROJ-1" "unlock PROJ-1" queue "queue settle" devenv "deploy PROJ-1 api"; do
    # shellcheck disable=SC2086
    t $c
    expect "$c says there is none" same "$RC/$OUT" "1/ticket: this config has no dev env"
  done
  t dev
  expect "the default's name is no command" same "$RC/$OUT" "1/ticket: unknown command dev (ticket help)"
  t board
  expect "board runs" same "$RC" 0
  expect "with no dev env lines" lacks "$OUT" "on dev"
  expect "nor lock lines" lacks "$OUT" "lock:"
  expect "nor a dev env column" same "$(grep -c '^KEY  *STATUS  *JIRA  *TITLE  *REPOS/PRS  *CI  *LAST ACTIVE' <<<"$OUT")" 1
  expect "nor the warning of another env's lock" lacks "$OUT" "the ledger holds"
  t clean PROJ-1 --reset --dry-run
  expect "clean --reset plans no lock or queue" same "$RC/$(grep -c 'lock\|queue' <<<"$OUT")" 0/0
  t help
  expect "help says there is none" has "$OUT" "(this config has none)"
  user '{"schema": 1, "team": "'"$W/team"'", "dev_env": {"hosts": "{env}-{app}.example.test"}}'
  expect "a later layer's object brings it back, with the default name" same "$(value dev_env.name)/$(value dev_env.hosts)" "dev/{env}-{app}.example.test"
  team "$W/team" '{"schema": 1, "dev_env": {"name": "qa1"}}'
  user '{"schema": 1, "team": "'"$W/team"'", "dev_env": null}'
  expect "the user's null beats the team's object" same "$(value dev_env)" null
  team "$W/team" '{"schema": 1}'
  user '{"schema": 1, "team": "'"$W/team"'"}'
  expect "no layer naming it leaves the default" same "$(value dev_env)" '{"name":"dev","hosts":""}'
}

case_session() {
  begin session "the session ticket start registers, ticket session reads and ticket-check checks: CLAUDE_CODE_SESSION_ID by default"
  world session
  local uuid=0b9f6c1e-4d2a-4c55-9a51-3f1d2e7a8b90 check=$here/../bin/ticket-check
  CLAUDE_CODE_SESSION_ID=$uuid t start PROJ-1
  expect "start registers the Claude session running it" same "$RC/$OUT" "0/PROJ-1: research (session $uuid registered)"
  expect "in the registry" same "$(cat "$TICKET_ROOT/sessions/$uuid")" PROJ-1
  expect "and the ledger" same "$(jq -r '.sessions | keys[]' "$TICKET_ROOT/PROJ-1.json")" "$uuid"
  CLAUDE_CODE_SESSION_ID=$uuid t start PROJ-2 --session 769928308446
  expect "--session names another, any id at all" same "$RC/$OUT" "0/PROJ-2: research (session 769928308446 registered)"
  t start PROJ-3
  expect "with neither, no session" same "$RC/$OUT" "0/PROJ-3: research"
  CLAUDE_CODE_SESSION_ID=$uuid t session
  expect "ticket session reads the Claude session's ticket" same "$RC/$OUT" 0/PROJ-1
  CLAUDE_CODE_SESSION_ID=$uuid t session 769928308446
  expect "or the session named" same "$RC/$OUT" 0/PROJ-2
  t session
  expect "with neither, it says what it needs" same "$RC/$OUT" "1/ticket: session SESSION (or CLAUDE_CODE_SESSION_ID)"
  OUT=$(CLAUDE_CODE_SESSION_ID=$uuid TICKET_CLI=$TICKET "$check" </dev/null 2>&1); RC=$?
  expect "ticket-check with nothing piped checks the Claude session's ticket" has "$RC/$OUT" "0/"
  expect "PROJ-1" has "$OUT" "PROJ-1: no changes against origin/main"
  OUT=$(CLAUDE_CODE_SESSION_ID=$uuid TICKET_CLI=$TICKET "$check" <<<'{"cwd": "/tmp"}' 2>&1); RC=$?
  expect "and with JSON that names no session_id" has "$RC/$OUT" "0/"
  OUT=$(CLAUDE_CODE_SESSION_ID=$uuid TICKET_CLI=$TICKET "$check" <<<'{"session_id": "769928308446"}' 2>&1); RC=$?
  expect "a piped session_id wins" has "$OUT" "PROJ-2: no changes against origin/main"
  OUT=$(TICKET_CLI=$TICKET "$check" </dev/null 2>&1); RC=$?
  expect "with neither, nothing is checked" same "$RC/$OUT" \
    "1/ticket-check: session '' is not registered to a ticket (ticket start KEY --session <id>); nothing checked."
}

case_files_json() {
  begin filesjson "config --files --json: the files the config comes from, for Workbench to stamp, and the problem"
  world filesjson
  local j
  t config --files --json
  j=$OUT
  expect "it exits 0" same "$RC" 0
  expect "with no team and no user config" same "$(jq -c '{user, user_exists, team, team_dir, team_json, problem}' <<<"$j")" \
    "{\"user\":\"$W/user.json\",\"user_exists\":false,\"team\":null,\"team_dir\":null,\"team_json\":null,\"problem\":null}"
  expect "the plugins file and Claude Code's folder" same "$(jq -r '"\(.plugins) \(.claude_dir)"' <<<"$j")" "$TICKET_PLUGINS_FILE $HOME/.claude"
  expect "wtg's config" same "$(jq -r .wtg_config <<<"$j")" "$W/wtg.toml"
  expect "git's global config, as branch_prefix comes from it" same "$(jq -c .git_config <<<"$j")" "[\"$GIT_CONFIG_GLOBAL\"]"
  expect "every key, in order" same "$(jq -c keys_unsorted <<<"$j")" \
    '["user","user_exists","team","team_dir","team_json","plugins","claude_dir","wtg_config","git_config","problem"]'
  team "$W/cache/acme/1.0.0" '{"schema": 1}'
  jq -n --arg p "$W/cache/acme/1.0.0" '{version: 2, plugins: {"acme@acme-plugins": [{scope: "user", installPath: $p, lastUpdated: "2026-12-01T00:00:00.000Z"}]}}' >"$TICKET_PLUGINS_FILE"
  user '{"schema": 1, "team": "acme", "branch_prefix": "dave/"}'
  t config --files --json
  expect "a plugin's team: its name, folder and team.json" \
    same "$(jq -c '{user_exists, team, team_dir, team_json, git_config}' <<<"$OUT")" \
    "{\"user_exists\":true,\"team\":\"acme\",\"team_dir\":\"$W/cache/acme/1.0.0\",\"team_json\":\"$W/cache/acme/1.0.0/team.json\",\"git_config\":[]}"
  user '{"schema": 1, "team": "teams/acme"}'
  t config --files --json
  expect "a team folder that isn't there yet: where it would be, and the problem, exit 0" \
    same "$RC/$(jq -c '{team, team_dir, problem}' <<<"$OUT")" \
    "0/{\"team\":\"teams/acme\",\"team_dir\":\"$W/teams/acme\",\"problem\":\"team: $W/teams/acme is not a folder\"}"
  user '{"schema": 1, "team": "ghost"}'
  t config --files --json
  expect "a plugin that isn't installed: no folder, the problem" \
    same "$RC/$(jq -c '{team, team_dir, team_json, problem}' <<<"$OUT")" \
    "0/{\"team\":\"ghost\",\"team_dir\":null,\"team_json\":null,\"problem\":\"team: ghost is neither a folder nor an installed plugin\"}"
  user '{"schema": 1,'
  t config --files --json
  expect "a user config that isn't JSON: the problem, exit 0" same "$RC/$(jq -r .problem <<<"$OUT")" "0/$W/user.json is not JSON"
  user '{"schema": 1, "claude_dir": "alt"}'
  t config --files --json
  expect "claude_dir moves the plugins file" same "$(jq -r '"\(.claude_dir) \(.plugins)"' <<<"$OUT")" "$W/alt $TICKET_PLUGINS_FILE"
  OUT=$(unset TICKET_PLUGINS_FILE; "$TICKET" config --files --json 2>&1)
  expect "to the one in it" same "$(jq -r .plugins <<<"$OUT")" "$W/alt/plugins/installed_plugins.json"
  TICKET_WTG=$W/no-wtg t config --files --json
  expect "no wtg, no wtg config" same "$RC/$(jq -r .wtg_config <<<"$OUT")" 0/null
  t config --files --yaml
  expect "--files takes --json only" same "$RC/$OUT" "1/ticket: config --files [--json]"
}

echo "ticket: $TICKET"
case_defaults
case_merge
case_env
case_plugin_team
case_plugin_scope
case_team_relative
case_types
case_dev_split
case_claude_dir
case_wtg
case_no_dev_env
case_session
case_files_json
case_check
case_not_json
case_team_paths
case_user_references
case_dev_env
case_adapter
case_start_links
case_gowork
case_jira_refresh
case_obsidian
case_no_clone_base
echo "passed $PASSED, failed $FAILED${FAILED_CASES[0]+ (cases: ${FAILED_CASES[*]})}"
if [[ $FAILED -eq 0 ]]; then
  [[ $RUN == "$SCRATCH"/config.* ]] && rm -rf "${RUN:?}"
  exit 0
fi
echo "worlds kept in $RUN"
exit 1
