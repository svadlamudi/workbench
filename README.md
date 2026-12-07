# Workbench

Workbench is a code browser, editor and review tool for Go that runs in your browser, with terminals, a ticket board and coding agents beside the code. It grew out of [codebrowse](https://github.com/binwiederhier/codebrowse), a small code browser for Go: it keeps codebrowse's editor and navigation, and its license, the Apache License 2.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)). It's handy when your code lives on a remote dev box or VM and you want to read it, jump around, find usages, review a branch and make edits without starting an IDE, and when Claude Code sessions do your tickets' work for you to review.

![Workbench](docs/screenshot.png)

## Contents

- [A look around](#a-look-around): screenshots of the Board, Today, a ticket, review rounds and more
- [Quick start](#quick-start): install it and open it
- [What's built in, and what needs more](#whats-built-in-and-what-needs-more): the features each package or tool turns on
- [Guides](#guides): using Workbench, page by page
- [Reference](#reference): configuration, conventions and internals
- [For AI coding agents](#for-ai-coding-agents)

## A look around

Taken in the made-up world of [testdata/demo](testdata/demo/README.md): a team's invoicing app, its board and a ticket, `PROJ-12`, in its second round of review.

| The Board | Today |
|---|---|
| [![The Board: a lane per status, from To Do through Research, Implementing, Verifying and Awaiting review to In Review, a card per ticket with its key, its age and flags such as a sandbox or the round it is in](docs/board.png)](docs/board.png) | [![Today: who is waiting on you, what you can wrap up, today's list with tasks proposed from the board, what is getting old, yesterday's standup and the week's numbers, under the overseer's next step](docs/today.png)](docs/today.png) |
| **The Board** follows each ticket from To Do to Done, its sessions' state on the card. | **Today** sums up what needs you, with an overseer that briefs you. See [Today](docs/guide/today.md). |

| A ticket's details | Review rounds | A workspace's environments |
|---|---|---|
| [![A ticket's details over the Board: its hand-off, with what changed in each repo and each criterion's verdict, and Review and Commit & Open Draft PRs at the top](docs/ticket.png)](docs/ticket.png) | [![The Rounds tab: round 2's drafts on the plan, the code, the QA report and a capture, then round 1, changes requested, with its summary and its comments, open or outdated](docs/rounds.png)](docs/rounds.png) | [![The Env tab: the ticket's sandbox, ready, with its URL to open or copy, two logins with their passwords masked and Open & Copy Password, its hosts, the commands to reach it and the builds deployed on it](docs/env.png)](docs/env.png) |
| The hand-off, plans and comments of a ticket, beside the Board. | Each round sent to the agent, what it covered and what came of it. | The sandbox the ticket runs on: its URL, logins, hosts and builds. |

| Changes against main | Comments on the plan | A round of several kinds |
|---|---|---|
| [![Changes against main, with reviewed files checked off](docs/review-changes.png)](docs/review-changes.png) | [![The Plan tab: a draft and a sent comment under their passages, the outline counting them, and the strip with an outdated comment and one on the other plan](docs/review-plan.png)](docs/review-plan.png) | [![Submit Review… from the Artifacts tab: the plan, the captures and the QA reports and the hand-off checked, the code left out for a round of its own](docs/review-round.png)](docs/review-round.png) |
| A branch's diff against main, with review marks like GitHub's Viewed. | Comments on the plan, which follow their passage as the agent revises it. | One round can carry comments on code, the plan, captures and the hand-off. |

## Quick start

You need Linux with systemd or macOS with launchd, and Go 1.25+, git, make and gopls ([Requirements](docs/guide/install.md#requirements) has the commands for each OS).

```sh
git clone https://github.com/svadlamudi/workbench
cd workbench
make install    # builds, installs ~/.local/bin/workbench, starts it as a service (systemd user service, or launchd agent on macOS)
make password   # prints the generated login password
```

Open http://127.0.0.1:7878, sign in and add a project. On a remote dev box, keep it on `127.0.0.1` and reach it through an SSH tunnel: `ssh -L 7878:localhost:7878 <host>`.

- [Installing Workbench](docs/guide/install.md): every requirement, the service on Linux and macOS, `make` targets, and moving over from codebrowse.
- [Your setup](docs/guide/setup.md): wire in your tracker, your ticket tool and your skills through the profile.

## What's built in, and what needs more

What needs something you have not installed or set up stays off, and the rest works without it.

**Built in** (Go, git, make and gopls alone):

- Type-accurate go to definition, find usages, implementations and hover docs, from gopls.
- Editing with save, formatting and imports organized, and gopls's diagnostics.
- The ⌘K palette, Find in Files, editor groups and deep links to any line.
- A branch's changes against main, with review marks and the old code of each change.
- Review comments on code, plans, QA captures and hand-offs, kept per workspace.
- The Markdown preview, with Mermaid diagrams.
- Walkthroughs you write as JSON and open with `workbench tour`.
- The Env tab, for the environments your tools tell it of with `workbench env`.

**Turned on by a package** (install it and put it on your login PATH):

- **tmux**: the terminals, ticket sessions and Remote Control.
- **Claude Code**: the Agent tab, ticket sessions, review rounds sent to them, generated walkthroughs, Ask a Question, Run Reviewer and Today's overseer.
- **gh**, signed in: pull requests, CI, the PRs tab, the PR inbox, review spaces and the Reviews board.
- **twg**, signed in: Jira's To Do lane, issue details and status moves. Moving issues on a start also needs a Jira API token ([Jira writes](docs/guide/setup.md#jira-writes)).
- **Codex** (optional): Codex chats in the Agent tab.
- **Node.js and Chrome** (optional): only for `make test`'s frontend and browser tests, and to install Codex.

**Turned on by your setup**:

- **A ticket tool** (`ticket_cli`): the Board of tickets, the ledger, ticket workspaces, approvals, Pull in latest main and clean up ([The ticket tool](docs/guide/setup.md#the-ticket-tool)).
- **`dev_env`** in the profile: the Queue, the lock of a dev environment your tickets share.
- **`pr_announce`**: Copy PR list. **`slack`**: Add Slack PRs on the Reviews board.
- **Skills: none required.** Workbench types a built-in prompt at every step (start a ticket, approve, address a review round or PR feedback, pull in main). Name a skill in the profile's `operations` only for a step your team does its own way ([The skills](docs/guide/setup.md#the-skills)).

## Guides

| Guide | What it covers |
| --- | --- |
| [Installing Workbench](docs/guide/install.md) | Requirements by OS, `make install`, the service, renamed from codebrowse |
| [Reading and editing code](docs/guide/code.md) | Navigation, search, the palette, the editor, projects, editing, keyboard shortcuts, deep links |
| [Reviewing changes](docs/guide/review.md) | Changes against main, review marks, comments on the plan and captures, review rounds, pull requests |
| [Walkthroughs](docs/guide/walkthroughs.md) | Step-by-step tours of code, a ticket's written before you review it, `workbench tour` and `workbench walkthrough` |
| [The Board and tickets](docs/guide/board.md) | The Board's lanes, refresh and close-out, a ticket's work from start to Submit, Pull in latest main, sessions |
| [Today and the Queue](docs/guide/today.md) | Today's overseer and cards, the standup, and the dev env's lock and queue |
| [Agents, ask spaces and questions](docs/guide/agent.md) | The Agent tab, its access and plugins, ask spaces and Ask a Question |
| [Your setup](docs/guide/setup.md) | The profile, the ticket tool, the skills, the ticket check, configuration, Jira writes |
| [Security](docs/guide/security.md) | Sign-in, what may be read and written, remote access, what the agents and commands may do |
| [Development](docs/guide/development.md) | Building, testing, the leak guard, the demo screenshots, the source layout |

## Reference

| Doc | What it covers |
| --- | --- |
| [Configuration](docs/configuration.md) | Every setting of `config.json` and the profile, with its type, default and effect |
| [Conventions](docs/contracts.md) | What Workbench expects of a ticket tool, the ledger, the dev env's lock, a ticket's documents and captures |
| [Architecture](docs/architecture.md) | The Go server, package by package, and its HTTP API |
| [Frontend](docs/frontend.md) | The browser UI, script by script |
| [History](docs/history.md) | Every durable store of past work: paths, formats, retention |
| [Reviews](docs/reviews.md), [Task spaces](docs/taskspaces.md), [Ask spaces](docs/askspaces.md) | The Review mode of other people's PRs, task spaces, and ask spaces in depth |

The [docs index](docs/README.md) has a line on each, and the [example profile](examples/profile/README.md) sets up every integration for a fictional team.

Under the hood, Workbench is a single Go binary with no dependencies outside the standard library. The frontend is embedded and written in plain JavaScript with no build step. The only third-party code is vendored: [Monaco](https://microsoft.github.io/monaco-editor/), VS Code's editor; xterm.js for the terminals; and Mermaid, loaded when a Markdown preview shows a diagram.

## For AI coding agents

Asked to install or set up Workbench for someone, to show them code through it, or to change its code? Read [Instructions for Claude (AI coding agents)](docs/guide/for-ai-agents.md) first.

## License

Apache 2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). Workbench grew out of [codebrowse](https://github.com/binwiederhier/codebrowse) and keeps its license.
