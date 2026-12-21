---
description: Set up the ticket plugin for this user - write ~/.config/ticket/config.json (branch prefix, src folder, Workbench URL, team pack, dev env, node), check the merged config and the prerequisites, say what each missing one turns off, install the `ticket` command for the terminal (the shim ~/.local/bin/ticket), and print the Workbench settings to use the plugin's skills; rerunning changes only what the user changes
argument-hint: "[--check]"
disable-model-invocation: true
---

Set up the ticket plugin's user config and check what it needs, following the guidelines below. Arguments: $ARGUMENTS

## Guidelines
1. `ticket` is the ticket tool, on PATH from this plugin. The user config is `${TICKET_CONFIG:-${XDG_CONFIG_HOME:-~/.config}/ticket/config.json}`: one of the files this skill writes; the others are the terminal shim `~/.local/bin/ticket` (see Terminal command) and, when the user asks, their references file `~/.config/ticket/references/preferences.md` (see Ask) and wtg's config (see wtg). Never write a team's `team.json`, Workbench's `config.json` or `profile.json`, or anything in the Claude folder.
1. `--check` writes nothing: run Check, Prerequisites, Terminal command's report and wtg's check, then Workbench, and stop.
1. Ask with `AskUserQuestion`, up to four questions a call, each with the current value (or the suggested one) as the first option. Rerunning changes only what the user changes: every key the file has keeps its value unless the user picks another, and keys this skill doesn't ask about are kept as they are.

## Read what is there
1. `ticket config --files` names the files in use; read the user config if it exists (`jq . <file>`), and the merged values: `ticket config | jq '{team, team_dir, branch_prefix, src_dir, spaces_dir, tickets_dir, docs_dir, session_dir, node_bin, workbench, dev_env, qa_env, tools, references, user_references}'`.
1. The Claude folder, `<claude>` below: the login shell's `CLAUDE_CONFIG_DIR` (`zsh -lc 'printf %s "$CLAUDE_CONFIG_DIR"'`, or the user's `$SHELL`; print only that one variable, never the environment with `env`, `printenv` or `set`), else the user config's `claude_dir`, else `~/.claude`, the order the ticket tool reads them in.
1. A user config that isn't JSON: stop and show the error; don't overwrite it.

## Ask
Suggest, for each key, the user config's value when it has one, else:
1. `branch_prefix`: `<login>/`, `<login>` from `gh api user -q .login` (else `git config github.user`, else `$USER`). It must end in `/`.
1. `src_dir`: `~/src`, the folder of the main clones, one per repo (`ls` it to show what is there).
1. `team`: the team pack, a plugin's name (an installed plugin whose folder holds `team.json`: list them from `<claude>/plugins/installed_plugins.json`, each `installPath` with a `team.json`) or a folder holding `team.json`; or none, for the core's defaults and fallbacks alone.
1. `workbench.url`: `http://localhost:7878`, where Workbench serves (its links in reports).
1. `dev_env.name`: the name of the shared dev env when the team has one (`dev`, or the name your team gives your own env): lowercase letters and digits, from a letter. It names the lock's files and the command `ticket <name>`. Offer **none** too, first when the team has no shared env: it writes `"dev_env": null`, which means no dev env.
1. `node_bin`: the folder of the node your repos build with, when one needs node (`dirname "$(command -v node)"`), else empty.
1. `claude_dir`: when the login shell's `CLAUDE_CONFIG_DIR` is set and isn't `~/.claude`, suggest it, so the ticket tool finds the same Claude folder outside that shell (Workbench's runs, a hook); otherwise leave the key out.
1. `user_references`: "Personal rules the ticket skills should follow (commit attribution, PR body habits)?" Show the files it lists now, if any. When the user gives rules, offer to write them to `~/.config/ticket/references/preferences.md` (show the text first; when the file exists, add to it and keep what it has) and add its absolute path to `user_references`, keeping every path already set. None leaves the key as it is.
1. Ask about the other user keys only when the user brings them up: `spaces_dir` (`{src_dir}/ws`), `tickets_dir` (the ledger's folder, the tool's default unless set), `docs_dir`, `session_dir`, `obsidian_board`, `workbench.cli`.

## Write
1. Build the new file from the old one with the answers set (`jq` with `--arg`), keeping every other key, `schema` `1` added when missing. Show the change (`diff` of old and new, or the new file when there was none) and write it only when something changed: to a temporary file beside it, then `mv` over it, `mkdir -p` its folder first.
1. Write the user's references file, when they asked for it, the same way and before the config that names it.
1. Never put a secret in either.

## Terminal command
The plugin's `bin/` is on Claude's Bash PATH only, not the user's terminal, where Workbench's Env tab commands and the user run `ticket`. Install the shim that finds the plugin's tool:
1. Source: `${CLAUDE_PLUGIN_ROOT}/bin/ticket-shim`. If it isn't there, say so and skip this section.
1. Target: `~/.local/bin/ticket`. If it exists and is neither this shim (`cmp -s` with the source) nor a link to the plugin's `bin/ticket`, show what it is (`file`, `head -5`) and ask before replacing it; never replace it unasked.
1. Install by copy, then rename, so a running `ticket` is never cut off: `mkdir -p ~/.local/bin && cp "${CLAUDE_PLUGIN_ROOT}/bin/ticket-shim" ~/.local/bin/.ticket.new && chmod 755 ~/.local/bin/.ticket.new && mv -f ~/.local/bin/.ticket.new ~/.local/bin/ticket`. Skip it when the target already matches (`cmp -s`), and say so.
1. Check it from a login shell: `zsh -lc 'command -v ticket'` (or the user's `$SHELL`) prints `~/.local/bin/ticket` expanded. If `~/.local/bin` isn't on that PATH, or another `ticket` comes first, say so and give the line to add to the shell's profile (`export PATH="$HOME/.local/bin:$PATH"`); don't edit the profile yourself.
1. `--check` only reports the shim's state (missing, stale, or current).

## Check
1. `ticket config --files`: the defaults, the team's `team.json` (or none) and the user file.
1. `ticket config --check`: `config ok`, or a line per problem; explain each and offer to fix those in the user file. A problem in the team's file is the team's: say so.
1. The references: each file `ticket config references` and `ticket config user_references` list exists. The user's references are the user's own (the user config's `user_references`, absolute paths): a missing one, offer to drop from the key or to write again (see Ask); never edit one the user didn't ask to change.

## Prerequisites
Check each and print a table: what, found or not, and what its absence turns off.
1. `git` (required: nothing works without it).
1. `jq` (required: the ticket tool and the check read the config with it).
1. `gh`, and `gh auth status` signed in: without it, no clones over GitHub, no PRs, no CI, and `board --refresh` keeps old PR states.
1. `twg`, signed in (`twg jira workitem get` on any key the user names, or `twg --help`): without it, no Jira reads; only `nt-` items and the brief work.
1. `wtg` (required: without it there are no spaces, so `/ticket:ticket` can't run). When it is missing (`ticket config --check` says `wtg is required for spaces`), give the install command, `go install github.com/geoffamey/wtg@latest` (with `$(go env GOPATH)/bin` on PATH), and don't run it yourself. Its config: see wtg.
1. `workbench` at `ticket config workbench.cli`: without it, no review rounds, comments, walkthroughs or Env tab; the skills fall back to their "without Workbench" paths.
1. The team's QA env adapter (`ticket config qa_env.adapter`), executable: without it, no sandbox: `QA env: sandbox` is unavailable.
1. Each tool the team names (`ticket config tools`): `<plugin>:<skill>` is installed when `<claude>/plugins/installed_plugins.json` lists a key starting `<plugin>@`. A missing one turns that role over to its fallback:
  1. `reviewer` → `/ticket:review-local`'s built-in blind review (engineer and security checklists).
  1. `hunt` → no edge-case hunt; passes record it as not run.
  1. `qa` → a fresh general-purpose QA agent.
  1. `style` → the repos' own rule files only.
  1. `plan`, `ideate`, `handoff` → the steps written into `/ticket:ticket`.
  1. `context` → no internal data: Jira through `twg` only, and the evidence it can't gather said so.

## wtg
wtg makes the spaces from the main clones, so its folders must be the plugin's. `ticket config --check` checks them (see Check); act on its wtg lines:
1. `wtg is required for spaces; install: …`: wtg is missing (see Prerequisites). Give the command; nothing more here.
1. `wtg has no config at F; write one with discovery.root_dir … and spaces.root_dir … (or run /ticket:setup)`: offer to write F with those two settings, `root_dir = "<src_dir>"` under `[discovery]` and `root_dir = "<spaces_dir>"` under `[spaces]`, the values `ticket config src_dir` and `ticket config spaces_dir` print.
1. `wtg's config F has discovery.root_dir X and spaces.root_dir Y; set them to … (or run /ticket:setup)`: offer to set those two keys in F, changing only them and keeping every other line as it is. A key F doesn't set takes wtg's default (`~/repos`, `~/spaces`): add it under its table.
1. F is the file `wtg config path` names (it respects `$WTG_CONFIG`). Either offer: show the `diff` (or the new file), and write it only with the user's yes, to a temporary file beside it, then `mv` over it (`mkdir -p` its folder first). Not with `--check`, which only reports. Then run `ticket config --check` again: no wtg line is left.

## Workbench
Workbench reads its own settings (`~/.config/workbench/config.json` and its profile); never write them. While the plugin is installed, Workbench runs the plugin's `ticket` and takes the folders from its config itself. Print what is left, from the merged config, as one JSON block for the user to merge into their profile, keeping the keys already there:
1. `operations`: `{"ticket": "/ticket:ticket", "approve": ["/ticket:commit", "/ticket:draft-pr"], "pull_main": "/ticket:pull-main", "board": "/ticket:board"}`, plus `"review_prs": "/<tools.reviewer>"` when the team's `tools.reviewer` is set, so Workbench's Run reviewer runs the team's reviewer; `review_round` and `pr_feedback` left out, so Workbench's built-in rounds hand their protocol to `/ticket:ticket`.
1. `brief_ref`, only when the merged config's `brief_ref` is set and isn't `<docs_dir>/{key}-brief.md`: it, with `{key}` kept. Workbench doesn't take it from the plugin, so the profile has to say it.
1. `claude_config_dir`, only when Claude Code's folder isn't `~/.claude` (the `CLAUDE_CONFIG_DIR` the login shell exports): Workbench finds the installed plugin there.

Then:
1. Leave `ticket_cli` and the keys Workbench takes from the plugin's config out of Workbench's config and profile: `tickets_dir`, `spaces_dir`, `clones_dir`, `docs_dir`, `ticket_cwd`, `space_docs_folder`, `space_local_files`, `granular_repos` and `dev_env`'s `name`; `checks` is merged repo by repo with the repos' `build`. One either file sets wins over the plugin's value, even set empty: show which of them the user's files set, and suggest removing each unless the user wants it to differ. `workbench -check-config` (when the command is there) lists what Workbench took from the plugin and what it left out, and why.
1. Restart Workbench after editing its profile.

## Report
What changed in the user config (or that nothing did), the terminal shim `~/.local/bin/ticket`'s state and PATH, the config check's result, the prerequisites table, wtg's folders (matching, or what to set), the Workbench block, and the next step: `/ticket:ticket <KEY>` in a ticket session, or New Ticket Session in Workbench.
