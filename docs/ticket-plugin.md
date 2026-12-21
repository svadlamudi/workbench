# The ticket plugin

The ticket plugin is a Claude Code plugin that runs the ticket workflow Workbench is built around: it takes a Jira ticket, or a no-ticket item, from research to a hand-off for review, then commits it, opens draft PRs, pulls in the latest main and shows the board. It ships in this repository's [`plugin/`](../plugin/README.md) folder, from the marketplace `workbench` at the repository's root, and works with Workbench or without it.

The plugin is generic. What a team does its own way (its repos and their checks, its QA environment, its reviewer, its standards) comes from a **team pack**: another plugin, or a folder, that holds the team's config and reference text. Without one, the plugin runs on its defaults and falls back to built-in steps.

The examples use the vocabulary of [contracts.md › Fixtures](contracts.md#7-fixtures): the team Acme, the repos `api`, `web` and `worker` of the GitHub organization `acme`, the ticket `PROJ-123`, the dev env `dev`, and Acme's team pack `ticket-acme` in its marketplace `acme-plugins`.

## Install

You need Claude Code, git, jq and wtg: a ticket's work happens in a wtg space, so no ticket runs without wtg (`go install github.com/geoffamey/wtg@latest`), and wtg's config must keep its repos and spaces where this plugin does ([Prerequisites](#prerequisites)). gh and twg turn on more.

```sh
claude plugin marketplace add https://github.com/svadlamudi/workbench
claude plugin install ticket@workbench
```

or, in one step, `claude plugin install ticket --marketplace https://github.com/svadlamudi/workbench`. Then, in a Claude Code session, run `/ticket:setup`: it asks for your branch prefix, your clones' folder, the team pack and Workbench's URL, writes your config, checks the prerequisites and says what each missing one turns off, installs the `ticket` command for your terminal, and prints the Workbench settings that use the plugin. Run it again at any time: it changes only what you change. `/ticket:setup --check` writes nothing.

To add a team pack, install it as its team says, then run `/ticket:setup` and pick it as the team.

## The skills and the tools

| Skill | What it does |
| --- | --- |
| `/ticket:ticket KEY` | Takes the ticket from research to a hand-off for review: the plan and its gate, the workspace, a failing test first, the change, before and after evidence, the review passes, the hand-off. It never commits, pushes or opens a PR. |
| `/ticket:commit KEY` | Commits each repo of the ticket: small commits in a granular repo, one commit elsewhere. |
| `/ticket:draft-pr KEY` | Pushes and opens a draft PR per repo, its body from the hand-off, and watches CI. |
| `/ticket:pull-main KEY repo=strategy[,push]…` | Pulls the latest `origin/main` into the ticket's branches, each repo as chosen. |
| `/ticket:review-local KEY` | Reviews the ticket's local changes with the team's reviewer, or the built-in review. |
| `/ticket:monitor-ci KEY` | Watches CI on the ticket's PRs and fixes the failures its change causes. |
| `/ticket:board` | Shows the board of your tickets, and refreshes it from GitHub and Jira. |
| `/ticket:setup` | Writes your config and checks what the plugin needs. |

The plugin's `bin/` is on the Bash tool's PATH while the plugin is enabled, so the skills run its two programs by name:

- **`ticket`**, the ticket tool: it keeps the ledger of your tickets, makes their workspaces, takes the dev env's lock, and reads the config (`ticket config`). It meets the contract of [contracts.md › The ticket tool](contracts.md#1-the-ticket-tool), so Workbench runs it too. `ticket help` lists its commands.
- **`ticket-check`**, the ticket check: it runs each changed repo's checks and a rules review of the change, and records how it went where Workbench's cards read it ([contracts.md › The ticket check](contracts.md#6-the-ticket-check)).

Outside Claude Code, `/ticket:setup` installs `~/.local/bin/ticket`, a small script that finds the installed plugin each time it runs and runs its `ticket`.

## With Workbench

Workbench runs the plugin's `ticket` as its ticket tool while `ticket_cli` is left out of its settings: it finds the plugin's folder in Claude Code's `installed_plugins.json` each time it runs the tool, so a plugin update needs no change ([configuration.md › `ticket_cli`](configuration.md#ticket_cli)). `-check-config` names the tool it found, and `-print-config` gives it the source `plugin`. A `ticket_cli` you set wins.

The tool keeps its own settings, which name the folders Workbench reads too. While the tool is the plugin's, Workbench takes them from `ticket config` wherever its own files leave them out, so they are set once, in the plugin's config:

| Workbench's setting | The plugin's key |
| --- | --- |
| `tickets_dir` | `tickets_dir` |
| `spaces_dir` | `spaces_dir` |
| `clones_dir` | `src_dir` |
| `docs_dir` | `docs_dir` |
| `ticket_cwd` | `session_dir` |
| `space_docs_folder` | `space.docs` |
| `space_local_files` | `space.local_files` |
| `granular_repos` | the repos whose `granular` is true |
| `dev_env.name` | `dev_env.name` |
| `checks` | each repo's `build`, repo by repo |

A value Workbench's config or profile sets wins. Workbench runs `ticket config` as it runs the tool's commands, through the login shell from the home folder, and runs it again in the background when a file it came from changes: those `ticket config --files --json` lists, else the user's config, `installed_plugins.json` (which a team pack's install or update changes) and the team's `team.json`. A value it would refuse in its own files (a relative folder, a reserved dev env name) is left out, and a `-check-config` problem. When `ticket config` fails (a team it cannot find, a value of the wrong type), Workbench keeps its own settings and built-in defaults for those keys, runs on, and tries again a minute later; `-check-config` counts it as a problem in the tool's words and exits 1, and `-print-config` gives each such key the source `plugin (failed: <the message's first line>)`; `-print-config` gives each value it took the source `plugin`, and `-check-config` lists them ([configuration.md › From the ticket plugin](configuration.md#from-the-ticket-plugin)). Workbench finds the plugin in `claude_config_dir`, `~/.claude` by default: set it when your Claude Code folder is elsewhere.

What Workbench's profile still needs is the operations that name the plugin's skills, which `/ticket:setup` prints:

```json
"operations": {
  "ticket": "/ticket:ticket",
  "approve": ["/ticket:commit", "/ticket:draft-pr"],
  "pull_main": "/ticket:pull-main",
  "board": "/ticket:board"
}
```

`review_round` and `pr_feedback` stay out: Workbench's built-in rounds hand their protocol to `/ticket:ticket`'s Review rounds. The [example profile](../examples/profile/README.md) names these skills.

## The config

The tool and the check read one config, inside Claude Code and when Workbench runs them outside it. It has three layers, merged deep: objects key by key, while arrays and plain values replace the layer before.

1. **The built-in defaults**, in `bin/ticket`.
2. **The team's** `team.json`, in the team's folder. The user config's `team` names it: a folder (`~` allowed; a relative one is in the user config's folder), or the name of an installed plugin, whose folder Claude Code's `installed_plugins.json` gives: the user-scope install updated last, else the project-scope one for the folder the tool runs in or the nearest folder above it. `TICKET_TEAM` overrides it, an absolute path or a plugin's name. With no team, the defaults alone; a team named but not found stops every command but `help`, `config --files` and `config --check`, which show why.
3. **The user's** `config.json`: `$TICKET_CONFIG`, else `$XDG_CONFIG_HOME/ticket/config.json`, else `~/.config/ticket/config.json`. `/ticket:setup` writes it.

Then single variables override single values, for tests: `TICKET_ROOT` the `tickets_dir`, `TICKET_SRC` the `src_dir`, `TICKET_CLONE_BASE` the `clone_base`, `TICKET_BRANCH_PREFIX` the `branch_prefix`, `TICKET_JIRA` the `jira.browse` and `TICKET_WORKBENCH` the `workbench.cli`.

In a path, a leading `~/` is the home folder, and `{src_dir}`, `{tickets_dir}` and `{team_dir}` are filled in, as is `{claude_dir}`, Claude Code's folder: `CLAUDE_CONFIG_DIR` when it is set, else the user config's `claude_dir`, else `~/.claude`. That folder's `plugins/installed_plugins.json` is where a team named as a plugin is looked up, and the `ticket` command finds the plugin there too. A relative `qa_env.adapter` or reference is in the team's folder. A file that isn't a JSON object, or whose `schema` isn't the number `1`, stops every command; a newer one, with the advice to update the plugin. A key of the wrong type, where a string belongs, takes a number or `true`/`false` as a string and `null` as `""`; a list or object there, or anything but an object where one belongs, stops every command but `help`, `config --files` and `config --check`, as do a `dev_env.name` that isn't lowercase letters and digits, an empty folder, and a relative adapter or reference with no team.

| Command | Prints |
| --- | --- |
| `ticket config` | the merged config, as JSON, with `team_dir` |
| `ticket config KEY` | one value, by its dotted path (`dev_env.name`): a string as it is, an array an item a line, an object as JSON, `true`/`false` and numbers as they are, nothing for `null` or a key that is not there, but `null` for an object set to none (`dev_env`) |
| `ticket config --files` | the files in use and the team's folder |
| `ticket config --files --json` | for Workbench, which stamps each file to tell when to run `ticket config` again: `{"user", "user_exists", "team", "team_dir", "team_json", "plugins", "claude_dir", "wtg_config", "git_config", "problem"}`. `user` is the user config's absolute path, `user_exists` whether it is there; `team` is the team as named (`null` for none); `team_dir` and `team_json` its folder and file, or where a team named as a path would be, `null` for a plugin that isn't installed; `plugins` the `installed_plugins.json` a plugin's team is looked up in; `claude_dir` Claude Code's folder; `wtg_config` wtg's config file (`null` without wtg); `git_config` the global git config files `branch_prefix` comes from when no layer sets it (else `[]`); `problem` the load problem, lines joined by newlines, or `null`. It exits 0 whenever it prints, a problem or not |
| `ticket config --check` | `config ok`, or a line per problem (the schema, the types, the team's folder, the adapter, `claude_dir`, wtg and its roots) and exit 1 |

### Keys

The layer is where a key belongs: the user's, the team's, or either.

| Key | Default | Layer | Meaning |
| --- | --- | --- | --- |
| `schema` | `1` | both | the config's version |
| `team` | none | user | the team pack: a folder, or an installed plugin's name |
| `branch_prefix` | your GitHub login, from `git config github.user`, else `$USER`, then `/` | user | a ticket's branch is `<branch_prefix><KEY>` |
| `src_dir` | `~/src` | user | the main clones, a folder per repo |
| `spaces_dir` | `{src_dir}/ws` | user | the tickets' workspaces, `<spaces_dir>/<KEY>` |
| `claude_dir` | none: `~/.claude` | user | Claude Code's folder, for a Claude Code that keeps it elsewhere; `CLAUDE_CONFIG_DIR` overrides it, and a relative one is in the user config's folder |
| `tickets_dir` | `{claude_dir}/tickets` | user | the ledger |
| `docs_dir` | `{tickets_dir}/docs` | either | the no-ticket items' briefs, and the docs of a ticket without a workspace |
| `session_dir` | `{src_dir}` | either | where a ticket's session runs |
| `node_bin` | none | user | a folder put first on PATH for the checks that run node |
| `obsidian_board` | none | user | the note `board --obsidian` writes |
| `user_references` | `[]` | user | your own reference files, read after the team's and winning over them: absolute, `~/`, or in the user config's folder |
| `workbench.url` | `http://localhost:7878` | user | Workbench's address, for the links in reports |
| `workbench.cli` | `~/.local/bin/workbench` | user | the `workbench` command |
| `clone_base` | none | either | where `space` clones a repo you have no clone of: `<clone_base>/<repo>.git`; none, and `space` stops and says so |
| `github_org` | none | team | the repos' organization, for `gh -R <org>/<repo>` |
| `jira.browse` | none | team | an issue's link is `<browse>/<KEY>`: `https://example.atlassian.net/browse` |
| `jira.merged_statuses` | `[]` | team | the Jira statuses that mean merged and waiting for a release: `["Ready to Ship"]` |
| `brief_ref` | `{docs_dir}/{key}-brief.md` | team | what a no-ticket item's entry points at in place of an issue |
| `space.docs` | `ticket-docs` | team | the docs folder at a workspace's root |
| `space.captures` | `qa` | team | the QA captures' folder, in the docs folder |
| `space.local_files` | `["ticket-docs/"]` | team | paths a workspace holds that are never counted as changes or committed: one ending in `/` a folder, any other a file |
| `space.links` | `{}` | team | links `space` makes in a workspace, `{"<path in the space>": "<target>"}`, where the folder is there and the link is not |
| `repos.<name>` | none | team | each repo's `checks` and `rules` ([Checks](#checks)), `granular` (small commits that each build), `deploy` (how to deploy it, in words for the skill), and `build` (the one command Workbench's build check runs after Break up changes, or `"off"`: [configuration.md › `checks`](configuration.md#checks)) |
| `order` | `[]` | team | the repos in dependency order, for implementing and deploying: `["api", "worker", "web"]` |
| `go.common_repo` | none | team | a shared Go module: `ticket gowork` builds a repo with it when the ticket changes both |
| `dev_env` | `{"name": "dev"}` | either | the shared dev env; `null` in the last layer to set it means the team has none: `lock`, `unlock`, `queue`, `devenv` and `deploy` stop, saying so, `board` leaves it out and `ticket config dev_env` prints `null` |
| `dev_env.name` | `dev` | user | the shared dev env's name: its lock `<name>.lock`, its queue, `<name>.json`, the ledger's `deploy.<name>` and the command `ticket <name>` |
| `dev_env.hosts` | none | team | the dev env's hosts, a pattern of `{env}` and `{app}`: `{env}-{app}.dev.example.com` |
| `qa_env.default` | `none` | team | where a ticket's QA runs: `sandbox` (an ephemeral env of its own), `dev` (the shared one, under its lock) or `none` (tests alone) |
| `qa_env.adapter` | none | team | the ephemeral env's adapter, a program in the team's folder ([The QA env](#the-qa-env)) |
| `tools.<role>` | none | team | the skill each role calls ([The tools](#the-tools)) |
| `review.heavy` | `[]` | team | the areas of the code whose changes call for a heavier review: `["invoices", "auth"]` |
| `review.model` | `claude-opus-5-5` | team | the model of the check's rules review |
| `review.style_guide` | none | team | the team's style guide, a file or a glob (the newest by version), `{plugins}` being Claude Code's plugin cache |
| `review.style_sections` | `[]` | team | `[{"files": "<regex>", "from": "<line>", "to": "<line>"}]`: send the rules review only the guide's lines from `from` up to `to` for a change whose files match |
| `review.code_rules` | three rules: self-documenting code, no change narration, the file's own idiom | team | the numbered rules of the rules review, after the repo's rules and the style guide |
| `review.extra_code_rules` | `[]` | user | more rules of the rules review, numbered after `review.code_rules`: as arrays replace in the merge, this is how you add rules of your own without replacing the team's; any layer may set it |
| `review.undeclared_repos` | `"review"` | team | a changed repo the team doesn't declare under `repos`: `review` gives it a rules review of all its changed files; `skip` leaves it out of the check and its fingerprint |
| `references` | `[]` | team | the team's reference files, in its folder, which `/ticket:ticket` reads as it starts |

### Checks

Each repo's `checks` run in the ticket check, by stage: `gate` (it builds), then `lint`, then `test`. A check:

```json
{"stage": "test", "name": "go test on changed packages", "files": "\\.go$", "run": "{team_dir}/checks/go-test.sh",
 "dir": "", "go": true, "node": false, "lock": "api-db", "timeout": 900, "headed": false}
```

| Field | Meaning |
| --- | --- |
| `stage` | `gate`, `lint` or `test` |
| `name` | the finding's heading |
| `files` | a regex: the check runs when a changed file that is still there matches it |
| `run` | a command, run with `bash -c` and no stdin; `{team_dir}/checks/<name>.sh` runs a script of the team's (`{team_dir}` becomes `"$TEAM_DIR"`, quoted, so leave it unquoted) |
| `dir` | the folder in the worktree it runs from; the worktree's root by default |
| `go` | export `GOWORK` from `ticket gowork`, so that the repo builds as CI builds it |
| `node` | put `node_bin` first on PATH |
| `lock` | a named lock held while it runs, shared by every ticket: for a test database, say |
| `timeout` | whole seconds, after which the check and what it started are stopped; none by default. They are stopped too when `ticket-check` is, so no check outlives the run holding its locks |
| `headed` | `true` when the check writes its own `## ` headed findings (see below) |

A check gets `TICKET`, `REPO`, `WORKTREE`, `BASE` (the merge base with `origin/main`), `FILES` (the matching files, a line each, from `dir`), `STATE` (the ticket's state folder), `TICKETS_DIR`, `TICKET_CLI` and `TEAM_DIR`. Exit 0 passes. Exit 1 is a finding: the last 80 lines of its output, under `## [<repo>] <name>`. Exit 3 means it could not run, under `## [env] [<repo>] <name>`, and so do 126 and 127, a script that is missing or not executable. Any other exit is a finding. A `timeout` that isn't a whole number of seconds is an `[env]` finding of its own, and the check runs without one.

A check with `headed: true` writes its own findings, each a `## ` heading and its body: a heading other than its name, several findings, or one with no body. On any exit but 0, 126 and 127, `ticket-check` keeps its sections as they are, and puts lines it printed before the first under `## [env] [<repo>] <name>: stderr`, after them. Output with no `## ` line gets the usual heading. Without `headed`, the output is never read for headings.

A stage that passed is not run again for the same changes, the same checks and rules of their repos, the same code rules and the same scripts under the team's `checks/`: editing a check or updating the team pack runs it again.

A repo's `rules` say which diffs the rules review reads: `{"files": "<regex>", "exclude": "<regex of generated files>"}`, every changed file by default. The review reads the repo's own rules files (`CLAUDE.md`, `AGENTS.md`, `.claude/CLAUDE.md`), the style guide, then `review.code_rules`, then your own `review.extra_code_rules`.

### The tools

A team names the skill of each role it has its own of in `tools`. `/ticket:ticket` calls the skill when it is installed, and falls back otherwise, saying which it used:

| Role | Calls | Without one |
| --- | --- | --- |
| `reviewer` | each pass's review, through `/ticket:review-local` | a fresh, blind review agent with the engineer's and the security checklists |
| `hunt` | the edge-case hunt, from the medium review effort up | no hunt: the pass records it as not run |
| `qa` | the independent QA of each pass | a fresh QA agent |
| `style` | the team's style guide | the repos' own rules files |
| `plan`, `ideate`, `handoff` | the team's way of planning, shaping and handing off | the steps written into `/ticket:ticket` |
| `audit` | an independent audit of the plan before the gate, at plan effort Max | two fresh general-purpose agents: a design critic and a fact checker |
| `context` | the team's internal data | none: Jira through twg, and the evidence it cannot gather marked so |

A role's value is a skill's full name, `<plugin>:<skill>`: `"reviewer": "acme-review:reviewer"`.

## The QA env

Where `/ticket:ticket` proves a change runs is the team's `qa_env.default`, or a `QA env:` line after the key that names `sandbox` or the dev env:

- **`dev`, the shared env.** One environment that the tickets deploy to in turn, under the tool's lock: `ticket lock KEY --wait forever`, `ticket unlock KEY` and the queue ([contracts.md › The dev env's lock](contracts.md#3-the-dev-envs-lock)). Its name is `dev_env.name`; `ticket deploy KEY APP` records what is on it.
- **`sandbox`, an ephemeral env per ticket**, made and deleted through the team's adapter.
- **`none`**: no running env. The skill verifies by tests and marks each criterion that needs a running build `UNVERIFIED`.

### The adapter

`ticket sandbox KEY COMMAND…` and `ticket sandboxes` run the adapter, `qa_env.adapter`, in the tool's place with the same arguments, `TICKET_CLI` set to the tool's path. Without one, they say the team has none. The adapter takes:

| Command | Does |
| --- | --- |
| `sandbox KEY create [options]` | makes the ticket's env and records it in the ticket's entry |
| `sandbox KEY [status]` | prints its state, its addresses and what is deployed |
| `sandbox KEY wait [--timeout MIN]` | waits until it is ready |
| `sandbox KEY deploy APP…` | puts the builds of the ticket's worktrees on it |
| `sandbox KEY creds` | prints where its logins are kept |
| `sandbox KEY ssh HOST [COMMAND…]` | runs a command on one of its hosts |
| `sandbox KEY extend [--days N]` | keeps it longer |
| `sandbox KEY delete [--for-clean]` | deletes it and forgets it |
| `sandboxes` | lists every ticket's env |

The adapter keeps the env in the ticket's entry as `sandbox`: `{"id": …, "state": …, "expires": …}` and whatever else it needs. `ticket clean` runs `<adapter> sandbox KEY delete --for-clean` when the entry has a `sandbox`, and says the env stays when that fails. An adapter in bash may `TICKET_LIB=1 source "$TICKET_CLI"`: that defines the tool's config and functions (`file`, `save`, `require`, `die` and the rest) and returns before running a command. An adapter may also tell Workbench's Env tab of the env with `workbench env KEY set` ([contracts.md › Environments](contracts.md#environments)).

## Team packs

A team pack is a plugin that holds a team's config: its repos and their checks, its QA env, the skills of its roles, and the reference text its sessions read. It holds no copy of the workflow, so a core update reaches every team.

```
ticket-acme/
  .claude-plugin/plugin.json      # name, version, dependencies
  team.json                       # the team's keys
  references/*.md                 # what a session should know: the repos, the deploys, the QA env
  checks/*.sh                     # the checks team.json runs as {team_dir}/checks/<name>.sh
  bin/ticket-sandbox-acme         # the QA env adapter, if the team has an ephemeral env
  README.md
```

Its manifest depends on the core and on the plugins of its roles, so that installing the pack installs them:

```json
{
  "name": "ticket-acme",
  "version": "0.1.0",
  "description": "Acme's team pack for the ticket plugin: its repos, checks, QA env and reviewer.",
  "dependencies": [
    {"name": "ticket", "marketplace": "workbench", "version": ">=0.1.0"},
    "acme-review",
    "acme-standards"
  ]
}
```

A dependency is a name, `name@marketplace`, or `{"name", "marketplace", "version"}`, `version` being a semver range. A bare name is a plugin of the pack's own marketplace, here `acme-plugins`. The core is of another marketplace, `workbench`, so the pack's marketplace must allow it:

```json
{
  "name": "acme-plugins",
  "owner": {"name": "Acme"},
  "allowCrossMarketplaceDependenciesOn": ["workbench"],
  "plugins": [{"name": "ticket-acme", "source": "./ticket-acme"}]
}
```

Without `allowCrossMarketplaceDependenciesOn`, the pack installs but fails to load. A user adds both marketplaces, `workbench` and the team's, then installs the pack.

Write one in this order:

1. Copy [`plugin/examples/acme`](../plugin/examples/acme), the Acme team, into a folder of your own.
2. Edit `team.json`: `github_org`, `jira`, `order`, then each repo's `checks` and `rules`. Start a check from the command your CI runs on that repo, held to the changed files through `FILES` where the tool allows.
3. Write the reference text a session needs and the code doesn't say, in `references/`, and list the files in `references`. Name the skills a reference serves, as `/ticket:<name>`, within its first five lines (see [References](#references)).
4. Name your skills in `tools`. Leave out a role you have no skill for: its fallback runs.
5. For an ephemeral QA env, write the adapter to [The adapter](#the-adapter), and set `qa_env.adapter` and `qa_env.default`.
6. Try it before you publish it: set `team` to the folder (`ticket config --check`, then `ticket config`), run `ticket-check` on a ticket of yours, and run one ticket through `/ticket:ticket`.
7. Add `.claude-plugin/plugin.json`, publish it in your team's marketplace with `workbench` in its `allowCrossMarketplaceDependenciesOn`, install it, and set `team` to its name with `/ticket:setup`.

A team's values stay in its pack. The core holds no team's names, hosts or repos.

### References

A reference names the skills it serves, as `/ticket:<name>`, within its first five lines:

```markdown
# Acme's deploys

For /ticket:ticket and /ticket:pull-main: how api, web and worker reach the dev env.
```

`/ticket:ticket` reads every reference in full. The other skills (`/ticket:commit`, `/ticket:draft-pr`, `/ticket:pull-main`, `/ticket:review-local`, `/ticket:board`, `/ticket:monitor-ci`) read only the first five lines of each, and read in full only the references that name them or name no skill. A reference that names no skill is read in full by every skill.

## Prerequisites

| Program | Without it |
| --- | --- |
| git, jq | nothing works |
| gh, signed in | no clones over GitHub, no PRs, no CI; `board --refresh` keeps old PR states |
| twg, signed in | no Jira: only no-ticket items work |
| wtg | no workspaces, so no ticket: `ticket space` stops. Install it with `go install github.com/geoffamey/wtg@latest`. Its config (`$WTG_CONFIG`, else `~/.config/wtg/config.toml`) must set `discovery.root_dir` to `src_dir` and `spaces.root_dir` to `spaces_dir`; its defaults, `~/repos` and `~/spaces`, aren't the plugin's, and `ticket space` and `ticket config --check` say when the two differ. `/ticket:setup` sets them |
| `workbench` | no review rounds, comments, walkthroughs or Env tab: the skills take their paths without Workbench |
| the team's adapter | no sandbox |
| the skills of `tools` | each role's fallback |

## Updates

`claude plugin update ticket@workbench` installs a new version in a folder of its own. It never writes the user's config or a team's `team.json`. The tool is replaced whole, never written over, so a `ticket lock --wait` that runs through an update goes on with the version it started with. Workbench and `~/.local/bin/ticket` find the new folder on their next run.

Every change to the plugin bumps `version` in `.claude-plugin/plugin.json`, however small. Claude Code keeps an install in a folder per version, so a change released under the same version is written over the files in that folder, and a long `ticket lock --wait` or `ticket sandbox KEY wait`, which bash reads as it runs, reads on into the new file mid-function. A team pack's dependency on the core (`>=0.1.0`) needs no change for a bump.
