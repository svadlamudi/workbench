# Workbench

An all-in-one workbench for Go teams that hand their tickets to coding agents: a code browser, editor and review tool in your browser, with terminals, a board of your tickets and Claude Code sessions beside the code. Handy when your code lives on a remote dev box and you want to read it, review a branch and make edits without starting an IDE.

## Contents

- [A ticket, start to finish](#a-ticket-start-to-finish): every feature along a ticket's way, a line and a picture each
- [Quick start](#quick-start): install it and open it
- [What's built in, and what needs more](#whats-built-in-and-what-needs-more)
- [Guides](#guides): how to do each thing, step by step
- [Reference](#reference): configuration, conventions and internals
- [For AI coding agents](#for-ai-coding-agents)

## A ticket, start to finish

Follow one ticket through Workbench, from your morning to its merge. Every picture is of the made-up world of [testdata/demo](testdata/demo/README.md): a team's invoicing app, its board, and `PROJ-12`, "Export invoices as CSV", in its second round of review.

### 1. Plan your day

#### Today: what needs you

Who is waiting on you, what you can wrap up, today's list, what is getting old, yesterday's standup and your week, under an overseer that says what to do next.

[![Today's six cards under the overseer's next step](docs/today.png)](docs/today.png)

#### The Board

Every ticket from To Do to Done, each card with its age, its session's state and flags such as a sandbox or the review round it is in.

[![The Board: lanes from To Do to In Review, a card per ticket](docs/board.png)](docs/board.png)

### 2. Hand it to an agent

#### Start a ticket with one key

A Claude Code session takes the ticket from research to a hand-off for your review, in a workspace of its own, at the review effort you pick.

[![Start Ticket Session with PROJ-18 typed, the command it runs, the model, effort and review level](docs/start.png)](docs/start.png)

#### Its workspace, with terminals beside the code

The ticket's workspace: a worktree of each repo on the ticket's branch, the editor, and shells and Claude Code or Codex sessions in tmux beside it. They keep running when you close the tab or restart Workbench.

[![The ticket's workspace: the Workspaces list, the api worktree in the project tree, export.go open, and a shell with the branch, origin/main three commits ahead and the diff's stat](docs/workspace.png)](docs/workspace.png)

#### The environment it runs on

The ticket's sandbox as its tools report it: its URL, logins to copy (masked), hosts, commands and what is deployed.

[![The Env tab with a sandbox, masked logins and Sign in](docs/env.png)](docs/env.png)

### 3. It comes back for review

#### The hand-off

What changed in each repo and each acceptance criterion's verdict, in the Ticket tab beside the workspace's changes, with Review and Commit & Open Draft PRs one click away.

[![The workspace with the Ticket tab on the hand-off: the changes in api and web, and each acceptance criterion's verdict](docs/handoff.png)](docs/handoff.png)

#### A walkthrough of the change

A step-by-step tour across files and repos, each step its lines and a note, written before you start reviewing.

[![A walkthrough of how Export CSV reaches the invoices, its first step highlighted](docs/walkthrough.png)](docs/walkthrough.png)

#### A ticket's tools, a key apart

The right panel keeps everything about the ticket beside its code:

| Tool | Key | What it shows |
| --- | --- | --- |
| [Terminal](docs/workspace.png) | Alt+F12 | the ticket's sessions and shells |
| [Ticket](docs/pane-ticket.png) | Alt+2 | the Jira issue, the [hand-off](docs/handoff.png) and the comments |
| [Plan](docs/review-plan.png) | Alt+3 | the plan, to read and comment on |
| [Artifacts](docs/artifacts.png) | Alt+4 | the QA captures and reports |
| [Rounds](docs/rounds.png) | Alt+6 | every review round and its comments |
| [Env](docs/env.png) | Alt+7 | the sandbox and the dev env |
| [Walkthrough](docs/walkthrough.png) | F8 steps | the tours of the code |
| [PRs](docs/prs.png) | | the pull requests, their CI and review threads |
| Agent | | a chat with Claude Code or Codex about the workspace |

### 4. Review everything

#### The branch against main

Step through every change, check off what you have read, and see the old code of any change.

[![Changes against main with reviewed files checked off](docs/review-changes.png)](docs/review-changes.png)

#### Comment, and fix it yourself

Comment on any line of the diff; press E to edit the new side right there, with go to definition and gopls's diagnostics.

[![A file's diff in edit mode, a draft comment under line 9, the Changes view beside it](docs/diff.png)](docs/diff.png)

#### Comment on the plan

Comments under the passages they are about, which follow their passage as the agent revises the plan.

[![The Plan tab with a draft and a sent comment](docs/review-plan.png)](docs/review-plan.png)

#### The QA report, with its evidence

Each criterion's verdict with the before and after screenshots that prove it.

[![The QA report: four criteria passed, each with its before and after captures](docs/qa-report.png)](docs/qa-report.png)

#### Every capture, by round

The QA screenshots and recordings, newest round first, each before beside its after.

[![The Artifacts gallery: a recording, then the before and after of the invoices page](docs/artifacts.png)](docs/artifacts.png)

#### Comment on a screenshot

Draw a box or drop a point on a capture and say what to change.

[![The lightbox with a box comment on the Export CSV button and its card](docs/capture.png)](docs/capture.png)

#### Before beside after

Compare a pair zoomed and panned together, or swipe one over the other.

[![The before and after of the invoices page side by side](docs/compare.png)](docs/compare.png)

#### Comment on a frame of a video

Play a QA recording, pause on a frame, and pin a comment to that moment; the agent gets the still with the spot drawn on it.

[![The lightbox on a WebM paused at 0:03.4, a point comment on the download's toast](docs/video.png)](docs/video.png)

### 5. Send it back for another round

#### Submit a review round

One round can carry comments on code, the plan, the captures and the hand-off. Request changes and the agent researches, fixes and verifies again; leave a kind out for a round of its own.

[![Submit Review with Request changes picked and the code left out of the round](docs/review-round.png)](docs/review-round.png)

#### Follow every round

Each round sent to the agent: what it covered, what came of it, and its comments as they stand now.

[![The Rounds tab: round 2's drafts and round 1's comments, some outdated](docs/rounds.png)](docs/rounds.png)

### 6. Bring it up to date and ship it

#### Pull in the latest main

Rebase, merge or update each repo onto origin/main, and the ticket's session does it, fixing the conflicts by the plan.

[![Pull In Latest Main: api to merge, 2 behind; web to rebase, 1 behind](docs/pull-main.png)](docs/pull-main.png)

#### Open the pull requests, and answer their reviews

Approve, from Submit Review or the hand-off's Commit & Open Draft PRs…, and the agent commits and opens draft PRs. The PRs tab follows their CI, reviews and merge state, lists every reviewer's thread by file, and sends the ones you pick back to the agent.

[![The PRs tab: two draft PRs with their CI, reviewers and threads, and their feedback by file](docs/prs.png)](docs/prs.png)

#### Merge and clean up

Each refresh moves the ticket, and its Jira issue, along as the PRs merge, and Clean up removes its workspace once it ships.

### Along the way

#### Read Go like an IDE, in the browser

Type-accurate go to definition, usages and implementations from gopls, editor groups, and the changes against main beside the code.

[![An editor with a Go file, the project tree and the changes against main](docs/screenshot.png)](docs/screenshot.png)

#### Find anything with ⌘K

One box for files, symbols, tickets, workspaces, commands and questions for the agent, the likely one first.

[![The palette searching for export: the workspace, two tickets and six files](docs/palette.png)](docs/palette.png)

#### Ask how code works

An agent that only reads goes through the code across repos and answers with links to it; an answer becomes a walkthrough in one click.

[![Ask a Question with a question typed and the repos to read](docs/ask.png)](docs/ask.png)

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
- [Your setup](docs/guide/setup.md): install the ticket plugin, and wire in your tracker, your ticket tool and your skills through the profile.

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

- **A ticket tool**: the Board of tickets, the ledger, ticket workspaces, approvals, Pull in latest main and clean up. Install the [ticket plugin](docs/ticket-plugin.md) (`claude plugin install ticket@workbench`), whose tool Workbench finds by itself, or name a tool of your own in `ticket_cli` ([Your workflow](docs/guide/setup.md#your-workflow-the-ticket-tool-and-the-skills)).
- **`dev_env`** in the profile: the Queue, the lock of a dev environment your tickets share.
- **`pr_announce`**: Copy PR list. **`slack`**: Add Slack PRs on the Reviews board.
- **Skills: none required.** Workbench types a built-in prompt at every step (start a ticket, approve, address a review round or PR feedback, pull in main). Name the ticket plugin's skills in the profile's `operations`, or a skill of your own for a step your team does its own way ([The skills](docs/guide/setup.md#the-skills)).

## Guides

| Guide | How to |
| --- | --- |
| [Installing Workbench](docs/guide/install.md) | Install it, sign in, add a project, move over from codebrowse |
| [Your setup](docs/guide/setup.md) | Install the ticket plugin; wire in your profile, ticket tool, skills and Jira writes |
| [Today and the Queue](docs/guide/today.md) | Start your day: who waits on you, what to wrap up, your list, the standup |
| [Working a ticket](docs/guide/board.md) | Start a ticket session, follow it, review its hand-off, pull in main, approve, clean up |
| [Reviewing changes](docs/guide/review.md) | Review the code, the plan and the QA evidence, comment on screenshots and videos, send rounds |
| [Walkthroughs](docs/guide/walkthroughs.md) | Follow a walkthrough, have one written, write your own |
| [Reading and editing code](docs/guide/code.md) | Navigate, search, edit and save, hand code to Claude, link to a line |
| [Agents, ask spaces and questions](docs/guide/agent.md) | Chat beside your work, open a PR or main to ask about it, ask how code works |
| [Security](docs/guide/security.md) | Sign-in, what may be read and written, remote access |
| [Development](docs/guide/development.md) | Build, test, retake the screenshots |

Each guide links to its page in depth, with every detail.

## Reference

| Doc | What it covers |
| --- | --- |
| [Configuration](docs/configuration.md) | Every setting of `config.json` and the profile, with its type, default and effect |
| [Conventions](docs/contracts.md) | What Workbench expects of a ticket tool, the ledger, the dev env's lock, a ticket's documents and captures |
| [The ticket plugin](docs/ticket-plugin.md) | The ticket tool and skills this repository ships as a Claude Code plugin: install, config, team packs |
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
