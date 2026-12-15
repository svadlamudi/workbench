# Workbench docs

Documentation for Workbench: how to set it up for your workflow, what it expects of the tools around it, and how it works inside. For installing and using it, see the [main README](../README.md) and its [guides](guide/README.md).

## Guides

| Guide | How to | In depth |
| --- | --- | --- |
| [Installing Workbench](guide/install.md) | Install it, sign in, add a project, move over from codebrowse | [every detail](guide/in-depth/install.md) |
| [Your setup](guide/setup.md) | Install the ticket plugin; wire in your profile, ticket tool, skills and Jira writes | [every detail](guide/in-depth/setup.md) |
| [Today and the Queue](guide/today.md) | Start your day: who waits on you, what to wrap up, your list, the standup | [every detail](guide/in-depth/today.md) |
| [Working a ticket](guide/board.md) | Start a ticket session, follow it, review its hand-off, pull in main, approve, clean up | [every detail](guide/in-depth/board.md) |
| [Reviewing changes](guide/review.md) | Review the code, the plan and the QA evidence, comment on screenshots and videos, send rounds | [every detail](guide/in-depth/review.md) |
| [Walkthroughs](guide/walkthroughs.md) | Follow a walkthrough, have one written, write your own | [every detail](guide/in-depth/walkthroughs.md) |
| [Reading and editing code](guide/code.md) | Navigate, search, edit and save, hand code to Claude, link to a line | [every detail](guide/in-depth/code.md) |
| [Agents, ask spaces and questions](guide/agent.md) | Chat beside your work, open a PR or main to ask about it, ask how code works | [every detail](guide/in-depth/agent.md) |
| [Security](guide/security.md) | Sign-in, what may be read and written, remote access, what the agents and commands may do | |
| [Development](guide/development.md) | Build, test, the leak guard, retake the screenshots | |

## Reference

| Doc | What it covers |
| --- | --- |
| [Configuration](configuration.md) | Every setting of `config.json` and the profile, with its type, default and effect: the folders, the ticket tool, Jira and its workflow, the dev env's lock, the session operations and their built-in prompts, the PR announcement, templates and texts; which feature each setting turns on; `GET /api/profile`; `-check-config`, `-print-config` and `-print-prompt`. |
| [Conventions](contracts.md) | What Workbench expects of a ticket tool (the commands it runs, their output and exit codes), the ledger's files and fields, the dev env's lock and queue files and commands, a ticket's documents, captures and walkthroughs, the messages it types into a ticket's session, the ticket check's state files, the neutral vocabulary of the tests, and what the agents need of Claude Code: `--restricted`, `--plugin-dir`, `installed_plugins.json` and plugin manifests. |
| [The ticket plugin](ticket-plugin.md) | The Claude Code plugin in `plugin/` that runs the ticket workflow: its skills, `ticket` and `ticket-check`, installing it, its config's layers and keys, the checks' schema, the tools a team names and their fallbacks, the QA env and its adapter, and how to write a team pack. |
| [Architecture](architecture.md) | The Go server: how it reads the settings and the profile (`internal/config/config.go`, `internal/config/profile.go`, `internal/config/operations.go`, `internal/config/texts.go`, `GET /api/profile`, the start probe), projects, indexing, gopls, unsaved buffers, saving and drafts, the generated `go.work`, auth, the ticket refresh and close-out, the dev env's lock, the Today page, Pull in latest main, and the HTTP API. |
| [Frontend](frontend.md) | The browser UI: the profile it words and gates itself by (`web/profile.js`), the scripts and their hooks, the Monaco editor, editor groups, the review tab, menus and actions, the keyboard policy, navigation and deep links, walkthroughs, the Markdown preview, zoom and the theme. |
| [History](history.md) | Every durable store of past work (the ledger and its archive, the journal, the daily task lists and their files, reviews, agent chats, briefings, task spaces, ask spaces, the Board's parked sessions): paths, formats, retention and jq recipes. |
| [Reviews](reviews.md) | The Board's Review mode of other people's PRs: `GET /api/prs/reviews`, how it finds the PRs, their tickets' Jira teams and your part in each, the sections, its cache, and the review board's lanes and filters. |
| [Task spaces](taskspaces.md) | Work on this: a task of the Today page's list becomes a no-ticket item with its session, or a task space with `TASK.md` and its agent. |
| [Ask spaces](askspaces.md) | PR, review and main workspaces to ask questions in: a pull request at its head compared with its base, a ticket's pull requests each compared with its own (with Run Reviewer), or the latest main of the repos picked, beside the read-only agent; their routes, folders, refresh, cleanup and journal lines. |

The [example profile](../examples/profile/README.md) configures every integration for a fictional team, and the [demo world](../testdata/demo/README.md), a ticket of that team's in review, is where the README's screenshots are taken.

These docs are Markdown with Mermaid diagrams, so they read best in Workbench itself: open one and switch to Preview or Editor and Preview with the buttons at the top right.
