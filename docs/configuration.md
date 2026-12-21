# Configuration

Workbench reads its settings from two files as it starts: `config.json`, which holds the machine and the state Workbench keeps, and `profile.json`, which holds your workflow: your ticket tool, your Jira workflow, the dev environment your tickets deploy to, what a ticket's Claude session is asked to do and how its PRs are announced. Every setting has a default. With none set Workbench is a code browser, editor and review tool with terminals and agents; each integration that needs a setting stays off until you set it ([Feature gating](#feature-gating)). Restart Workbench after editing either file.

[`examples/profile`](../examples/profile/README.md) configures every integration for a fictional team, Acme ([An example](#an-example-the-acme-profile)), and [contracts.md](contracts.md) says what Workbench expects of the tools and files these settings point at.

## Files and precedence

| File | Holds | Workbench writes it |
| --- | --- | --- |
| `~/.config/workbench/config.json`, or the file `-config` names | the state (`listen`, `password`, `secret`, `projects`, `discover`, `hidden`), the machine's keys, and any setting | the first start creates it; then Workbench writes the state keys alone, key by key, every other key kept with its value and in its order, and `day_start` when Today's settings change it |
| `<profile_dir>/profile.json`, by default `~/.config/workbench/profile/profile.json` | settings, none of the keys `config.json` keeps to itself | never |
| `<profile_dir>/texts/<id>.md` | a text that replaces a built-in one ([Texts](#texts-and-their-ids)) | never |
| `<profile_dir>/prompts/<name>.md` | an operation's prompt ([Session operations](#session-operations)) | never |

- **Precedence**, key by key at the top level: the built-in default, then `profile.json`, then `config.json`. A block, an object such as `dev_env` or `operations`, is replaced whole and never merged: a `config.json` that sets `jira_workflow` replaces the profile's.
- **The profile folder** is `profile_dir`, else the folder `profile` beside `config.json`. A folder that is not there is no profile; a path that is there but no folder stops the start. The start logs the profile it read (`profile file=…`), or `no profile`.
- **`profile.json` is read strictly.** A key no setting has, at any depth (a typo such as `dev_env.windws`), a setting written twice (in any case: `space_docs_folder` and `Space_Docs_Folder`), or one of the keys `config.json` keeps to itself stops the start, naming the file and the key: `listen`, `public_url`, `password`, `secret`, `projects`, `discover`, `hidden`, `hosts`, `allow_remote_terminals`, `tmux_socket`, `max_gopls`, `day_start` and `profile_dir`.
- **`config.json` is read leniently.** A key no setting has, at any depth, is ignored with a warning (`config: unknown key "x" is ignored`); `-check-config` reports it. A setting written twice, in any case, takes the last value in the file, with a warning, and `-check-config` reports it too. Workbench's own writes of the file never add a second spelling: a state key written in another case is replaced where it is.
- **Every value is checked** as Workbench starts: each setting, template, text and prompt file. The first problem stops the start with the file, the key and what would do; `workbench -check-config` lists every problem it finds without starting ([Command line](#command-line)): each key of `profile.json` that does not read, then the values of all the keys that do, each operation and each part of `dev_env` and `texts` on a line of its own (a block of Jira statuses, `pr_announce` or `examples` reports its first).
- **Paths** take `~` for the home folder, and must be absolute. `<data>` below is Workbench's data folder, `$XDG_DATA_HOME/workbench`, else `~/.local/share/workbench`.
- **The commands that only look** (`workbench walkthrough`, `workbench review`, `workbench captures`, and the agents' gate `workbench agent-read`), and `-print-config` and `-print-prompt`, read the same two files (the config that `WORKBENCH_CONFIG`, or for the flags `-config`, names, else the default one) and write nothing. A `profile.json` that a start would refuse for its keys (one that does not parse, a key written twice, a key no setting has or one `config.json` keeps) stops them too, naming the file, rather than leaving its settings out; they check no value.

## Settings

Each setting below gives its type, its default and what it does. Unless it says *config.json only*, it may sit in either file.

### The server

#### `listen`

Address, *config.json only*. Default `127.0.0.1:7878`, which the first start writes. The address the server listens on. A loopback address keeps the terminals, the ticket routes, the dashboard's agent, the walkthrough generator and editing on; any other turns them off unless `allow_remote_terminals` is set. Use `0.0.0.0:7878` to reach Workbench from another machine.

#### `public_url`

URL, *config.json only*. Default: the host name and the listen port. The base of the links Workbench prints, such as `workbench tour`'s, for example `http://devbox:7878`. Its host is one the server answers to.

#### `password`, `secret`

Strings, *config.json only*, generated on the first start. The login password, and the key of the session cookie's HMAC. Changing the password signs every session out. `workbench -print-password` prints it.

#### `hosts`

List of host names, *config.json only*. Default none. More names the server answers to, besides `127.0.0.1`, `localhost` and `[::1]` on the listen port and the `public_url` host; a name without a port means the listen port, for example `devbox`. A request naming any other host gets 421.

#### `allow_remote_terminals`

Boolean, *config.json only*. Default `false`. Turns the terminals and what goes with them (the ticket routes, the dashboard's agent, the walkthrough generator, editing) on while `listen` is not a loopback address. A terminal turns the password into shell access.

#### `max_gopls`

Number, *config.json only*. Default 3. How many gopls processes run at once.

#### `tmux_socket`

Name, *config.json only*. Default `workbench`, or `codebrowse` while a tmux server still answers on that socket of before the rename ([Installing › Renamed from codebrowse](guide/install.md#renamed-from-codebrowse)). The `tmux -L` socket of the terminals' server.

#### `day_start`

`HH:MM`, *config.json only*. Default `08:00`. When a day starts, local time, from `00:00` to `11:59`: Today's day, its yesterday and the task lists turn over then. Today's settings change it while Workbench runs, writing this key alone into the file. Any other value keeps Workbench from starting.

#### `profile_dir`

Absolute path, *config.json only*. Default: the folder `profile` beside `config.json`. The profile's folder: `profile.json`, `texts/` and `prompts/`.

### Projects

#### `projects`

List, *config.json only*. Projects added by hand, through the project menu or this file: `{"id": "myproject", "name": "myproject", "path": "/home/me/code/myproject"}`, with `"show_ignored": true` once the project menu shows its hidden and ignored files again.

#### `discover`

List of globs, *config.json only*. Default none. Every directory a glob matches becomes a project, such as `~/code/*`; they are looked for every 10 seconds. The folders of `spaces_dir` (ticket workspaces, task and ask spaces) are found whatever the globs say.

#### `hidden`

List of paths, *config.json only*. The discovered directories you removed from the project list.

### Folders and the shell

#### `login_shell`

Path. Default: `$SHELL` when it is an absolute path to an executable file named `sh`, `bash`, `zsh`, `ksh` or `dash`, else `/bin/sh`. The shell Workbench runs programs through as a login shell (`-lc`, and `-lic` for claude and codex, which read the shell's interactive files too), so that the ticket tool, `twg`, `gh`, `claude` and `codex` resolve on your login PATH as they do in a terminal; and the shell its terminals start. The programs' PATH gets `~/go/bin` too. A value that is not one of those shells keeps Workbench from starting: others take neither flag. Example: `/bin/sh`.

#### `clones_dir`

Path. Default: none, or the [ticket plugin](#from-the-ticket-plugin)'s `src_dir`. The folder of your main clones, `<clones_dir>/<repo>`: Create Workspace and Code tasks offer them, ask spaces take worktrees of them and fetch PRs into them, the refresh looks up a ticket's PRs on GitHub through the `origin` of a repo's clone when the ledger records no worktree of it, resumed conversations may run in it, and the agents' GitHub cards know its repos. Unset, Workbench knows no main clones: the dialogs that pick repos say `Set clones_dir to pick repos`, Create Workspace refuses with `Workbench knows no main clones: set clones_dir to the folder that holds them`, the refresh warns `no clone of api known: set clones_dir (docs/configuration.md#clones_dir)` for a repo whose worktree is gone, and a resumed conversation may run in `spaces_dir` and the projects' folders. A folder Workbench cannot read gets a warning at start. Example: `~/code`.

#### `spaces_dir`

Path. Default `<data>/spaces`, or the [ticket plugin](#from-the-ticket-plugin)'s `spaces_dir`. The workspaces Workbench and the ticket tool make: a ticket's, `<spaces_dir>/<KEY>`, with a worktree per repo and its docs folder; a task space, `task-<slug>`; the ask spaces, `pr-<repo>-<n>` and `main`. Every folder in it is a project. Example: `~/code/spaces`.

#### `ticket_cwd`

Path. Default `~`, or the [ticket plugin](#from-the-ticket-plugin)'s `session_dir`. Where a ticket session starts, before it moves into its workspace, and where the dashboard's agent runs its turns beside the board. It must exist when a ticket session starts.

#### `docs_dir`

Path. Default `<data>/docs`, or the [ticket plugin](#from-the-ticket-plugin)'s `docs_dir`; made with its parents by the first file Workbench writes there; a `docs_dir` you set is made that way only in a folder that is there, so that a clone that holds it and is gone is not made again as an empty folder (the write fails with `cannot make docs_dir …`). The no-ticket items' briefs, `<key>-brief.md`, which outlive their workspaces; the docs of a ticket without a workspace (its plans, QA reports, hand-off and review rounds, [contracts.md › Ticket docs](contracts.md#4-ticket-docs-and-captures)); and the images pasted into Workbench, `<docs_dir>/attachments/<YYYY-MM-DD>/<hash>.<ext>`, beside a `.gitignore` that keeps them out of the commits of a repo the folder may sit in. The Markdown files right in it open and save from every workspace. Example: `~/notes/docs`.

#### `artifact_dirs`

List of paths. Default: the temp folder, `/tmp`, its link resolved (`/private/tmp` on macOS). The folders whose QA captures the Artifacts tab lists, in order, after the ticket workspace's `<docs folder>/qa`: `~` is expanded, relative folders and repeats are dropped, and 8 are read at most. A capture of an earlier folder hides one of the same name in a later folder, and in a folder anyone may write in, such as `/tmp`, only your own files count. The temp folder keeps no capture for good: macOS empties it at boot and deletes the files there untouched for 3 days, and Linux clears it at boot or after 10 days, as its distribution sets up `systemd-tmpfiles`. A folder macOS guards with a prompt, such as `~/Downloads`, is read only when it is listed here, and each new build of Workbench must be allowed through the prompt again; `workbench captures` moves the captures saved there into their workspaces instead. Example: `["~/captures"]`.

#### `claude_sessions_dir`, `claude_projects_dir`

Paths. Defaults `~/.claude/sessions` and `~/.claude/projects`. Claude Code's own registry of its live sessions and its transcripts, which the board reads.

### The ticket tool and the ledger

#### `ticket_cli`

Path. Default: the installed ticket plugin's `bin/ticket`, else none, and the ticket tool is off. The program that keeps the ticket ledger, which the dashboard runs to refresh, move, clean up and archive tickets, to make no-ticket items, workspaces and the board's records of PRs, and to change the dev env's lock and queue. Workbench runs it through the login shell, from the home folder, one command at a time, as [contracts.md › The ticket tool](contracts.md#1-the-ticket-tool) says. Its file name is the name Workbench shows its commands by (`tix clean PROJ-123`, the plugin's `ticket clean PROJ-123`). Without a tool, every route that needs it answers 503 `the ticket tool is off: set ticket_cli (docs/configuration.md#ticket_cli)`, the page hides what runs it, and a refresh only fetches Jira; a review round, an approval or a round of PR feedback still reaches its session, and the ledger is left as it is (no `set`). Example: `~/bin/tix`.

Left out of both files, it is the `bin/ticket` of the [ticket plugin](ticket-plugin.md) when Claude Code has it installed: of the user-scope installs of a plugin named `ticket` in `<claude_config_dir>/plugins/installed_plugins.json`, from any marketplace, whose `bin/ticket` is an executable file, the one updated last (`lastUpdated`). Each version of a plugin installs in a folder of its own, so Workbench looks the tool up each time it runs it, reading the file again once it changes: a plugin installed, updated or removed while Workbench runs counts at its next command, with no restart. A `ticket_cli` that either file sets wins, and one set to `""` keeps the ticket tool off with the plugin installed. `-print-config` gives the plugin's tool the source `plugin`, and `-check-config` names it, or says that no plugin is installed and the ticket tool is off.

##### From the ticket plugin

The plugin's tool keeps settings of its own, which name the same folders. While the ticket tool is the plugin's (`ticket_cli` left out), Workbench takes from `<plugin>/bin/ticket config`, the plugin's merged config, each of these that neither file sets and the built-in defaults leave out:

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
| `dev_env` | `dev_env.name`, the rest of `dev_env` keeping Workbench's defaults; a `dev_env` of `null` is no dev env |
| `checks` | each repo's `build`, repo by repo |

A setting either file sets wins, even set empty, as for `ticket_cli`; a `ticket_cli` you set takes none of the plugin's config. `checks` alone is merged repo by repo: a repo the profile or the config names takes their command, and the plugin's `build` fills in the others.

Workbench runs `ticket config` as it runs every command of the ticket tool ([contracts.md › How Workbench runs it](contracts.md#how-workbench-runs-it)): through the login shell, in the terminals' environment, from the home folder, so that it reads the files the tool itself reads; a `TICKET_*` variable of Workbench's own process does not reach it. A run has 10 seconds, after which its process group gets SIGTERM and its output is closed 2 seconds later, whatever children of it still hold it; Workbench reads at most 1 MB of its output and keeps the first 20 lines of its stderr. The first read waits for the first run; every later read answers at once with the last result, while a run in the background replaces it when:

- a file it came from changed (its time or size): the files `ticket config --files --json`, run first, names as `user` (the user's config), `team_json` (the team's `team.json`) and `plugins` (the `installed_plugins.json` a team pack is found in), which it lists even for a config that fails. For a tool older than that option, Workbench watches `~/.config/ticket/config.json`, `~/.claude/plugins/installed_plugins.json` and `<claude_config_dir>/plugins/installed_plugins.json` (which a team pack's install or update changes), and the `team.json` of the last config's `team_dir`;
- the last run failed a minute ago or more, its files unchanged;
- the plugin is updated, which installs its tool in a new folder.

Workbench leaves out a value it would refuse in its own files, and `-check-config` counts each as a problem: a folder that is not an absolute path (`~` for the home folder), a `space.docs` that is no folder's name, a `space.local_files` entry that is absolute or goes up, a repo name GitHub would not take, and a dev env name that is not one such as `dev` or is reserved (`sessions`, `archive`, an `nt-` key). A `session_dir` that is not a folder leaves ticket sessions starting in `~`, which `-check-config` says.

A `ticket config` that exits non-zero, or runs out of time, means the plugin's setup is broken: a team it names that cannot be found, or a value of the wrong type. Workbench then keeps its own settings and built-in defaults for every one of these keys, and runs it again a minute later; a start logs the failure and goes on, and the server runs as before. `-check-config` counts it as a problem, in the tool's words, and exits 1. `-print-config` gives each value Workbench takes the source `plugin`, and each key it would have taken from a failed `ticket config` the source `plugin (failed: <the first line of its message>)`; `-check-config` lists the keys it took.

Two of the plugin's defaults change Workbench's own when you install it and set neither key. The plugin's dev env is named `dev`, so Workbench's dev env is on, named `dev`: the Queue view, the lock's chips and Today's rows show, and ticket sessions take the lock with `ticket lock`. Set `dev_env` to `null`, in Workbench's files or in the plugin's config, to keep it off; Workbench takes the plugin's `null` as no dev env, the queue off, from the source `plugin`. Or name yours in the plugin's config. And the plugin's `space.local_files` is `["ticket-docs/"]`, so Workbench treats a `ticket-docs/` folder in a repo's worktree as local: Pull in latest main leaves it out of the repo's uncommitted files, and the built-in approval and pull prompts never commit or stash it. Set `space_local_files` to keep Workbench's own list.

#### `tickets_dir`

Path. Default `<data>/tickets`, or the [ticket plugin](#from-the-ticket-plugin)'s `tickets_dir`. The ledger the ticket tool writes, a `<KEY>.json` per ticket with the files beside it ([contracts.md › The ledger](contracts.md#2-the-ledger)). Workbench passes the tool no folder: its own settings name this folder, `spaces_dir` and `clones_dir` too ([contracts.md › How Workbench runs it](contracts.md#how-workbench-runs-it)). A folder that is not there holds no tickets. One Workbench may not read, or one gone once it held tickets, is warned of (`journal: cannot read the ticket ledger`), and the journal records nothing until it can read it again. Example: `~/tickets`.

#### `ticket_reads`

List of commands. Default none. The ticket tool's commands that only read, which the dashboard's agent may run: each is an allow rule `Bash(<ticket_cli> <read>)` of its Claude turns, and named in the agents' prompts. At most 16, each words and options of 64 bytes at most (`board --json`, never a shell's characters). It needs `ticket_cli`. Example: `["board", "board --json", "ls", "queue"]`.

#### `refresh_every`

Duration. Default: never. How often the dashboard refreshes in the background, as Refresh does, closing out merged tickets done in Jira unless [`auto_close_out`](#auto_close_out) is off: a Go duration of at least `5m`, for example `30m`; the first background refresh runs a minute after Workbench starts. Empty or a zero duration such as `0` means never; a value shorter than `5m`, or one that is not a duration, keeps Workbench from starting.

#### `brief_ref`

Template of `{key}` and `{brief}`, 200 bytes at most. Default `{brief}`, the brief's `~` path. What a new no-ticket item's `start <key> --title T --jira <ref>` passes as its `--jira`, for the ticket tool to record where a Jira ticket has its issue's link. Example: `notes/{key}-brief.md`.

#### `ticket_command`

Argv. Default: none. Runs in a tmux pane in place of Claude Code for a new ticket session, with `{key}`, `{session_id}` and `{prompt}` filled into each element, and in place of `claude --resume` for a resumed one (with an empty `{prompt}`). Meant for testing, with a stand-in for claude.

### Ticket workspaces

#### `space_docs_folder`

Folder name. Default `ticket-docs`, or the [ticket plugin](#from-the-ticket-plugin)'s `space.docs`. The folder of a ticket's documents in its workspace, `<spaces_dir>/<KEY>/<space_docs_folder>`, beside the repos' worktrees: its plans, QA reports, hand-off and review rounds, and in fixed subfolders its QA captures (`qa`), the annotated copies of the review's comments on them (`attachments`) and its walkthroughs (`walkthroughs`). One folder's name: letters, digits, dots, dashes and underscores, starting with a letter or a digit, 64 at most. Pick a name no repo of the workspace has.

#### `space_local_files`

List of paths. Default none, or the [ticket plugin](#from-the-ticket-plugin)'s `space.local_files`. What a ticket workspace adds to its repos' worktrees, which is no part of the work: Pull in latest main leaves these out of a repo's uncommitted files, and the built-in approval and pull prompts tell the session never to commit or stash them. Each is a slash path relative to the repo, matched exactly, or a folder ending in `/`, matched with everything under it; 32 at most, none starting with `/` or going up. Example: `["web/node_modules", "go.work", "go.work.sum"]`. The workspace's docs folder sits beside the worktrees, not in them, and needs no entry.

#### `granular_repos`

List of repo names. Default none, or the repos the [ticket plugin](#from-the-ticket-plugin)'s config marks `granular`. The repos whose history keeps small commits: Pull in latest main starts their row on Merge rather than Rebase, so that the branch's commits are never rewritten, an approval takes changes into their commits as a follow-up commit rather than an amend, and the built-in approval prompt has the session commit them in small steps that each build. A repo is matched by its `origin`'s name on GitHub, else by its name in the ledger, ignoring case. A name GitHub would not take (letters, digits, `.`, `_` and `-`) keeps Workbench from starting. Example: `["api", "worker"]`.

### The build check

Once Break up changes has made a stack's groups, Workbench checks that each group builds, as the Stacks tab shows: a strip at the top of its list while the check runs, then each group's result on its row and in its detail (the command's last lines, and Open output for the whole of it). A group of a Stacked stack is checked in the stack's order, on the groups before it; the groups of a Separate stack two at a time. Each repo runs one command, through the login shell, in the group's worktree. A command that fails is run again once on the commit the stack forks from: one that fails there too says "fails on main as well". A result is kept beside the config (`stackchecks/<KEY>.json`), with the commit it checked, and goes stale once the branch moves on; Re-run checks a group again. Nothing re-runs by itself, and a result says the group builds, never that it works.

#### `checks`

Object of repo name → command, or `"off"`. Default: none, or each repo's `build` in the [ticket plugin](#from-the-ticket-plugin)'s config, the profile's and the config's entries winning repo by repo. The build check's command for a repo, by its name in the stack, ignoring case: one line of 1000 bytes at most, run with `/bin/sh -c` through the login shell; `"off"` checks nothing in that repo. The command lives in your settings, never in a file of the repo. A repo with no entry gets one from its files: `go.mod` → `go build -o /dev/null ./... && go vet ./...`; `package.json` → its `typecheck` script, else its `build`, run by the package manager its lock file names (pnpm, yarn, bun, else npm), and skipped, saying "dependencies not installed", while it has no `node_modules`; `Cargo.toml` → `cargo check --all-targets`; anything else is not checked ("no build command"). At most 64 repos. Example: `{"api": "make typecheck", "docs": "off"}`.

#### `check_parallel`

Number, 1 to 8. Default `2`. How many groups of a Separate stack the build check runs at once. A Stacked stack runs one group at a time, in order.

#### `check_timeout`

Duration, `10s` to `30m`. Default `5m`. How long one command of the build check may run: past it, its process group gets SIGTERM and, 5 seconds later, SIGKILL, and the result says "timed out". A whole check stops after 30 minutes.

### Ticket sessions

#### `operations`

Block. Default: every operation's built-in prompt. What Workbench asks a ticket's Claude session to do as the ticket moves: start it, act on an approval, address a review round or a round of PR feedback, pull the latest main in, and the board command the agents name; and what a review space's reviewer is asked (`review_prs`). Each is a skill, a prompt template or Workbench's built-in prompt: [Session operations](#session-operations).

### The dev env

#### `dev_env`

Block. Default: none, and the dev env is off; with the [ticket plugin](#from-the-ticket-plugin), `{"name": <its dev_env.name>}`, the rest its defaults, or none when the plugin's `dev_env` is `null`. One shared environment your tickets deploy to and test on, one ticket at a time under a lock that the sessions take with the ticket tool, first come, first served: the Dashboard's Queue view, the lock's chips and Today's rows ([contracts.md › The dev env's lock](contracts.md#3-the-dev-envs-lock)). It needs `ticket_cli`. Unset, the Queue view, the chips and the lock lines are gone, no lock file is read, and `/api/devenv/*` answers 503 `the dev env is off: set dev_env.name (docs/configuration.md#dev_env)`.

| Field | Type | Default | What it is |
| --- | --- | --- | --- |
| `name` | name | none: off | The environment's name, which names the lock's files in `tickets_dir` (`<name>.json`, `<name>.lock`, `<name>.queue`), the ledger's `deploy.<name>` and every text about it: `dev lock`, `dev #2`, `on dev`. Lower-case letters, digits, `-` and `_`, starting with a letter or a digit, 32 at most; not `sessions`, `archive` or a name starting `nt-`. |
| `windows` | list | one fallback window, below | The windows of work a session holds the lock in, which the lock's reason names, at most 8: `{match, reason, stop, redo, go_on}`. A lock's window is the first whose `match` (lower case) is in its reason, ignoring case, else the one window whose `match` is `""`, the fallback. `reason` is what a session waits for the lock with again (100 characters at most, nothing a shell reads in double quotes). `stop`, `redo` and `go_on` are templates of `{env}` and `{key}` of 500 characters at most: what a session is told to stop, to redo once it has the lock again, and to go on with once the lock is handed to it. |
| `wait_cmd` | template of `{cli}`, `{key}`, `{reason}` | `{cli} lock {key} --wait forever[[ --reason "{reason}"]]` | How a session waits for the lock. |
| `rejoin_cmd` | template of `{cli}`, `{key}` | `{cli} lock {key}` | How a session takes up the lock handed to it. |
| `release_cmd` | template of `{cli}`, `{key}` | `{cli} unlock {key}` | How a session gives the lock back. |

The fallback window by default has no reason, `stop` `Stop using {env} now.`, `redo` `redo what you were doing on {env}.` and `go_on` `go on with your work on {env}.`. `{cli}` is the ticket tool's file name in what Workbench tells a session and shows in the Queue view, and its full path in the built-in prompts, whose sessions may not have it on their PATH. With the example profile's fallback window a session whose lock was taken is told:

```text
The user took the dev lock from PROJ-123. Stop deploying and testing on dev now. Wait for the lock again in the background (`tix lock PROJ-123 --wait forever --reason "deploy + test"`), then redeploy your build and redo the affected tests.
```

### Jira

Jira is on when `twg_cli` is set, or when the start finds `twg` on the login PATH ([Finding twg and gh](#finding-twg-and-gh)).

#### `twg_cli`

Path. Default `twg`, run through the login shell. The twg CLI that reads Jira (the To Do lane, the epics, the Board's search, an issue's details), assigns the issues you start and those Assign to me takes (taking one over from its assignee once you agree, and setting `jira_team`'s team), moves the issues you start to the start status, and walks issues forward to the review and merged statuses as tickets move ([`jira_workflow`](#jira_workflow)); it finds an issue's board and your account too (`twg jira board query`, `twg jira board backlog query`, `twg whoami`). The agents' reads of Jira run it through `workbench agent-read`. Those writes need twg credentials that may write to Jira: read-only ones (`read:jira-work` alone) are refused with `Unauthorized; scope does not match`. Setting it turns Jira on without the start's probe.

#### `jira_todo_jql`

JQL. Default `assignee = currentUser() AND statusCategory != Done`, then ` AND status NOT IN ("<merged_status>")` when the workflow has a merged status, then ` ORDER BY priority DESC, updated DESC`. The issues of the board's To Do lane, those on the board left out. Its project clause, `project = X` or `project in (X, Y)` when it has one and no OR, holds the Board's search of Jira by words to those projects too.

#### `jira_workflow`

Block. The statuses of your Jira workflow that Workbench moves a ticket's issue to as the ticket moves, and the way forward it walks an issue along. The lanes and the Board's stage chips are named after them.

| Field | Type | Default | What it is |
| --- | --- | --- | --- |
| `start_status` | status | `In Progress` | Where a start moves an issue (Move to In Progress in Jira). |
| `reopen_statuses` | list | `["To Do"]` | Where Back to To Do moves an issue: for each of them in order, a transition to it, else one named as it; failing them all, the first transition whose name says open, to do or stop progress. An issue in Jira's new category is left as it is, and one done is not moved back. The first names the to-do lane while Jira is on. `[]` leaves every issue as it is. 8 at most. |
| `path` | list | none | The way forward, from the first status to `merged_status`: 2 to 8 statuses, each once. A walk takes an issue along it a transition at a time, never back and never off it, so never to a status such as Won't Do; the most transitions a walk makes is the path's length less one. Required with `review_status` or `merged_status`, refused without them. |
| `review_status` | status | none: off | Where a ticket's move to in-review takes its issue: a move to the review lane, Ready for review once none of the ticket's other PRs is a draft, and a refresh that finds the ticket in review. A status of `path`, before `merged_status`. |
| `merged_status` | status | none: off | Where a ticket's move to merged takes its issue: a move to the merged lane, a refresh for the merged tickets Jira lags behind, and Move Jira to it. The last status of `path`. |
| `past_merged` | list | none | The statuses past `merged_status` that are not done, which an issue is in step with a merged ticket in. Needs `merged_status`; none of them on `path`. |
| `staged_status` | status | none | One of `past_merged` with a lane of its own: a merged ticket whose issue Jira has in it shows there, read-only, between the merged lane and Done. Needs `merged_status`. |

A status is a name of 1 to 100 characters without a quote, a backslash or a control character; Workbench matches names ignoring case and the spaces around them. With `merged_status` unset, moving a ticket to merged leaves Jira as it is, the refresh walks no issue, the To Do lane's query has no status clause and `/api/tickets/jira-merged` answers 503 `moving Jira to the merged status is off: set jira_workflow.merged_status (docs/configuration.md#jira_workflow)`; with `review_status` unset, a move to in-review and Ready for review leave Jira as it is.

**The lanes** are the ledger's statuses ([contracts.md › The ledger](contracts.md#2-the-ledger)), named after the workflow where Jira follows them:

| Lane | Label |
| --- | --- |
| to-do | the first of `reopen_statuses` while Jira is on and it names one, else To Do |
| in-review (pr-open shares it) | `review_status`, else In review |
| merged | `merged_status`, else Merged |
| staged | `staged_status`; the lane is there only with it |
| the others | Sessions, Research, Implementing, Verifying, Awaiting review, Done and Parked |

**The stage chips** of the Board group the lanes by the workflow's statuses: `start_status` over Research, Implementing, Verifying and Awaiting review, `review_status` over the review lane, `merged_status` over the merged lane and `staged_status` over the staged one, each where its status is set, its short name the status's last word (Progress, Review, Ship). There are none while Jira is off or fewer than two would show.

#### `jira_fields`

Block. Default: none. The custom fields Jira Cloud numbers per site, each `customfield_<n>`:

- `team`: the Team field, which a start and Assign to me read and set, and the Board's Review mode reads for its team chips, a PR's team being its ticket's. Unset, Workbench neither reads nor sets teams.
- `epic_link`: the Epic Link field of a company-managed project of old, which named an issue's epic before Jira made epics parents. Unset, an issue's epic is its parent, and an epic's children those of `parent = EPIC`, or of `"Epic Link" = EPIC` where Jira refuses parent.

#### `jira_team`

Team. Default: none, and teams are left alone. The Jira team that a start gives an issue that has none, with the assignment, as Assign to me does: a team ID (a UUID) or ARI (`ari:cloud:identity::team/<ID>`), what `twg jira workitem update --team` takes, for example `00000000-0000-4000-8000-000000000001`. An issue in a team keeps it. It needs `jira_fields.team`. Anything else, such as `none` or a team's name, keeps Workbench from starting.

#### `jira_rest`

Block. Default: none. The Jira site whose REST API a start moves an issue onto its board through, which twg has no command for since twg 1.3.8, and the classic Atlassian API token it signs in with: `{"site": "example.atlassian.net", "email": "you@example.com", "keychain": "workbench-jira"}`, or `token_command` in place of `keychain`. [Your setup › Jira writes](guide/setup.md#jira-writes) has the recipes.

| Field | What it is |
| --- | --- |
| `site` | The site's host name, without `https://`, a port or a path. |
| `email` | The email of the Atlassian account the token belongs to. |
| `keychain` | The service name of the macOS Keychain item holding the token (letters, digits, `.`, `_` and `-`), read with `/usr/bin/security find-generic-password -s <keychain> -a <email> -w`. |
| `token_command` | Or an argv that prints the token: at most 16 elements, each a template of `{site}` and `{email}`, `~` expanded in the first. It runs without a shell, with the programs' environment, for 5 seconds at most, in a process group of its own that goes whole at the deadline; a program named without a slash is looked for on that environment's PATH (`~/.local/bin`, the PATH Workbench started with, `~/go/bin`). What it prints, trimmed, is the token. |

Exactly one of `keychain` and `token_command` is set. The token is read only when a start moves an issue onto its board, kept in memory 10 minutes at most, sent to `site` alone over HTTPS, and never logged, written or answered. Left out, a start stops at an issue in its board's backlog, saying to set it up.

### Pull requests

#### `pr_announce`

Block. Default: the button Copy PR list. The PRs tab's button that copies a message naming a ticket's PRs, in the order they merge in, to post them in a chat. It shows in the workspace of a ticket or a no-ticket item, and is off, saying why, until the ledger records a PR.

| Field | Default | What it is |
| --- | --- | --- |
| `label` | `Copy PR list` | The button, 200 characters at most. |
| `tip` | `Copy the PR links:` | Its tooltip, before a blank line and the message; 200 characters at most. |
| `copied` | `{links} of {key}` | The toast: `{links}` is `the PR link` or `3 PR links`. |
| `header` | `{key}:[[ {title}]]` | The message's first line: `{key}` is `No ticket` for a no-ticket item, `{title}` the ticket's title on one line. |
| `line` | `{repo}: {url}` | A line per PR after a blank line: `{repo}` the repo as the ledger records it, `{Repo}` its name in `names`, else the repo with its first letter a capital, `{url}` the PR. |
| `order`, `last` | none | Repos: those of `order` first, in its order, then those of neither list by name, then those of `last`, in its order. |
| `names` | none | A repo's name to show as `{Repo}`, 64 characters at most: `{"infra": "InfraOps"}`. |

The repos of `order`, `last` and `names` are matched in lower case. With the defaults a ticket's message reads:

```text
PROJ-123: Export invoices as CSV

api: https://github.com/acme/api/pull/12
web: https://github.com/acme/web/pull/7
```

#### `review_orgs`

List of GitHub org logins, 20 at most. Default: the orgs of the PRs the ledger records, the most frequent first, as Today's PR inbox searches. The orgs whose open PRs the Board's Review mode lists ([reviews.md](reviews.md)), each a qualifier of one search; the PRs that ask for your review are listed from any org. Each is kept once, ignoring case; a name GitHub would not take (letters, digits and single dashes, not at either end, 39 at most) keeps Workbench from starting. With neither, the view lists only the PRs that ask for your review. Example: `["acme"]`.

#### `review_teams`

Object, team → list of GitHub logins; 50 teams at most, 200 logins a team. Default: none. The Review mode's teams by their authors ([reviews.md](reviews.md#teams)): a PR whose author a team lists is of that team, whatever its ticket's Team field says, unless the ticket's team is another of theirs; the PRs of other authors keep their ticket's Jira team. A team is a Jira team's ID or ARI (as `jira_team` takes one), or a name of one line, 100 characters at most, which is the Jira team of that name when a ticket names one so, else a team of its own. A login may be on several teams, each kept once ignoring case; a login GitHub would not take keeps Workbench from starting. Without `jira_team`, or without Jira, your team is the first to list your login. Example: `{"Platform": ["alice", "bob"], "00000000-0000-4000-8000-000000000002": ["carol"]}`.

#### `slack`

Block. Default none, which keeps Add Slack PRs off. The MCP tools of your Claude Code through which the review board's **Add Slack PRs** reads a Slack message announcing PRs and reacts to it ([reviews.md › Add PRs and Add Slack PRs](reviews.md#add-prs-and-add-slack-prs)): Workbench has no Slack API of its own, and runs short `claude -p` turns with these tools alone.

| Field | Default | What it is |
| --- | --- | --- |
| `read_tools` | none | The tools that read a message: a thread's, a channel's history. 1 to 8 tools, each once. Without them Add Slack PRs is off: the board and ⌘K leave it out, and its routes answer 503. |
| `react_tool` | none | The tool that adds a reaction to a message; without it Workbench adds none. It needs `read_tools`. |
| `looking` | `eyes` | The reaction a message gets once the board read it: you are looking. |
| `commented` | `memo` | The reaction a message gets once a review you post with Submit to GitHub… comments on one of its PRs (a comment inline, words in the review's body, or Request changes), once a message. |

A tool is an MCP tool's full name: a plugin's, `mcp__plugin_<plugin>_<server>__<tool>`, whose plugin `agent_plugins` must name (its MCP server loads for the turn with `--plugin-dir`), or a claude.ai connector's, `mcp__claude_ai_<connector>__<tool>`, which turns the claude.ai connectors on for that turn alone, as every other turn keeps them out. Any other name keeps Workbench from starting, as does a reaction's name with its colons (`eyes`, not `:eyes:`). Each turn runs with no built-in tool (`--tools ""`), `--allowedTools` its tools alone under `--permission-mode dontAsk`, `task_model` at low effort, no session kept, and its cost counted in the spend as a tidied task's. A turn of plugin tools runs restricted (`--restricted`), as the agents' turns do. A connector loads under neither `--restricted` nor `--strict-mcp-config`, so a turn of a connector's tool runs with your user settings (`--setting-sources user`) instead: meant for the reaction, whose prompt holds the message's link and the reaction's name alone, never the message's text. A read whose turn called no tool and answered no message (a plugin's MCP server not connected yet) is asked again once. Workbench never removes a reaction. With the claude.ai Slack connector alone:

```json
"slack": {
  "read_tools": ["mcp__claude_ai_Slack__slack_read_thread", "mcp__claude_ai_Slack__slack_read_channel"],
  "react_tool": "mcp__claude_ai_Slack__slack_add_reaction"
}
```

### Agents and walkthroughs

#### `agent_cmd`, `agent_model`

Argv, model. Defaults `claude`, and claude's own model. `agent_cmd` runs in place of `claude` for the Agent tab's Claude chats, with claude's arguments after it (meant for testing); `agent_model` is the model the Agent tab asks claude for (`--model`) while a chat's model is Default, an alias such as `sonnet` or a full model name; Reword… of a review comment asks claude for it too, at low effort (`agent_cmd` running in its place), rather than `task_model`, so that a comment you may post as yours is written by the model you chat with.

#### `codex_cmd`, `codex_model`

Argv, model. Defaults `codex`, and the model of `~/.codex/config.toml`. `codex_cmd` runs in place of `codex` for the Agent tab's Codex chats and Codex walkthroughs (meant for testing); `codex_model` is the model the Agent tab asks codex for (`-m`) while a chat's model is Default.

#### `terminal_claude_cmd`, `terminal_codex_cmd`

Argv. Run in place of the terminals' `claude` (their Claude sessions, ticket sessions without `ticket_command`, and resumes) and `codex`, with their arguments after; meant for testing.

#### `walkthrough_cmd`

Argv. Runs in place of `claude` when a walkthrough is generated, with claude's arguments after it; meant for testing.

#### `walkthrough_timeout`

Duration. Default `20m`. How long generating a walkthrough may take, from `2m` to `60m`; a run that runs out of time offers Finish Now. Any other value keeps Workbench from starting.

#### `auto_walkthrough`

Boolean. Default `true`. Whether Workbench writes the walkthrough of a ticket's changes itself once it sees the ticket come to await review without a current one, for a ticket workflow that does not run `workbench walkthrough KEY --wait` ([contracts.md › Walkthroughs](contracts.md#walkthroughs)). It needs a ticket tool, the terminals and a config file.

#### `auto_close_out`

Boolean. Default `true`. Whether the background refresh ([`refresh_every`](#refresh_every)) closes out the merged tickets Done in Jira: kills their idle terminals, cleans them up and marks them done. Refresh by hand always closes out. Off, the timed refresh still reads PRs, CI and Jira and moves the issues of merged tickets on in Jira; the Refresh button's tooltip says it runs without closing out.

#### `fresh_rounds`

Boolean. Default `false`. Whether a review round sent to a ticket's Claude session (your feedback, an agent's, a round of PR feedback, or an approval, whose commits, PRs and CI watch then run there too) starts a conversation of its own instead of going on in the one the rounds before it grew, which keeps a long-running ticket's context, and so its cost, from growing round after round. The ticket's pane is restarted on a new conversation opened with the ticket operation's skill, its key and a note that the work so far is in the ticket's docs, worktrees and ledger, that `workbench review KEY --rounds` lists the rounds before it and what came of each, and that what came of this one is kept with `workbench review KEY --round N --outcome <file>` ([contracts.md](contracts.md)), followed by the round's own prompt; the skill picks the ticket up from there. A claude still running something keeps its conversation, and the round is typed into it as without this setting: Send Now into a claude at work, or an idle claude with a background shell, agent or workflow running. A ticket whose claude exited gets a new conversation in place of a resumed one, in the directory the old one ran in. It needs a ticket operation that is a skill ([`operations`](#operations)); with any other, rounds go to the conversation the ticket has.

#### `watch_pr_feedback`

Duration. Default none (off). How often Workbench reads the feedback on GitHub of the PRs of each ticket whose PRs are open or in review (`pr-open`, `in-review`) and whose space names them, as the workspace's PRs tab does, and queues what is new since it last read them as a round of PR feedback, which goes to the ticket's session once it can take it (in a conversation of its own with [`fresh_rounds`](#fresh_rounds)) and reads "sent automatically" in Rounds. Setting it is the consent to send on its own; while the ticket's review holds drafts not sent, it queues nothing and waits for your round. It takes the place of a Claude session polling its PRs: the reading uses no claude. The same interval drives the review space watcher ([askspaces.md › Publish, re-review and the watcher](askspaces.md#publish-re-review-and-the-watcher)), which marks a pushed PR for re-review and cleans up a review space whose PRs all merged or closed, never forced, and never while the space holds drafts not published. An item, a review thread, a review's summary or a conversation comment not resolved, is new when Workbench never saw it or someone else wrote in it since, unless a round sent it after that; what the PRs hold when Workbench first reads a ticket's counts as seen, for Send to agent to send. A Go duration from `5m` to `24h`, such as `15m`; any other value keeps Workbench from starting. It needs GitHub on in the profile's tools and the terminals.

#### `task_model`

Model. Default `claude-haiku-5-5`. The model that tidies a task typed into Today's list, in one short call with no tools; Add Slack PRs reads a Slack message and reacts to it with it too ([`slack`](#slack)).

#### `agent_plugins`

List of strings. Default none. The Claude Code plugins every claude agent gets: the Agent tab's turns in every scope (the board, Today, a workspace, a question of Ask a Question, a task space) and every walkthrough's (of a ticket's changes, of a PR space, of an answer's code, a step's or a tour's question, the automatic one and `workbench walkthrough KEY --wait`). An entry is an installed plugin's name (`acme-observability`), `name@marketplace` where two marketplaces have a plugin of that name (`acme-observability@acme-plugins`), or a plugin's folder, an absolute path (`~` allowed) holding `.claude-plugin/plugin.json`. A name resolves through `<claude_config_dir>/plugins/installed_plugins.json` to the plugin's user-scope install, read anew on every turn, so that a plugin installed, updated or removed since counts at the next turn. Each plugin loads with `--plugin-dir`, its folder also an `--add-dir`, so that its skills read their own references. An entry that is empty, given twice, or neither a name nor an absolute folder keeps Workbench from starting; a plugin that cannot be loaded is left out, never a problem, and a start logs it once: one not installed, installed for a project only, installed from two marketplaces under that name, whose folder is not there, without a manifest, without a `name` or with one no rule can name, with a manifest that does not parse, whose MCP servers (`.mcp.json`, `mcpServers`) do not read (a file that does not parse, is missing or is outside the plugin), that another entry already names, or with hooks (a `hooks` key in its manifest, or `hooks/hooks.json`) or monitors (a `monitors` key, or `monitors/monitors.json`), which would run in the agent's session outside its rules.

Of a plugin loaded:

- **Its MCP servers** (its `.mcp.json`, and its manifest's `mcpServers`, inline or a file) are allowed whole, every tool of each, by the rule `mcp__plugin_<plugin>_<server>` (any character but letters, digits, `_` and `-` written as `_`). **List only plugins whose tools read**: an agent may use every tool they offer, Workbench cannot tell a read from a write among them, and the agents' rules tell them to change nothing through them. While a plugin brings servers, the turn runs without `--strict-mcp-config`, which would drop them.
- **Its skills** (each folder holding a `SKILL.md` in `skills/`, and in the manifest's `skills` paths) are invoked as `<plugin>:<name>`, the frontmatter's `name` else the folder's (both, where they differ), each allowed by a `Skill(<plugin>:<name>)` rule unless: the model cannot invoke it (`disable-model-invocation: true`); its frontmatter has `context`, `agent` or `hooks`, which run it outside the turn's rules, or does not parse as Claude Code splits it (the `---` that opens it and the first `---` after, wherever it stands, must each be a line of its own); it runs a shell command as it loads (`` !` `` or a ```` ```! ```` block, anywhere in the file); its name is one no rule can name; its `allowed-tools` grants what the turn's own rules do not; or a command of the plugin has its name and is any of these, since Claude Code runs the command in the skill's place (a `.md` file in `commands/` or in a folder the manifest's `commands` gives, by its base name, a `SKILL.md` there by its folder's, and an entry of an object of `commands` by its key, its `allowedTools` counted). Under `--permission-mode dontAsk` a skill's grant needs no allow rule, so an entry passes only when it grants nothing more: a built-in tool the turn lacks or denies whole, the bare tool or exactly the rule the turn allows, or a tool of a loaded plugin's MCP server. A skill that grants `Bash` is left out of every turn that has a shell: the board's, Today's, a workspace's and a ticket's walkthrough's always, and every other while Jira or GitHub is on; a turn without one denies `Bash` bare, so that no skill's grant runs a command there. The turn's `--tools` gain `Skill` when a skill is allowed.
- Its commands and agents get no rule of their own.

`workbench -check-config` says what each plugin comes to: its folder, its MCP servers, which kinds of agent get each skill and why the others don't, or why the plugin is left out. It counts Jira and GitHub as on, as a start does until its probe finds no `twg` or `gh`.

#### `claude_config_dir`

Path. Default `~/.claude`. Claude Code's config folder, where Workbench finds `plugins/installed_plugins.json` and the `settings.json` whose model settings it forwards (below). It must be the `CLAUDE_CONFIG_DIR` your login shell exports, if it exports one: the agents run claude through that shell.

#### What the agents run with

Every claude agent above (each with tools) runs with `--restricted`, plugins or not: none of your Claude Code settings files (user, project or local) reaches it, so no permission rule, hook, enabled plugin, `additionalDirectories`, project skill, project `.mcp.json` (a PR author's included) or user-scope MCP server; its file tools stay in its working folder and its `--add-dir` folders. Its environment sets `ENABLE_CLAUDEAI_MCP_SERVERS=false`, which keeps the claude.ai connectors (mail, chat, drive, calendar) out. The keys of `<claude_config_dir>/settings.json` that pick and tune the model and grant nothing (`model`, `env`, `modelSettings`, `effortLevel`, `maxEffortLevel`, `alwaysThinkingEnabled`; `env` without `ENABLE_CLAUDEAI_MCP_SERVERS`, nor `CLAUDE_CODE_PLUGIN_DIRS`, `CLAUDE_CODE_PLUGIN_DIR_WATCH` and `CLAUDE_CODE_PROCESS_WRAPPER`, which would load plugins beside `agent_plugins` or start Claude Code's background processes under a launcher) reach it through `--settings`, a file of mode 0600 in Workbench's data folder (`<data>/claude-settings/settings-<hash>.json`, named after its content, so that no value of the env shows in `ps`; one unused for a day goes), with a chat's effort in its env, which outranks the settings'; a chat's model and effort, then `agent_model`, outrank the forwarded settings. A `settings.json` missing or unreadable forwards nothing, logged once. A `CLAUDE_CODE_PLUGIN_DIRS` your login shell's files export still reaches every agent, and loads its plugins there: set it in `settings.json`'s `env` instead. While Jira or GitHub is on, every one of them reads it through Workbench's gate as the board's agent does (`<workbench> agent-read twg|gh …`): a question's, a PR space's, a walkthrough of code's and a task space's agents get a shell for the gate's reads, with git and gh refused, whose reads Claude Code would run with no rule, and rm, rmdir, mv, cp, sed, mkdir and touch, which a task space's `acceptEdits` allows (Claude Code still runs plain reads such as `cat` and `ls` in their folders unasked); a ticket workspace's walkthrough keeps git's reads. A task space's agent edits no plugin's folder, though each is an `--add-dir` of it, Every Agent tab's agent (the board's, the Today page's, a workspace's, a question's and a task space's) searches the web and reads its pages (WebSearch, WebFetch; Codex's own web search live), whatever else it reads; walkthroughs and briefings have no web. A briefing's answer, which has no tools, the task parser and every Codex agent run without `--restricted`, plugins or the forwarded settings: Codex has no Claude Code plugins, and its sandbox keeps `twg` and `gh` off the network. A conversation keeps the rules of its first turn (Claude Code keeps its system prompt): a change of `agent_plugins`, of a plugin's skills, or of Jira or GitHub being on reaches its tools at the next turn and its rules only in a new conversation.

### Remote Control

#### `remote_control`

Object. Default none, which leaves it off. Set, Workbench keeps `claude remote-control` running in a terminal session named `remote-control`, its own process rather than a workspace's, so that [claude.ai/code](https://claude.ai/code) and the Claude app can always reach a Claude Code on this machine. It starts the session with Workbench, looks at it every 15 seconds and starts it again when it is gone or has exited, and leaves a running one alone, also across Workbench's restarts, as tmux keeps it, unless it finds it started with another `dir`, `args` or permission mode than it would start now, which replaces it. It runs in the permission mode of Settings › Agent permissions (`ticket_defaults.permission_mode`, else `auto`), as ticket sessions start and resume, unless `args` names one (`--permission-mode X`), which wins; changing Agent permissions in Settings starts it again in the new mode at once. The Remote item's menu says the mode and where it comes from. A server that exits within 2 minutes of its start counts as a failed start: the next one waits 10 seconds, doubling with each failure in a row up to 5 minutes. To stop it for good, remove the key and restart Workbench, then kill the session. Only where terminals are allowed (a loopback `listen`, or `allow_remote_terminals`). The Board leaves it, and the sessions it runs, out; the status bar's Remote item shows it instead, green while it runs and counting its sessions, with a menu that opens its terminal, copies or opens its claude.ai/code link, and restarts it. `GET /api/remote-control` answers its state.

- `dir`: absolute path (`~` for the home folder). Default the home folder. Where it runs, and where the sessions you start from claude.ai/code work. Pick a folder Claude Code trusts (run `claude` there once first; else the session's terminal asks): it never saves its trust of the home folder, which it then asks for at every start.
- `name`: what claude.ai/code shows its sessions by, 1 to 64 letters, digits, spaces, dots, dashes and underscores. Default `Workbench <host>`.
- `args`: more arguments of `claude remote-control`, 16 at most, such as `["--spawn", "worktree"]`, or `["--permission-mode", "plan"]` to keep a mode of its own whatever Settings says; not `--name`, `--continue` or `--session-id`, as every start is a new server.

```json
"remote_control": {"dir": "~/src", "args": ["--spawn", "worktree"]}
```

### Wording

#### `examples`

Block. The examples Workbench gives in the agents' prompts, a few error messages and the page's placeholders (`Enter a ticket key such as PROJ-123, or a Jira link`), so that they look like your own:

| Field | Default |
| --- | --- |
| `issue_key` | `PROJ-123` (its project, `PROJ`, is derived) |
| `repo` | `acme/api`, as `OWNER/REPO` |
| `file` | `api/server.go`, a file with its repo's folder first |
| `review_file` | `api/server.go`, a file a review opens |
| `custom_field` | `customfield_12345` |

#### `texts`

Map of text ID to template. Default none. Replacements of Workbench's built-in texts by ID: [Texts and their IDs](#texts-and-their-ids).

## Session operations

Workbench asks a ticket's Claude session to do the ticket's work in a message it types into the session, or starts the session with. The `operations` block says, for each of these operations, how:

| Operation | When Workbench sends it | What the session is asked to do |
| --- | --- | --- |
| `ticket` | a ticket session starts: New Ticket Session, Start from the To Do lane, a no-ticket item made or started, a Code task, the agents' start cards | the ticket's work, up to its hand-off for review |
| `approve` | an approval: the board's Commit & open draft PRs, Submit Review approving everything or part of the work | commit the work, push it and open draft PRs |
| `review_round` | Submit Review asking for changes, the review queue sending a round, Send Now | address the round's comments |
| `pr_feedback` | the PRs tab's Send to agent | address the comments the PRs got on GitHub |
| `pull_main` | Pull in latest main | pull `origin/main` into the ticket's repos as chosen |
| `review_prs` | Run Reviewer in a review space ([askspaces.md › Run Reviewer](askspaces.md#run-reviewer)): a Claude session of its own at the space's root, not a ticket's | review the ticket's pull requests, changing no file, report the findings with `file:line`, and leave them as draft review comments for you to post |
| `board` | never sent: the agents name it as the command that prints the board | — |

Each operation's value is one of:

- **a skill**: a slash command, `/` then letters, digits, `:`, `.`, `_` and `-`, 64 at most, with no white space: `"/ticket"`. Workbench types it with the ticket's key and what the message is about, below.
- **a list of skills**, for `approve` alone: 1 to 4, each once, run in order: `["/commit", "/draft-pr"]`.
- **a prompt file**: `"@prompts/<name>.md"`, a file of the profile's `prompts` folder, whichever file sets the key. It is read, and checked, each time Workbench words the operation's message, so an edit needs no restart; it must be a regular file (not a link or a folder) of 8 KiB at most.
- **an inline template**: any other string, 8 KiB at most, filled as [Templates](#templates) says. A string that starts with a slash and holds a space is a template too: `"/review {key} --strict"` is typed as it renders, which is how a skill takes arguments of your choosing.
- **nothing** (left out, or `""`): Workbench's built-in prompt, which does the job without any skill ([The built-in prompts](#the-built-in-prompts)).

`board` takes a skill or nothing. An operation named `commit` or `draft_pr`, as older setups had, is refused in `profile.json`: `"commit" is no operation: an approval runs approve, e.g. "approve": ["/commit", "/draft-pr"]`. In `config.json`, read leniently, it is ignored with that message as the start's warning, and `-check-config` reports it; the approval then stays the built-in one.

### What Workbench types

| Operation | A skill `S` | A prompt or the built-in |
| --- | --- | --- |
| `ticket` | `S KEY` | the rendered template, or the built-in |
| `approve` | inside the approval message, below | the approval's head, a blank line, then the template or the built-in |
| `review_round` | `S KEY PATH`, `PATH` the round's feedback file, which names the round, what it covers and what is still under review | the template, or the built-in |
| `pr_feedback` | `S KEY PATH`, `PATH` the round's feedback file | the template, or the built-in |
| `pull_main` | `S KEY CHOICES`, `CHOICES` the repos' sorted `repo=strategy[,push]` words | the template, or the built-in |
| `review_prs` | `S URL URL…`, the links of the review space's pull requests in the marker's order, then a blank line and the drafts note ([askspaces.md › Run Reviewer](askspaces.md#run-reviewer)) | the template, the note its `{drafts}`, or the built-in, which ends with the note |

A ticket's first message is followed, when the session starts with options other than their defaults (New Ticket Session's or Start Ticket Session's Planner, Plan and Review rows, a no-ticket item's brief, the agents' start cards), by a blank line and a line for each, one under the other: `Review effort: light` (or `medium`, `high`, `max`) for a review effort other than Auto; `Plan effort: light` (or `medium`, `high`, `max`) for a plan effort, how much research the plan takes, other than Auto; and `Planner: fable` or `Planner: codex`, with `at <effort>` after it when the planner's effort is not its default (`Planner: codex at xhigh`), for a planner other than the session, never `Planner: session`. A line the `ticket` prompt places itself (`{review}`, `{plan}`, `{planner}`) is left out. Then come, after a blank line, the start's other choices, each on its own line: `Repos: api, web` for the repos picked, `QA env: sandbox` (or `dev`) for the QA env, `Stop after: research` for Start, research only, and `Max passes: N` when `ticket_defaults.max_passes` sets one; a permission mode goes to claude as `--permission-mode` instead. Then, when New Ticket Session gives extra instructions, come a blank line and them. The skill or prompt decides what each level and planner runs; Auto and the session add nothing, leaving it to the operation's own judgment. With `/ticket:ticket`:

```text
/ticket:ticket PROJ-123

Review effort: light
Plan effort: max
Planner: codex at xhigh

<extra instructions>
```

Fable takes the efforts of claude's `--effort` (`low`, `medium`, `high`, `xhigh`, `max`), Codex those of its models' `model_reasoning_effort` (the same and `ultra`), on the model its own config names; no effort leaves each at its own default.

An approval with skills `S1 … Sn` is one message:

- everything, with nothing to add: `PROJ-123 has been reviewed and approved. Run /ticket:commit PROJ-123, then /ticket:draft-pr PROJ-123.`
- with the approval file of round N: `PROJ-123 has been reviewed and approved, round 3: read <path>, then run /ticket:commit PROJ-123, then /ticket:draft-pr PROJ-123.`
- in part: `PROJ-123 has been approved in part, round 3 (covers api): read <path>, then run /ticket:commit PROJ-123 and /ticket:draft-pr PROJ-123 for what it covers only, as /ticket:ticket's Review rounds say.`, the last clause where `ticket` is a skill.

Without skills the approval's head is `PROJ-123 has been reviewed and approved.`, `PROJ-123 has been reviewed and approved, round 3: read <path> first.` or `PROJ-123 has been approved in part, round 3 (covers api): read <path> first, and act on what it covers only.`

`review_round` and `pr_feedback` left to the built-in hand their protocol to the `ticket` operation when that is a skill, here `/ticket:ticket`, in these words:

- a round after the hand-off: `PROJ-123 review feedback, round 2: read <path> and address every comment (research, implement, QA as /ticket:ticket does), keep the reviewer's own edits, then update the hand-off with a "Review round 2" section answering each comment and set the ticket awaiting-review again.`
- a round before it: `PROJ-123 review feedback, round 2: read <path> and address every comment as /ticket:ticket's Review rounds say for a round before the hand-off (in Phase 1: revise the plan and build nothing before the gate), keep the reviewer's own edits, then answer each comment in the hand-off's "Review round 2" section if it is written by then, else in your report of the round, and set the status as those Review rounds say.`
- PR feedback: `PROJ-123 review feedback, round 2 (from GitHub: 3 comments on api#7 and web#9): read <path> and address every comment in code (research, implement, QA as /ticket:ticket does), keep the reviewer's own edits, and write nothing to GitHub: no reply, comment, review, reaction, resolve, label, or PR title or body edit (not even the gh pr edit /ticket:ticket asks for), which the user does; then update the hand-off with a "Review round 2" section answering each comment and set the ticket awaiting-review again.`

The skill the `ticket` operation names, which gets them, should have a "Review rounds" section saying how it takes a round before the hand-off and one after it, a first phase that ends at the plan's gate, as the round before the hand-off assumes, and no PR title or body of its own to edit while a round of PR feedback runs: the message overrides a `gh pr edit` the skill asks for. With a ticket prompt, or the built-in, the built-in rounds spell the protocol out. Without a skill for `ticket`, start a round's prompt of your own from [`examples/profile/prompts/review-round.md`](../examples/profile/prompts/review-round.md) and [`pr-feedback.md`](../examples/profile/prompts/pr-feedback.md), or from what `workbench -print-prompt review_round` prints with `ticket` left out.

### Placeholders

A template takes these placeholders; any other is refused as Workbench starts, and a prompt file's as it is read.

| Placeholder | Value | Operations |
| --- | --- | --- |
| `{key}`, `{key_lower}` | the ticket's key, and in lower case (captures are named with it) | all |
| `{space}`, `{docs}`, `{captures}` | `<spaces_dir>/<KEY>`, `{space}/<space_docs_folder>`, `{docs}/qa` | all |
| `{clones}` | `clones_dir`, the folder of the main clones, a folder per repo; `""` without one | all |
| `{ticket_cli}` | the ticket tool's full path; `""` without one | all |
| `{tool}` | its file name, as Workbench's notices name it; `""` without one | all |
| `{twg}` | `twg_cli`, or `twg`, while Jira is on and the key is a Jira key; else `""` | all |
| `{gh}` | `gh` while GitHub is on; else `""` | all |
| `{env}` | the dev env's name; `""` without one | all |
| `{walkthrough}` | `<the running workbench> walkthrough KEY --wait --timeout 9m`, with `WORKBENCH_CONFIG=<path> ` before it when the config is not at the default path; `""` when the binary's path is unknown | all |
| `{local_files}`, `{granular}` | `space_local_files` and `granular_repos`, joined with `, ` | all |
| `{issue}`, `{brief}` | the Jira key, `""` for a no-ticket item; the item's brief, `<docs_dir>/<key>-brief.md`, `""` for a Jira key | `ticket` |
| `{session_id}` | the conversation the session starts on | `ticket` |
| `{review}` | the review effort the session starts with, `light`, `medium`, `high` or `max`, else `auto`; a template whose fill places it gets no `Review effort:` line, which one in an optional segment the fill drops still gets | `ticket` |
| `{plan}` | the plan effort the session starts with, `light`, `medium`, `high` or `max`, else `auto`; placed, as `{review}` is, it takes the `Plan effort:` line's place | `ticket` |
| `{planner}` | who drafts the plan: `session`, `fable` or `codex`, with ` at <effort>` after a planner's effort (`codex at xhigh`); placed, it takes the `Planner:` line's place | `ticket` |
| `{lock_wait}`, `{lock_release}` | `dev_env.wait_cmd` with the full path as `{cli}` (in single quotes when a shell would not read it as one word, as the built-in prompts give their commands), the key and the fallback window's reason; `dev_env.release_cmd` likewise; `""` without a dev env | `ticket`, `review_round` |
| `{round}`, `{approval}`, `{covers}` | the approval's round and its file, both `""` for an approval without a file; what a partial approval covers, `""` for everything | `approve` |
| `{read}` | the round's head: `KEY review feedback, round N[ (covers …)]: read PATH[, with comments on …,]` | `review_round` |
| `{round}`, `{path}`, `{covers}`, `{rest}`, `{carries}` | the round, its file, what it covers, the files the reviewer is still reviewing, what kinds of comments it carries | `review_round` |
| `{before_handoff}`, `{after_handoff}` | `before the hand-off` or `""`, and `after the hand-off` or `""`, for a segment that holds a clause for one case | `review_round` |
| `{round}`, `{path}`, `{comments}`, `{prs}` | the round, its file, `3 comments`, `api#7 and web#9` (or `4 PRs` past three) | `pr_feedback` |
| `{choices}` | the repos' sorted `repo=strategy[,push]` words | `pull_main` |
| `{key}`, `{key_lower}`, `{space}` | the review space's ticket, in lower case too, and the space's folder, `<spaces_dir>/review-<key>`; `review_prs` takes none of the other placeholders of every operation, which name a ticket session's folders and tools | `review_prs` |
| `{urls}`, `{prs}`, `{dirs}`, `{title}` | the pull requests' links, space-separated; `api#175 and web#12`; their worktrees' folders, `api-175, web-12`; the space's title (the Jira summary, else the first PR's title) | `review_prs` |
| `{gh}`, `{twg}` | as for every operation | `review_prs` |
| `{drafts}` | the drafts note: leave each finding and question as a draft review comment of the reviewer's in the space's review, by `<the running workbench> review <space> --author reviewer --comments <file>`, listing the open comments first, never repeating one, and resolving its own the code now fixes; then sum up the verdicts and the drafts in the terminal ([askspaces.md › Run Reviewer](askspaces.md#run-reviewer)) | `review_prs` |

For example, `examples/profile/prompts/review-round.md`:

```text
{read} and address every comment, building on the reviewer's own edits.[[ The reviewer is still reviewing {rest}: leave those files alone.]][[ This round comes {before_handoff}: revise the plan and build nothing before its approval.]][[ This round comes {after_handoff}: verify what you change, answer each comment in a "Review round {round}" section of {docs}/{key}-review.md, then run `{ticket_cli} set {key} status awaiting-review`.]] Commit nothing: that waits for an approval.
```

### The built-in prompts

The built-in prompts are written for a session with no skills: each gives the steps, the tools (git, gh, twg and the ticket tool, by full path, in single quotes when a shell would not read the path as one word), what to record and when to stop, its clauses on what is configured. `workbench -print-prompt OP` prints them as your settings render them, and `testdata/operations/<op>.builtin.on.golden` and `.off.golden` hold them rendered with everything on and everything off.

- **`ticket`**: work on the ticket until it is ready for review, then stop, committing nothing. 1. Read the Jira issue with twg (or ask for what it says while Jira is off), or the no-ticket item's brief, and put the ticket on the board with the ticket tool's `start`. 2. Research the code in the main clones under `clones_dir` (without it, find the repos, asking where they are), then write the plan, `{docs}/KEY-<topic>-plan.md`, and unless the change is trivial ask for its approval with AskUserQuestion before any code, after `set KEY next "gate: …"`, clearing the gate with `set KEY next ""` once it is approved; an answer `Read review round N first: <file>` hands over a round to handle first; a `Stop after: research` line after the steps ends the session once the plan is written, before it asks for the approval. 3. Make the workspace with `space KEY <repo>…` (without a ticket tool, a worktree of each repo on a new branch from `origin/main`), starting with the repos a `Repos: <repo>, <repo>` line after the steps names. 4. `set KEY status implementing`, then implement, a failing test first, then the repos' builds, linters and tests; a `Review effort: <level>` line after the steps says how thoroughly to review the change before the hand-off, and without one the session judges by the change's risk. 5. `set KEY status verifying`, then verify each criterion on a running build, under the dev env's lock when there is one (`{lock_wait}`, then `{lock_release}`), saving before and after screenshots in `{captures}` and each run's report as `KEY-qa-<N>.md` in the QA report's shape the Artifacts tab reads (its title `# KEY QA <N>`, a plain `Verdict:` line, and a `## Criteria` table with `ID` and `Verdict` columns, [contracts.md › Ticket docs](contracts.md#4-ticket-docs-and-captures)). 6. Write the hand-off, `KEY-review.md`, run `{walkthrough}`, then `set KEY status awaiting-review` and stop. 7. Review feedback comes as `KEY review feedback, round N: read <file> …`; commits wait for an approval, which without a ticket tool is your own message in the session's terminal, as Approve tells no session then.
- **`approve`**: commit the work in each worktree with changes, never `space_local_files` or the docs; in small commits in `granular_repos` and one per repo elsewhere, in the repo's style, the key first; amend where the approval file says so; record each commit (`repo KEY <repo> --commit <sha>`); push with `git push -u origin HEAD`, with a lease after an amend; open each repo's draft PR with `gh pr create --draft`, its body from the hand-off, and record it (`repo KEY <repo> --pr <url>`), or without gh list the branches; with an approval file, add an "Approval round N" section to the hand-off; report and stop, leaving the ticket's status to Workbench. A partial approval commits only what its file lists.
- **`review_round`**, after the hand-off: answer each comment and change the code where it should change, building on the reviewer's edits; revise a commented plan in place with a "## Revisions" line per change; fix what a comment on a screenshot points at and take it again; leave the files still under review alone; verify in a new QA report, of the same shape; add a "Review round N" section to the hand-off; run the walkthrough again, `set KEY status awaiting-review`, and stop, committing nothing. **Before the hand-off**: revise the plan while still planning, take comments as change requests while implementing, answer them in the hand-off's "Review round N" section if it is written, else in the report of the round, and leave the status as it is.
- **`pr_feedback`**: address every comment in code, building on the reviewer's edits, and verify; write nothing to GitHub; add a "Review round N" section to the hand-off, run the walkthrough, `set KEY status awaiting-review`, report and stop, committing nothing.
- **`review_prs`**: review the ticket's pull requests, someone else's work: each named with its link, its worktree's folder, its base and its diff (`git -C <folder> diff <fork>`, or `<base>...HEAD` where no fork was found); learn what the change should do from the Jira issue (twg) and each PR's description and discussion (`gh pr view <link> --comments`); read each diff and the code around it, and where the PRs meet whether they agree; report the findings, the most severe first, each linked as `[<folder>/<file>:<line>](<folder>/<file>:<line>)`, then a verdict per PR; then leave them as drafts, as the drafts note says, and keep a suggested verdict and summary per PR for the publish page (`workbench review <space> --verdicts <file>`); change no file of the space and write nothing to GitHub or Jira. `testdata/prompts/review_prs.configured.golden` and `.default.golden` hold it rendered with the example profile and with none.
- **`pull_main`**: in each named repo's worktree, check it is on the ticket's branch with nothing in progress, `git fetch origin main`, stash the work's uncommitted changes (never `space_local_files` or the docs); then rebase, squash, merge, update (`git merge --ff-only`) or skip as chosen; resolve conflicts by what both sides meant, reading the plan and hand-off, or put the repo back and say what decision it needs; run the repo's quick checks before any push; push only the repos chosen with `,push`, with `--force-with-lease --force-if-includes` after a rebase or squash; record each new head; add a dated entry to a "Main pulled in" section of the hand-off, and report.

The built-ins never set a status that Workbench sets itself once the message is delivered: an approval of everything makes the ticket pr-open, a round asking for changes makes it implementing ([contracts.md › The session protocol](contracts.md#5-the-session-protocol)).

### Delivery and sizes

A message typed into a live claude is cleaned first as a paste is: a carriage return or CRLF becomes a line feed, and escape and the other control characters go, so that no character of it acts as a key. A message of one plain line is then typed as keys, then Enter; a message of several lines, as the built-in prompts are, or one with a tab, is pasted as one bracketed paste, then Enter; a pane that takes no paste right now is busy, and the message waits in its queue as a busy session's round does. A ticket's first message, and a message for a conversation resumed or started, is claude's argument, after `--` when it starts with a dash (a prompt file's front matter, a list), which claude would take for an option. `ticket_command` receives it as `{prompt}`.

An operation's template and its rendered message are 8 KiB at most, and a ticket's first message 12 KiB with its extra instructions. A message over its cap fails its action (`operations.ticket renders 9.1 KiB for PROJ-12, more than 8 KiB`), and so does a prompt file gone or made wrong: Workbench never falls back to the built-in, which would send another workflow.

### What the agents are told

The agents' prompts name the operations: a ticket session is Claude Code running `/ticket:ticket KEY` (else *the ticket prompt*), an approved ticket's work is committed by `/ticket:commit KEY and /ticket:draft-pr KEY` (else *its session*), and `/ticket:board prints the board` where `board` is set.

## Templates and texts

### Templates

A template is the text you write for Workbench to fill in: `brief_ref`, the dev env's windows and commands, `jira_rest.token_command`'s elements, `pr_announce`'s wording, an operation's prompt and a text.

- `{name}` is a placeholder, a letter then letters, digits and `_`, filled with its value as it is, in one pass: a value is never read again.
- `[[ … ]]` is an optional segment, kept without its brackets when every placeholder inside it has a value, dropped whole otherwise. It holds a placeholder at least, and segments do not nest.
- Nothing else is special: `{"action": …}` is plain text, as a quote cannot start a name.
- The result is trimmed of white space at its ends.

Workbench checks every template as it starts: a placeholder its setting does not take is refused with the ones it takes (`texts["ui.status_exited"]: {kee} is not a placeholder here; it takes none`), and so is a `[[` or `]]` without its pair, a segment without a placeholder, a NUL, text that is not UTF-8, or more than 64 KiB. The page fills templates with the same rules (`web/profile.js`), and both run the cases of `testdata/texts/cases.json`.

### Texts and their IDs

A text is wording Workbench has a built-in for, which you may replace. Its replacement is `texts["<id>"]` in the settings, else the file `<profile_dir>/texts/<id>.md` (a regular file, trimmed), else the built-in. An ID Workbench does not have is refused in either place.

| ID | Placeholders | Built-in |
| --- | --- | --- |
| `ui.status_starting` | none | Not in the ledger yet: its session adds it once it runs |
| `ui.status_exited` | none | Its session exited before it added the ticket to the ledger |
| `ui.approve_partial_note` | none | The ticket stays in review until you approve Everything: its PRs stay drafts. |
| `ui.approve_finish_note` | none | Nothing else is left to approve: pick Everything instead to finish the review, which marks the PRs ready for review. |
| `ui.review_auto` | none | The session picks the review from the change's risk |
| `ui.review_light` | none | The lightest review, for trivial changes such as copy or a colour |
| `ui.review_medium` | none | A moderate review |
| `ui.review_high` | none | A thorough review |
| `ui.review_max` | none | The most thorough review |
| `ui.plan_auto` | none | The session picks the planning depth from the change's risk |
| `ui.plan_light` | none | A quick plan from one pass over the code |
| `ui.plan_medium` | none | A plan with focused research |
| `ui.plan_high` | none | Parallel research across the repos and a self-critique of the plan |
| `ui.plan_max` | none | High, plus an independent audit of the plan before you see it |
| `agent.workflow` | the values the agents' prompts are filled with, below | built by code: the board's and Today's agents' "How their workflow runs" |
| `agent.workspace_workflow` | as `agent.workflow` | built by code: the workspace agent's |

The two `agent.*` texts take `{fence}`, `{ticket_cli}`, `{agent_read}`, `{tickets_dir}`, `{spaces_dir}`, `{docs_dir}`, `{space_docs}`, `{example_key}`, `{example_project}`, `{example_repo}`, `{example_repo_name}`, `{example_file}`, `{example_review_file}`, `{example_field}`, `{ticket_reads}`, `{ticket_reads_codex}`, `{ticket_reads_workspace}`, `{ticket_session}`, `{dev_env_deploy}`, `{dev_env_deploys}`, `{ship}`, `{board_cmd}`, `{tool}`, `{reopen_status}`, `{start_status}`, `{lanes_rules}`, `{refresh_rules}`, `{start_moves}`, `{lane_todo}`, `{set_status_rules}`, `{ready_follow}`, `{today_moves}`, and the raw values `{env}`, `{merged_status}`, `{review_status}`, `{staged_status}`, `{lane_review}`, `{lane_merged}`, `{lane_staged}`, `{ticket_skill}`, `{approve_skills}`, `{pull_skill}` and `{board_skill}`. The built-ins compose their sentences from the settings; `testdata/prompts/` holds the prompts rendered with the example profile and with none.

## Feature gating

A feature is on when the settings it needs are set and the programs it runs are found. Its routes stay registered, but for those that need the terminals (the last row): while it is off they answer 503 with what to set, background work for it never starts, and `GET /api/profile`'s `features` tells the page what to hide.

| Feature | On when | Off |
| --- | --- | --- |
| Jira, through twg: the To Do lane, epics, the Board's search, an issue's details, start's Jira steps, Assign to me, the walks, the agents' Jira reads and cards | `twg_cli` is set, or the start found `twg` on the login PATH | nothing runs twg; its routes answer `Jira is off: set twg_cli or put twg on the login PATH`; a ticket session starts from a typed key without touching Jira; the agents' chats leave Jira out of what they say they read, and the board's offers no Explain the Jira mismatches |
| GitHub, through gh: Today's PR inbox, the refresh's PR discovery, PR state and CI on cards, the PRs tab's reads, Ready for review, the agents' GitHub reads and cards, the history's merged PRs, ask spaces' PRs | the start found `gh` on the login PATH | nothing runs gh: the inbox and history stay empty, the refresh records no PR, its routes answer `GitHub is off: put gh on the login PATH`; the PRs tab lists the PR links the ledger records, and the PR announcement still works; the agents' chats leave GitHub out of what they say they read, and Today's offers no Which PRs need me?, nor its band's quick question of that name; the + menu offers no Open PR Workspace…, Ask a Question no pull request to read, and a PR's row no Open PR workspace |
| The ticket tool: Refresh's `board --refresh`, Clean Up, Back to To Do, moves, Track on board, Submit, review rounds' `set`, no-ticket items, Create Workspace, Pull in latest main, the close-out | `ticket_cli`, or the ticket plugin installed | its routes answer `the ticket tool is off: set ticket_cli (docs/configuration.md#ticket_cli)`; review rounds, approvals and PR feedback rounds still go out, running no `set`; a ticket session's card names no status, as no ledger entry will follow it; the page leaves out Move to, Clean Up, Back to To Do, Archive, Commit & open draft PRs, Track on board, Create Workspace, Pull in latest main, the no-ticket items (New Ticket Session's No ticket side, the To Do lane's +, Today's Start as No-Ticket Item, Work on Task's Code kind) and every drop on a lane that would run the tool, and Today's close-out chips open a ticket's details in place of Clean Up; the agents propose none of them (no `set_status`, `clean_up`, `archive` or `start_no_ticket`, and New Ticket Session filled in on its Jira side alone); a refresh only fetches Jira's To Do issues, and its tooltip says so (`Read the board again` with Jira off too); Approve tells no session, as no ledger entry is made, so the built-in ticket prompt has the session wait for your approval in its terminal (paste what `workbench -print-prompt approve` prints there, the key filled in) |
| The board of tickets | `tickets_dir` holds tickets | the Board shows sessions, and the To Do lane while Jira is on; the ticket lanes, Research to Parked, stay, empty |
| The dev env's lock: the Queue view and its routes, the lock's chips, Today's lock chip and rows, the journal's lock and deploy lines, the agents' lock lines | `dev_env.name` and `ticket_cli` | `/api/devenv/*` answers `the dev env is off: set dev_env.name (docs/configuration.md#dev_env)`; no lock file is read; no Queue view |
| Jira follows merges: a move to the merged lane, the refresh's walks, Move Jira to the merged status, the To Do lane's status clause | Jira on and `jira_workflow.merged_status` | a move to merged runs only the ticket tool's `set`; `/api/tickets/jira-merged` answers 503 |
| Jira follows reviews: a move to the review lane, Ready for review, the refresh's in-review leg | Jira on and `jira_workflow.review_status` | a move to in-review runs only `set` |
| The staged lane | `jira_workflow.staged_status` | no staged lane |
| The stage chips | Jira on and two of the workflow's four statuses set | no chips |
| Back to To Do moves the issue | Jira on and `reopen_statuses` not empty | the issue is left as it is |
| Teams on start and Assign to me | Jira on, `jira_team` and `jira_fields.team` | teams are neither read nor set |
| The Review mode's teams | Jira on and `jira_fields.team`; your team `jira_team` | every PR is of no team (`jira: false`), and none is your team's |
| Epic Link | Jira on and `jira_fields.epic_link` | epics from parents alone |
| Moving an issue onto its board | `jira_rest` | a start stops at an issue in its board's backlog |
| The agents' ticket reads | `ticket_reads` and `ticket_cli` | the agents run no ticket command |
| Main clones: Create Workspace, Code tasks, ask spaces | `clones_dir` | `Workbench knows no main clones: set clones_dir to the folder that holds them` |
| The automatic walkthrough | `auto_walkthrough` (on by default), `ticket_cli`, the terminals and a config file | no walkthrough is written for a ticket that comes to await review |
| The terminals, editing, the ticket routes, the dashboard's agent, the walkthrough generator | a loopback `listen`, or `allow_remote_terminals` | the routes are not there; files are read-only |
| The PR announcement | always, in a ticket's workspace whose ledger records PRs | — |
| Add Slack PRs (`slack`): the review board's Add Slack PRs…, a Slack link pasted on it, the reactions | `slack.read_tools`, GitHub on and the terminals; its reactions `slack.react_tool` | `/api/reviews/slack` and `/api/reviews/slack/react` answer `Add Slack PRs is off: the profile's slack.read_tools names no tool that reads Slack`; the board and ⌘K leave it out |

### Finding twg and gh

A server started from a config file looks for `twg` and `gh` once as it starts, before any background work: `command -v` through the login shell, with the environment the programs run in, from the home folder, for 10 seconds at most; `twg` is not looked for while `twg_cli` is set. A program it does not find turns its feature off, which it logs with the shell it looked with and the fix (`gh is not on the login PATH: GitHub is off shell="/bin/sh -l" fix="put gh on that shell's login PATH, or set login_shell"`). A probe that fails or runs out of time leaves both on and warns, so that a slow login shell never turns Jira off. `-print-config` and `-print-prompt` run the same probe.

## `GET /api/profile`

The page reads the settings it words itself by and the features it shows from `GET /api/profile`, behind the login like every `/api/` route. It never holds the password, the secret, `jira_rest` or `jira_team`. The example profile's answer (whole in `test/fixtures/profile.json`, and a fresh install's in `test/fixtures/profile-off.json`):

```json
{
  "features": {"jira": true, "github": true, "ticketTool": true, "devEnv": true, "jiraMerge": true, "jiraReview": true, "stagedLane": true,
    "jiraTeam": true, "epicLink": true, "jiraRest": true, "clones": true, "autoWalkthrough": true, "slack": true},
  "shell": "sh",
  "tool": "tix",
  "dirs": {"tickets": "~/tickets", "spaces": "~/code/spaces", "clones": "~/code", "docs": "~/notes/docs", "docsName": "docs",
    "docsLabel": "~/notes/docs", "artifacts": ["~/captures"]},
  "spaceDocsFolder": "ticket-docs",
  "devEnv": {"name": "dev", "waitCmd": "{cli} lock {key} --wait forever[[ --reason \"{reason}\"]]", "rejoinCmd": "{cli} lock {key}",
    "grantIdleMinutes": 15, "queueGraceMinutes": 3},
  "jira": {"startStatus": "In Progress", "reopenStatus": "To Do", "reviewStatus": "In Review", "mergedStatus": "Ready to Ship",
    "stagedStatus": "Released", "path": ["To Do", "In Progress", "In Review", "Ready to Ship"], "pastMerged": ["Released"],
    "teamField": "customfield_10100"},
  "lanes": {"todo": "To Do", "in-review": "In Review", "merged": "Ready to Ship", "staging": "Released"},
  "stages": [{"id": "progress", "name": "In Progress", "short": "Progress", "lanes": ["research", "implementing", "verifying", "awaiting-review"]},
    {"id": "review", "name": "In Review", "short": "Review", "lanes": ["in-review"]},
    {"id": "deploy", "name": "Ready to Ship", "short": "Ship", "lanes": ["merged"]},
    {"id": "staging", "name": "Released", "short": "Released", "lanes": ["staging"]}],
  "granularRepos": ["api", "worker"],
  "operations": {
    "ticket": {"mode": "skill", "skills": ["/ticket:ticket"], "label": "/ticket:ticket"},
    "approve": {"mode": "skill", "skills": ["/ticket:commit", "/ticket:draft-pr"], "label": "/ticket:commit and /ticket:draft-pr"},
    "reviewRound": {"mode": "builtin", "skills": [], "label": "the built-in review round prompt", "defersTo": "/ticket:ticket"},
    "prFeedback": {"mode": "builtin", "skills": [], "label": "the built-in PR feedback prompt", "defersTo": "/ticket:ticket"},
    "pullMain": {"mode": "skill", "skills": ["/ticket:pull-main"], "label": "/ticket:pull-main"},
    "reviewPrs": {"mode": "builtin", "skills": [], "label": "the built-in reviewer prompt"},
    "board": {"mode": "skill", "skills": ["/ticket:board"], "label": "/ticket:board"}
  },
  "previews": {"ticketStart": "/ticket:ticket {key}", "ticketStartNoTicket": "/ticket:ticket {key}",
    "ticketStartReview": "/ticket:ticket {key}\n\nReview effort: {review}", "ticketStartNoTicketReview": "/ticket:ticket {key}\n\nReview effort: {review}",
    "ticketStartOptions": "/ticket:ticket {key}{options}", "ticketStartNoTicketOptions": "/ticket:ticket {key}{options}",
    "submit": "{key} has been reviewed and approved. Run /ticket:commit {key}, then /ticket:draft-pr {key}.", "pullMain": "/ticket:pull-main {key} {choices}"},
  "prAnnounce": {"label": "Copy for chat", "tip": "Copy the PR links for chat, in merge order:", "copied": "{links} of {key} for chat",
    "header": "[{key}]:[[ {title}]]", "line": "{Repo}: {url}", "order": ["lib", "infra", "api"], "last": ["web"],
    "names": {"infra": "InfraOps"}},
  "examples": {"issueKey": "PROJ-123", "project": "PROJ"},
  "texts": {"ui.status_starting": "Not in the ledger yet: /ticket:ticket adds it once it runs",
    "ui.status_exited": "Its session exited before /ticket:ticket added it to the ledger",
    "ui.approve_partial_note": "The ticket stays in review until you approve Everything: its PRs stay drafts.",
    "ui.approve_finish_note": "Nothing else is left to approve: pick Everything instead to finish the review, which marks the PRs ready for review.",
    "ui.review_auto": "The session picks the review from the change's risk", "ui.review_light": "The lightest review, for trivial changes such as copy or a colour",
    "ui.review_medium": "A moderate review", "ui.review_high": "A thorough review", "ui.review_max": "The most thorough review",
    "ui.plan_auto": "The session picks the planning depth from the change's risk", "ui.plan_light": "A quick plan from one pass over the code",
    "ui.plan_medium": "A plan with focused research", "ui.plan_high": "Parallel research across the repos and a self-critique of the plan",
    "ui.plan_max": "High, plus an independent audit of the plan before you see it"}
}
```

| Field | What it is |
| --- | --- |
| `features` | each feature of [Feature gating](#feature-gating), `jira` and `github` as the start's probe found them |
| `shell`, `tool` | the login shell's name and the ticket tool's file name, as the page shows commands |
| `dirs` | the folders as `~` paths: `docsName` is `docs_dir`'s own name, which a brief's shown path starts with; `docsLabel` reads `<repo>'s <rest>` when `docs_dir` is in a clone of `clones_dir`, else its path |
| `devEnv` | the dev env, `null` without one: its name, its commands' templates, and the lock's timings ([contracts.md](contracts.md#3-the-dev-envs-lock)) |
| `jira`, `lanes`, `stages` | the workflow, the lanes' labels and the stage chips of [`jira_workflow`](#jira_workflow) |
| `operations` | per operation: `mode` (`skill`, `prompt` or `builtin`), `skills`, the `label` the page names it by, the prompt `file`, and `defersTo`, the `ticket` operation's skill that a built-in round hands its protocol to |
| `previews` | the messages Workbench would type, with `{key}`, `{key_lower}`, `{session_id}`, `{review}`, `{plan}`, `{planner}`, `{options}` and `{choices}` left as tokens for the page to fill: a Jira ticket's start, a no-ticket item's, each again with a review effort (`ticketStartReview`, `ticketStartNoTicketReview`) and with plan options (`ticketStartOptions`, `ticketStartNoTicketOptions`: each option a token where the prompt places it, and `{options}` where the lines of the others go), an approval of everything, a pull |
| `prAnnounce`, `examples`, `texts` | the PR announcement's wording, the example key and its project, and the `ui.*` texts, resolved |

The page loads it before it draws anything, and tries again after 1, 2 and 4 seconds; once those fail too it shows `Cannot start Workbench: GET /api/profile answered …` with a Reload button, rather than a page worded without your settings.

## Command line

| Command | What it does |
| --- | --- |
| `workbench [-config FILE]` | runs the server, with `FILE` as `config.json` (default `~/.config/workbench/config.json`) |
| `workbench -print-password` | prints the login password |
| `workbench -check-config` | reads the config and the profile as a start does, writing nothing, and prints `ok`, or each problem on a line of its own (the file, the key and what would do; a key of `config.json` no setting has, a setting it writes twice, and a `ticket config` that failed while the ticket tool is the plugin's, among them) and exits 1; then the ticket plugin's tool and the settings taken from its config ([From the ticket plugin](#from-the-ticket-plugin)), and, with `agent_plugins` set, what each plugin comes to ([`agent_plugins`](#agent_plugins)), none of which is a problem |
| `workbench -print-config` | prints every setting in effect as JSON, `{"<key>": {"value": …, "source": "default" \| "profile" \| "config" \| "plugin"}}` (`plugin` for a `ticket_cli` that is the [ticket plugin](ticket-plugin.md)'s tool, and for the settings [taken from its config](#from-the-ticket-plugin); `plugin (failed: …)` for those its config would have given when `ticket config` failed), with the password and the secret as `"<set>"`, each operation as its mode (`skill /ticket:commit, /ticket:draft-pr`, `prompt @prompts/pull-main.md`, `builtin (defers to /ticket:ticket)`), and the derived values (`shell`, `tool`, `docs_name`, `docs_label`, `features`, `lanes`, `stages`) with source `derived` |
| `workbench -print-prompt OP` | prints the message Workbench types for operation `OP` (`ticket`, `approve`, `review_round`, `pr_feedback`, `pull_main`, `review_prs` or `board`) as your settings word it, each form under a `# OP, <form>` line (a Jira key, again with a review effort and with every option, and a no-ticket item; an approval of everything, with a file and in part; a round after and before the hand-off), the values of a call as tokens: `{key}`, `{key_lower}`, `{session_id}`, `{review}`, `{plan}`, `{planner}`, `{round}`, `{path}`, `{choices}`… A starting point for a prompt of your own. |
| `workbench tour` | reads a walkthrough's JSON on stdin, checks it and prints its link ([Walkthroughs](guide/walkthroughs.md)) |
| `workbench walkthrough KEY [--wait] [--timeout D]` | has the running Workbench write the walkthrough of a ticket's changes ([contracts.md › Walkthroughs](contracts.md#walkthroughs)) |
| `workbench review KEY [--author NAME] [--comments FILE] [--submit] [--summary TEXT \| --summary-file FILE] [--open] [--resolve IDS]` | leaves an agent's review comments in the running Workbench and sends them as a round of its own ([contracts.md › The session protocol](contracts.md#5-the-session-protocol)) |
| `workbench captures [KEY… \| --all] --from FOLDER [--dry-run]` | moves tickets' QA captures out of a folder into their workspaces ([contracts.md › Ticket docs](contracts.md#4-ticket-docs-and-captures)) |

`-check-config`, `-print-config` and `-print-prompt` run nothing of the server and write nothing. `-print-config` and `-print-prompt` stop, exiting 1, at a `profile.json` a start would refuse for its keys, rather than print the settings without it.

## Limitations

- **The default branch is `main`.** Pull in latest main fetches and pulls `origin`'s `main`, and the built-in prompts branch from and push against `origin/main`. The Changes view compares with `origin/main`, `origin/master`, `main` or `master`, whichever the branch left last.
- **The Jira API token comes from the macOS Keychain** unless `jira_rest.token_command` is set.
- **The terminals copy a mouse selection with `pbcopy`**, macOS's (`tmux.conf`'s `copy-command`): elsewhere a selection stays in tmux's own buffer and does not reach the system clipboard.

## An example: the Acme profile

[`examples/profile`](../examples/profile) is the profile of a fictional team, Acme: Jira project `PROJ` on `example.atlassian.net`, repos `api`, `web`, `worker` and others under `acme`, a shared environment named `dev`, the workflow To Do → In Progress → In Review → Ready to Ship, then Released, a ticket tool called `tix`, and the [ticket plugin](ticket-plugin.md)'s skills. Its `profile.json`:

```json
{
  "ticket_reads": ["board", "board --json", "ls", "queue"],
  "space_docs_folder": "ticket-docs",
  "space_local_files": ["web/node_modules", "go.work", "go.work.sum"],
  "brief_ref": "notes/{key}-brief.md",
  "granular_repos": ["api", "worker"],
  "agent_plugins": ["acme-observability"],
  "operations": {
    "ticket": "/ticket:ticket",
    "approve": ["/ticket:commit", "/ticket:draft-pr"],
    "pull_main": "/ticket:pull-main",
    "board": "/ticket:board"
  },
  "dev_env": {
    "name": "dev",
    "wait_cmd": "{cli} lock {key} --wait forever[[ --reason \"{reason}\"]]",
    "rejoin_cmd": "{cli} lock {key}",
    "release_cmd": "{cli} unlock {key}",
    "windows": [
      {"match": "baseline", "reason": "baseline", "stop": "Stop capturing the baseline on {env} now.",
        "redo": "capture the baseline again.", "go_on": "go on with your baseline."},
      {"match": "", "reason": "deploy + test", "stop": "Stop deploying and testing on {env} now.",
        "redo": "redeploy your build and redo the affected tests.", "go_on": "go on with your deploy and tests."}
    ]
  },
  "jira_workflow": {
    "start_status": "In Progress",
    "reopen_statuses": ["To Do"],
    "path": ["To Do", "In Progress", "In Review", "Ready to Ship"],
    "review_status": "In Review",
    "merged_status": "Ready to Ship",
    "past_merged": ["Released"],
    "staged_status": "Released"
  },
  "jira_fields": {"team": "customfield_10100", "epic_link": "customfield_10200"},
  "jira_team": "00000000-0000-4000-8000-000000000001",
  "pr_announce": {
    "label": "Copy for chat",
    "tip": "Copy the PR links for chat, in merge order:",
    "copied": "{links} of {key} for chat",
    "header": "[{key}]:[[ {title}]]",
    "line": "{Repo}: {url}",
    "order": ["lib", "infra", "api"],
    "last": ["web"],
    "names": {"infra": "InfraOps"}
  },
  "examples": {"issue_key": "PROJ-123", "repo": "acme/api", "file": "api/server.go", "review_file": "worker/server.go",
    "custom_field": "customfield_12345"},
  "slack": {
    "read_tools": ["mcp__claude_ai_Slack__slack_read_thread", "mcp__claude_ai_Slack__slack_read_channel"],
    "react_tool": "mcp__claude_ai_Slack__slack_add_reaction"
  },
  "texts": {"ui.status_starting": "Not in the ledger yet: /ticket:ticket adds it once it runs"}
}
```

and the machine's keys it adds to `config.json` (`config-additions.json`):

```json
{
  "login_shell": "/bin/sh",
  "clones_dir": "~/code",
  "spaces_dir": "~/code/spaces",
  "tickets_dir": "~/tickets",
  "ticket_cli": "~/bin/tix",
  "ticket_cwd": "~/code",
  "docs_dir": "~/notes/docs",
  "artifact_dirs": ["~/captures"],
  "jira_rest": {"site": "example.atlassian.net", "email": "you@example.com", "token_command": ["~/bin/jira-token", "{site}", "{email}"]}
}
```

With it a ticket session starts on `/ticket:ticket PROJ-123`, an approval runs `/ticket:commit` then `/ticket:draft-pr`, Pull in latest main types `/ticket:pull-main PROJ-123` and the choices, review rounds and PR feedback go to the built-in prompts, which hand them to `/ticket:ticket`'s Review rounds, `prompts/` holds a starting point for every operation (`pull-main.md` with the built-in pull's guardrails: what each choice does, the push only with `,push` and with a lease after a rebase, the work stashed but never the local files or the docs, a stop at a conflict or a refused push), and `texts/ui.status_exited.md` replaces a built-in text. Its skills are the [ticket plugin](ticket-plugin.md)'s: install the plugin, or delete `operations`, or an entry of it, and Workbench types its built-in prompts. Its `ticket_cli` names a ticket tool of Acme's own, `~/bin/tix`: with the plugin installed, leave `ticket_cli` out, and Workbench runs the plugin's `ticket` ([`ticket_cli`](#ticket_cli)). Its lanes read To Do, Research, Implementing, Verifying, Awaiting review, In Review, Ready to Ship, Released, Done and Parked.

## Settings and setup keys

First launch and the Settings page write these keys into `config.json`, keeping every other key and its order:

| Key | Meaning |
| --- | --- |
| `setup_done` | `true` once first launch finished or was skipped; without it Workbench opens the setup |
| `ticket_defaults` | what a new ticket session starts with: `agent` (`claude` or `codex`), `plan` (`auto`, `light`, `medium`, `high`, `max`), `qa_env` (`sandbox` or the profile's `dev_env`), `permission_mode` (`default` asks every time, `acceptEdits`, `plan`, `auto`, `bypassPermissions`), `max_passes` (1 to 15, 9 when unset) |
| `ui` | the look picked at first launch (`ui.density`, `ui.textSize`, `theme`, `notify.desktop`), seeded into a browser that has none of its own |

The Settings page edits these keys of the config, each checked as on start: `refresh_every`, `watch_pr_feedback`, `walkthrough_timeout`, `auto_walkthrough`, `auto_close_out`, `fresh_rounds`, `review_orgs`, `review_teams`, `agent_model`, `codex_model`, `task_model`, `day_start`, `ticket_defaults`, `ui`, `jira_todo_jql` and `max_gopls`. A key set by the profile or the ticket plugin is shown but not written. Passwords and secrets are never shown.

The routes behind them:

| Route | Does |
| --- | --- |
| `GET /api/settings` | every setting with its value, default, section, source (`default`, `config`, `profile`, `plugin`), the file it comes from, and whether Settings can write it |
| `POST /api/settings` | writes the keys of a JSON object; `null` or `""` removes one. Refuses the whole body if any key is not one of the above or is set by the profile or plugin. Answers as GET does |
| `GET /api/setup` | what first launch shows: `done`, the tools found (`probe`; `?probe=0` skips it), the folders, the QA environments, Jira, the ticket plugin, the defaults |
| `POST /api/setup/finish` | writes `setup_done`, and `ticket_defaults` and `ui` when given |
| `POST /api/setup/jira` | checks `site`, `email` and `token` against Jira's `/rest/api/3/myself`, stores the token in the Keychain item `workbench-jira` and writes `jira_rest` |
| `POST /api/setup/sample` | builds the sample workspace `PROJ-12-sample` in `spaces_dir` and answers its path |
