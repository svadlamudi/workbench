# Workbench docs

Documentation for Workbench: how to set it up for your workflow, what it expects of the tools around it, and how it works inside. For installing and using it, see the [main README](../README.md) and its [guides](guide/README.md).

## Guides

| Guide | What it covers |
| --- | --- |
| [Installing Workbench](guide/install.md) | Requirements by OS, `make install`, the service, renamed from codebrowse |
| [Reading and editing code](guide/code.md) | Navigation, search, the palette, the editor, projects, editing, keyboard shortcuts, deep links |
| [Reviewing changes](guide/review.md) | Changes against main, review marks, comments on the plan and captures, review rounds, pull requests |
| [Walkthroughs](guide/walkthroughs.md) | Step-by-step tours of code, a ticket's written before you review it, `workbench tour` and `workbench walkthrough` |
| [The Board and tickets](guide/board.md) | The Board's lanes, refresh and close-out, a ticket's work from start to Submit, Pull in latest main, sessions |
| [Today and the Queue](guide/today.md) | Today's overseer and cards, the standup, and the dev env's lock and queue |
| [Agents, ask spaces and questions](guide/agent.md) | The Agent tab, its access and plugins, ask spaces and Ask a Question |
| [Your setup](guide/setup.md) | The profile, the ticket tool, the skills, the ticket check, configuration, Jira writes |
| [Security](guide/security.md) | Sign-in, what may be read and written, remote access, what the agents and commands may do |
| [Development](guide/development.md) | Building, testing, the leak guard, the demo screenshots, the source layout |

## Reference

| Doc | What it covers |
| --- | --- |
| [Configuration](configuration.md) | Every setting of `config.json` and the profile, with its type, default and effect: the folders, the ticket tool, Jira and its workflow, the dev env's lock, the session operations and their built-in prompts, the PR announcement, templates and texts; which feature each setting turns on; `GET /api/profile`; `-check-config`, `-print-config` and `-print-prompt`. |
| [Conventions](contracts.md) | What Workbench expects of a ticket tool (the commands it runs, their output and exit codes), the ledger's files and fields, the dev env's lock and queue files and commands, a ticket's documents, captures and walkthroughs, the messages it types into a ticket's session, the ticket check's state files, the neutral vocabulary of the tests, and what the agents need of Claude Code: `--restricted`, `--plugin-dir`, `installed_plugins.json` and plugin manifests. |
| [Architecture](architecture.md) | The Go server: how it reads the settings and the profile (`internal/config/config.go`, `internal/config/profile.go`, `internal/config/operations.go`, `internal/config/texts.go`, `GET /api/profile`, the start probe), projects, indexing, gopls, unsaved buffers, saving and drafts, the generated `go.work`, auth, the ticket refresh and close-out, the dev env's lock, the Today page, Pull in latest main, and the HTTP API. |
| [Frontend](frontend.md) | The browser UI: the profile it words and gates itself by (`web/profile.js`), the scripts and their hooks, the Monaco editor, editor groups, the review tab, menus and actions, the keyboard policy, navigation and deep links, walkthroughs, the Markdown preview, zoom and the theme. |
| [History](history.md) | Every durable store of past work (the ledger and its archive, the journal, the daily task lists and their files, reviews, agent chats, briefings, task spaces, ask spaces, the Board's parked sessions): paths, formats, retention and jq recipes. |
| [Reviews](reviews.md) | The Board's Review mode of other people's PRs: `GET /api/prs/reviews`, how it finds the PRs, their tickets' Jira teams and your part in each, the sections, its cache, and the review board's lanes and filters. |
| [Task spaces](taskspaces.md) | Work on this: a task of the Today page's list becomes a no-ticket item with its session, or a task space with `TASK.md` and its agent. |
| [Ask spaces](askspaces.md) | PR, review and main workspaces to ask questions in: a pull request at its head compared with its base, a ticket's pull requests each compared with its own (with Run Reviewer), or the latest main of the repos picked, beside the read-only agent; their routes, folders, refresh, cleanup and journal lines. |

The [example profile](../examples/profile/README.md) configures every integration for a fictional team, and the [demo world](../testdata/demo/README.md), a ticket of that team's in review, is where the README's screenshots are taken.

These docs are Markdown with Mermaid diagrams, so they read best in Workbench itself: open one and switch to Preview or Editor and Preview with the buttons at the top right.
