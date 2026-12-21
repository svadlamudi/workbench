# The ticket plugin

A Claude Code plugin that takes a Jira ticket, or a no-ticket item, from research to a hand-off for review: a plan with its gate, a workspace with a worktree of each repo, a failing test first, the change, before and after evidence, review passes until one approves, and a hand-off file. Then it commits, opens draft PRs, pulls in the latest main and shows the board. It never commits or pushes before you approve.

It works on its own, and with [Workbench](../README.md), which runs its ticket tool and types its skills into each ticket's session.

## Install

```sh
claude plugin marketplace add https://github.com/svadlamudi/workbench
claude plugin install ticket@workbench
```

Then run `/ticket:setup` in Claude Code. It writes your config (`~/.config/ticket/config.json`): your branch prefix, your clones' folder, your team pack, Workbench's address. It checks git, jq, gh, twg, wtg and Workbench, and says what each one missing turns off. It installs `~/.local/bin/ticket` for your terminal, and prints the settings that point Workbench at the plugin. Run it again to change one value: it keeps the rest.

Start a ticket with `/ticket:ticket PROJ-123`, or `/ticket:ticket nt-export-csv` for work with no Jira issue.

## Prerequisites

Claude Code, git and jq. For ticket workspaces, wtg: `go install github.com/geoffamey/wtg@latest`, with its config's `discovery.root_dir` the plugin's `src_dir` and its `spaces.root_dir` the plugin's `spaces_dir`, so that both make and find the same workspaces. gh and twg, signed in, turn on GitHub and Jira; [Prerequisites](../docs/ticket-plugin.md#prerequisites) says what each one missing turns off.

## What it has

| Skill | What it does |
| --- | --- |
| `/ticket:ticket KEY` | research, plan, workspace, implement, verify, review passes, hand-off |
| `/ticket:commit KEY` | commit each repo of the ticket |
| `/ticket:draft-pr KEY` | push, open a draft PR per repo, watch CI |
| `/ticket:pull-main KEY repo=strategy…` | pull the latest main into the ticket's branches |
| `/ticket:review-local KEY` | review the local changes |
| `/ticket:monitor-ci KEY` | watch CI and fix what the change broke |
| `/ticket:board` | the board of your tickets |
| `/ticket:setup` | your config and the checks |

`bin/ticket` keeps the ledger of your tickets and their workspaces, and takes the shared dev env's lock. `bin/ticket-check` runs each changed repo's checks and a rules review of the change. Both are on Claude Code's PATH while the plugin is enabled.

## The config, in layers

1. The built-in defaults.
2. Your team's `team.json`, from a **team pack**: the repos and their checks, the QA env, the skills to call for review and QA, and the reference text sessions read.
3. Your own `config.json`.

`ticket config` prints the merged config, `ticket config --files` the files it read and `ticket config --check` what is wrong. [docs/ticket-plugin.md](../docs/ticket-plugin.md) has every key, the checks' schema, the QA env adapter's contract and how to write a team pack.

## Team packs

A team pack is a plugin of a team's own that holds `team.json`, its `references/`, its `checks/` and, for an ephemeral QA env, its adapter. It depends on this plugin and on the plugins of the team's reviewer and standards, so installing it installs them. This plugin is of another marketplace: the team's marketplace allows `workbench`, and you add both marketplaces before you install the pack. Install it as your team says, then pick it with `/ticket:setup`. [`examples/acme`](examples/acme) is a fictional team's, to start yours from: [Team packs](../docs/ticket-plugin.md#team-packs) says how.

## Without a team pack

The plugin runs on its defaults, and every step a team would do its own way falls back to a built-in one, which the session names as it runs it:

| Step | Without a team's skill |
| --- | --- |
| a pass's review | a fresh, blind review agent with the engineer's and the security checklists |
| the edge-case hunt | skipped, and recorded as not run |
| independent QA | a fresh QA agent |
| the plan's audit, at plan effort Max | two fresh general-purpose agents: a design critic and a fact checker |
| the style guide | the repos' own rules files |
| internal data | none: Jira through twg alone |
| the QA env | the team's adapter, else no running env: verified by tests, and each criterion that needs a running build marked `UNVERIFIED` |

## With Workbench

Leave `ticket_cli` out of Workbench's settings: Workbench finds this plugin's `ticket` in Claude Code's installed plugins each time it runs it. It takes its folders, the workspace's docs folder and local files, the granular repos, the dev env's name and each repo's `build` (the build check's command) from this plugin's config, wherever its own settings leave them out. Name the skills in the profile's `operations`, as `/ticket:setup` prints them ([With Workbench](../docs/ticket-plugin.md#with-workbench)).

## Updates

`claude plugin update ticket@workbench`. An update never writes your config or your team's, and a `ticket lock --wait` that is running goes on.

Every change to this plugin bumps `version` in `.claude-plugin/plugin.json`: an install lives in a folder per version, and a change released under the same version is written over the running files, which a long `ticket lock --wait` or `ticket sandbox KEY wait` reads on into mid-function.

## License

Apache 2.0, as Workbench: [LICENSE](../LICENSE).
