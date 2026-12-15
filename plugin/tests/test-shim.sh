#!/bin/bash
# Tests bin/ticket-shim, the ticket command outside Claude Code: it runs the bin/ticket of the newest user-scope
# install of the ticket plugin that installed_plugins.json lists, else of the project-scope one for the folder it
# runs in, with the same arguments, finding it as bin/ticket finds a team, and says why when there is none. Each case writes its own installed_plugins.json and installs, whose bin/ticket only prints what it was run as.
#   test-shim.sh [SHIM]    SHIM: the shim to test; the plugin's bin/ticket-shim by default
# The worlds go in TEST_SCRATCH (TMPDIR by default), removed when every case passes.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd -P)
SHIM=${1:-$here/../bin/ticket-shim}
[[ -x $SHIM ]] || { echo "not executable: $SHIM" >&2; exit 2; }
SCRATCH=${TEST_SCRATCH:-${TMPDIR:-/tmp}}
mkdir -p "$SCRATCH" && SCRATCH=$(cd "$SCRATCH" && pwd -P) || exit 2
RUN=$(mktemp -d "$SCRATCH/shim.XXXXXX") || exit 2
unset TICKET_PLUGINS_FILE CLAUDE_CONFIG_DIR TICKET_CONFIG XDG_CONFIG_HOME
NOT_INSTALLED="ticket: the ticket plugin isn't installed (claude plugin install ticket@workbench)"

PASSED=0 FAILED=0 CASE="" OUT="" RC=0 FAILED_CASES=()
fail() {
  FAILED=$(( FAILED + 1 )); printf '  FAIL %s\n' "$1"
  [[ " ${FAILED_CASES[*]-} " == *" $CASE "* ]] || FAILED_CASES+=("$CASE")
  [[ -z $OUT ]] || printf '%s\n' "$OUT" | head -12 | sed 's/^/         | /'
}
expect() { local what=$1; shift; if "$@"; then PASSED=$(( PASSED + 1 )); else fail "$what"; fi; }
same() { [[ $1 == "$2" ]]; }
# t args...: the shim; OUT holds stdout and stderr, RC the status.
t() { OUT=$("$SHIM" "$@" 2>&1); RC=$?; }
begin() { CASE=$1; OUT=""; printf '%s\n' "$2"; }

# world name: a fresh HOME for one case, with Claude Code's plugins file where the shim looks by default.
world() {
  W=$RUN/$1 PLUGINS=$RUN/$1/home/.claude/plugins/installed_plugins.json
  mkdir -p "$(dirname "$PLUGINS")"
  export HOME=$W/home
}
# install version: an install of the plugin, whose bin/ticket prints its version and its arguments, one a line,
# and exits with TICKET_STUB_RC.
install() {
  mkdir -p "$W/cache/ticket/$1/bin"
  printf '#!/bin/bash\necho "ticket %s"\nprintf "[%%s]\\n" "$@"\nexit "${TICKET_STUB_RC:-0}"\n' "$1" >"$W/cache/ticket/$1/bin/ticket"
  chmod +x "$W/cache/ticket/$1/bin/ticket"
}
# plugins jq-program: the plugins file, made by the program with $c the cache folder and $w the world.
plugins() { jq -n --arg c "$W/cache" --arg w "$W" "$1" >"${2:-$PLUGINS}"; }

case_runs_newest() {
  begin newest "the newest user-scope install of ticket@<marketplace> runs, with the arguments as given"
  world newest
  install 1.0.0; install 1.1.0; install 2.0.0
  plugins '{version: 2, plugins: {
    "ticket@workbench": [{scope: "user", installPath: ($c + "/ticket/1.0.0"), version: "1.0.0", lastUpdated: "2026-01-01T00:00:00.000Z"},
                         {scope: "user", installPath: ($c + "/ticket/1.1.0"), version: "1.1.0", lastUpdated: "2026-06-01T00:00:00.000Z"},
                         {scope: "project", projectPath: "/elsewhere", installPath: ($c + "/ticket/2.0.0"), version: "2.0.0", lastUpdated: "2026-12-01T00:00:00.000Z"}],
    "ticket-acme@acme-plugins": [{scope: "user", installPath: ($c + "/ticket/2.0.0"), lastUpdated: "2026-12-02T00:00:00.000Z"}]}}'
  t board --days "7 days"
  expect "it exits as the tool does" same "$RC" 0
  expect "the newest user-scope install runs, not a project's or another plugin's" same "$(head -1 <<<"$OUT")" "ticket 1.1.0"
  expect "with the arguments as given" same "$(tail -n +2 <<<"$OUT")" "[board]"$'\n'"[--days]"$'\n'"[7 days]"
  OUT=$(TICKET_STUB_RC=3 "$SHIM" ls 2>&1); RC=$?
  expect "the tool's status is the shim's" same "$RC" 3
}

case_plugins_file() {
  begin file "TICKET_PLUGINS_FILE stands in for Claude Code's plugins file"
  world file
  install 1.0.0; install 3.0.0
  plugins '{version: 2, plugins: {"ticket@workbench": [{scope: "user", installPath: ($c + "/ticket/1.0.0"), lastUpdated: "2026-01-01T00:00:00.000Z"}]}}'
  plugins '{version: 2, plugins: {"ticket@other": [{scope: "user", installPath: ($c + "/ticket/3.0.0"), lastUpdated: "2026-01-01T00:00:00.000Z"}]}}' "$W/plugins.json"
  OUT=$(TICKET_PLUGINS_FILE=$W/plugins.json "$SHIM" ls 2>&1); RC=$?
  expect "the file TICKET_PLUGINS_FILE names is read" same "$RC/$(head -1 <<<"$OUT")" "0/ticket 3.0.0"
  t ls
  expect "without it, HOME's is" same "$RC/$(head -1 <<<"$OUT")" "0/ticket 1.0.0"
}

case_not_installed() {
  begin missing "no install says how to install the plugin, and exits 1"
  world missing
  t ls
  expect "no plugins file" same "$RC/$OUT" "1/$NOT_INSTALLED"
  plugins '{version: 2, plugins: {"ticket-acme@acme-plugins": [{scope: "user", installPath: ($c + "/x"), lastUpdated: "2026-01-01T00:00:00.000Z"}]}}'
  t ls
  expect "only another plugin" same "$RC/$OUT" "1/$NOT_INSTALLED"
  plugins '{version: 2, plugins: {"ticket@workbench": [{scope: "project", projectPath: "/elsewhere", installPath: ($c + "/ticket/1.0.0")}]}}'
  t ls
  expect "only a project's install, elsewhere" same "$RC/$OUT" \
    "1/ticket: there is only a project-scope install of the ticket plugin, for /elsewhere; install it for the user (claude plugin install ticket@workbench)"
  echo 'not json' >"$PLUGINS"
  t ls
  expect "a plugins file that isn't JSON" same "$RC/$OUT" "1/ticket: cannot read $PLUGINS to find the ticket plugin"
  OUT=$(PATH=/nonexistent "$BASH" "$SHIM" ls 2>&1); RC=$?
  expect "no jq" same "$RC/$OUT" "1/ticket: jq is missing; install it (brew install jq)"
  plugins '{version: 2, plugins: {"ticket@workbench": [{scope: "user", installPath: ($c + "/ticket/9.9.9"), lastUpdated: "2026-01-01T00:00:00.000Z"}]}}'
  t ls
  expect "an install with no bin/ticket says so" \
    same "$RC/$OUT" "1/ticket: the ticket plugin's install at $W/cache/ticket/9.9.9 has no bin/ticket; reinstall it (claude plugin install ticket@workbench)"
}

case_project_scope() {
  begin project "with no user-scope install, the project-scope one for this folder or the nearest one above it"
  world project
  install 1.0.0; install 2.0.0; install 3.0.0
  mkdir -p "$W/proj/sub/deep" "$W/other"
  plugins '{version: 2, plugins: {"ticket@workbench": [
    {scope: "project", projectPath: ($w + "/proj"), installPath: ($c + "/ticket/1.0.0"), lastUpdated: "2026-12-01T00:00:00.000Z"},
    {scope: "local", projectPath: ($w + "/proj/sub"), installPath: ($c + "/ticket/2.0.0"), lastUpdated: "2026-01-01T00:00:00.000Z"}]}}'
  OUT=$(cd "$W/proj" && "$SHIM" ls 2>&1); RC=$?
  expect "in the project's folder, its install" same "$RC/$(head -1 <<<"$OUT")" "0/ticket 1.0.0"
  OUT=$(cd "$W/proj/sub/deep" && "$SHIM" ls 2>&1); RC=$?
  expect "below it, the nearest project's" same "$RC/$(head -1 <<<"$OUT")" "0/ticket 2.0.0"
  ln -s "$W/proj/sub" "$W/sub-link"
  OUT=$(cd "$W/sub-link" && "$SHIM" ls 2>&1); RC=$?
  expect "through a symlink to it, too" same "$RC/$(head -1 <<<"$OUT")" "0/ticket 2.0.0"
  plugins '{version: 2, plugins: {"ticket@workbench": [
    {scope: "project", projectPath: ($w + "/proj"), installPath: ($c + "/ticket/1.0.0"), lastUpdated: "2026-12-01T00:00:00.000Z"},
    {scope: "user", installPath: ($c + "/ticket/3.0.0"), lastUpdated: "2026-01-01T00:00:00.000Z"}]}}'
  OUT=$(cd "$W/proj" && "$SHIM" ls 2>&1); RC=$?
  expect "a user-scope install wins, even in the project" same "$RC/$(head -1 <<<"$OUT")" "0/ticket 3.0.0"
  expect "the shim finds an install with bin/ticket's own text" \
    same "$(sed -n "/^IFS= read -r -d '' PLUGIN_JQ/,/^JQ$/p" "$SHIM")" "$(sed -n "/^IFS= read -r -d '' PLUGIN_JQ/,/^JQ$/p" "$here/../bin/ticket")"
}

case_claude_dir() {
  begin claude "installed_plugins.json in Claude Code's folder: CLAUDE_CONFIG_DIR, else the config's claude_dir, else ~/.claude"
  world claude
  install 1.0.0; install 2.0.0; install 3.0.0
  local one='{version: 2, plugins: {"ticket@workbench": [{scope: "user", installPath: ($c + "/ticket/VERSION"), lastUpdated: "2026-01-01T00:00:00.000Z"}]}}'
  mkdir -p "$W/alt/plugins" "$W/env/plugins"
  plugins "${one/VERSION/1.0.0}"
  plugins "${one/VERSION/2.0.0}" "$W/alt/plugins/installed_plugins.json"
  plugins "${one/VERSION/3.0.0}" "$W/env/plugins/installed_plugins.json"
  t ls
  expect "with no config, ~/.claude's" same "$RC/$(head -1 <<<"$OUT")" "0/ticket 1.0.0"
  printf '{"schema": 1, "claude_dir": "alt"}\n' >"$W/config.json"
  OUT=$(TICKET_CONFIG=$W/config.json "$SHIM" ls 2>&1); RC=$?
  expect "the config's claude_dir, a relative one in the config's folder" same "$RC/$(head -1 <<<"$OUT")" "0/ticket 2.0.0"
  mkdir -p "$HOME/.config/ticket" && printf '{"schema": 1, "claude_dir": "~/../alt"}\n' >"$HOME/.config/ticket/config.json"
  t ls
  expect "the config in its usual place, its claude_dir taking ~" same "$RC/$(head -1 <<<"$OUT")" "0/ticket 2.0.0"
  OUT=$(CLAUDE_CONFIG_DIR=$W/env "$SHIM" ls 2>&1); RC=$?
  expect "CLAUDE_CONFIG_DIR beats claude_dir" same "$RC/$(head -1 <<<"$OUT")" "0/ticket 3.0.0"
}

case_real_tool() {
  begin real "through the shim, the plugin's own bin/ticket runs"
  world real
  mkdir -p "$W/cache/ticket/1.0.0"
  ln -s "$here/../bin" "$W/cache/ticket/1.0.0/bin"
  plugins '{version: 2, plugins: {"ticket@workbench": [{scope: "user", installPath: ($c + "/ticket/1.0.0"), lastUpdated: "2026-01-01T00:00:00.000Z"}]}}'
  OUT=$(TICKET_CONFIG=$W/none.json TICKET_ROOT=$W/tickets "$SHIM" config dev_env.name 2>&1); RC=$?
  expect "ticket config answers through it" same "$RC/$OUT" "0/dev"
}

echo "ticket-shim: $SHIM"
case_runs_newest
case_plugins_file
case_not_installed
case_project_scope
case_claude_dir
case_real_tool
echo "passed $PASSED, failed $FAILED${FAILED_CASES[0]+ (cases: ${FAILED_CASES[*]})}"
if [[ $FAILED -eq 0 ]]; then
  [[ $RUN == "$SCRATCH"/shim.* ]] && rm -rf "${RUN:?}"
  exit 0
fi
echo "worlds kept in $RUN"
exit 1
