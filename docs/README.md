# Workbench docs

Documentation for Workbench: how to set it up for your workflow, what it expects of the tools around it, and how it works inside. For installing and using it, see the [main README](../README.md).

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

The [example profile](../examples/profile/README.md) configures every integration for a fictional team, and the [demo world](../testdata/demo/README.md), a ticket of that team's in review, is where the README's review screenshots are taken.

These docs are Markdown with Mermaid diagrams, so they read best in Workbench itself: open one and switch to Preview or Editor and Preview with the buttons at the top right.
