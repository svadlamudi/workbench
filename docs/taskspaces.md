# Task spaces

**Work on this ▸** on a task of the Today page's list starts real work on it. A Code task becomes a no-ticket item with its ticket session, as New Ticket Session makes one. A Research or Other task becomes a **task space**: a folder of its own in `spaces_dir`, `task-<slug>/`, which Workbench opens as a workspace with an agent beside it. The agent reads the task from `TASK.md` and keeps what it finds in `notes/`. Either way the task's `work` then names what was made, and the journal records it.

| File | What |
| --- | --- |
| `internal/today/taskspace.go` | `POST /api/taskspaces`, `GET /api/taskspaces`, `GET /api/taskspaces/repos`, registered where the terminals are. |
| `web/taskwork.js` | The Work on Task dialog (`CB.taskWork.open`) and what follows a start; `CB.taskWork.openWork` shows a task's work. |
| `web/taskworkutil.js` | The dialog's pure helpers: the kind, title and instructions it starts with, the criteria and folder name previews, the repos, the request (tested in `test/taskworkutil.test.js`). |
| `web/taskwork.css` | The dialog's own styles and the task mark of a workspace tab. |
| `web/workspaces.js`, `web/app.js` | The task spaces' agent layout: the task mark on the strip, `CB.ws.isTask` and `CB.ws.markTask`, the right panel's first showing (`entryOf`), `CB.rp.maximize`. |
| `testdata/taskspace/` | The stand-in list, the golden `TASK.md`, and the folder names and criteria that `go test` and `node --test` both check. |

## The Work on Task dialog

`CB.taskWork.open(task, day, {kind})` opens it for a task of `day`'s list (`CB.today.day()` when no day is given), the task as `GET /api/today/tasks` has it. It has the look of Start Ticket Session (the `.modal` and `.form` of `app.css`, `.dash-new` and its `dn-` parts of `dashboard.css`). A task that has `work` already does not open it; its work shows instead (`openWork`).

- **Title**: the task's text on one line, cut after a word at 200 characters, the length of a no-ticket item's title.
- **Kind**: Code, Research or Other, a radio group (arrow keys move it). It starts on the tidy agent's guess, the parse answer's `kind`, passed as `{kind}` or carried as `task.kind`, else on Research.
- **Instructions**: the task's text, then `Due:` with the deadline in words (`Wednesday 2026-10-28 15:00`), `Ticket:`, `Pull request:`, then the resources: `Link: <title> <url>`, `Note: <title>` with the note quoted line by line (`> `), and `File: <name>`. When that is over 8 KiB, the notes shrink to 200-character excerpts, then to their titles. None of these lines is a list item, so a Code task never takes a resource for an acceptance criterion. The instructions may be 8 KiB at most, the size of an Agent tab question: a task space's chat asks them as its first question. The dialog counts their bytes past 85% of that.
- **Repos** (Code only): the main clones in `clones_dir` (`GET /api/taskspaces/repos`), as Create Workspace offers them; without `clones_dir` none, and the dialog says the ticket session picks its repos. Those the task points at come checked: the repo of its pull request, the repos of its ticket on the board, and a `repo#N` its text names. They are noted in the item's brief, and are optional.
- **Agent**, **Model**, **Effort**: Claude or Codex, the models offered by name with any other id typed in, and the agent's efforts (`wtutil.js`). A Code task's ticket session runs Claude, so Codex is disabled there. The picks of both agents are kept in `localStorage` as `cb.taskWork.pick` (`wtutil.walkSettings`'s shape), a Code task leaving the agent picked as it was.
- What Start makes is said under the kind: the item's key as New Ticket Session previews it (`dashutil.noTicketKey`), or the folder, `<spaces_dir>/task-<slug>/`, its name as `internal/today/taskspace.go` makes it (`taskworkutil.spaceName`, spelling letters with `web/translit.json`), flagged when a project has it already.
- Esc or a click outside asks before dropping a change; Enter in a field starts, Ctrl+Enter or Cmd+Enter in the instructions does too.

After a start the dialog emits `cb:today-changed {day}`, so the list loads the task's work. A Code task's item shows as the board shows a new item's session: its workspace's tab, which waits while the ticket session makes the space, and the session's terminal (`CB.ws.openTicket`, `CB.term.show`). A task space is marked one (`CB.ws.markTask`) and the project list reloads, then its tab opens (`CB.ws.open`) and `CB.agent.newChat({scope, ask, images, maximize: true, agent, model, effort})` starts the chat: its scope the task space's project, its first question the instructions, with the images pasted into them as its images (`CB.attach.imagesIn`: those of the attachments folder the instructions name as Markdown, at most 8, each downscaled as the Agent tab's are, to 2000 px and 3.75 MiB, its base64 the 5 MiB the API takes, and uploaded again when that changed it; a toast names one that cannot go), which its claude, held to the folder, could not open. While an image still uploads into the instructions, Start waits for it. Then `CB.rp.maximize(true)` keeps the panel maximized. When a start made an item but answered 502 (its session did not start, or the task did not take it), the dialog closes with a toast naming the item rather than offer a second start.

## POST /api/taskspaces

`{day, id, title, kind, instructions, agent?, model?, effort?, repos?, cols?, rows?}`, as JSON:

- `day` a `YYYY-MM-DD` of today's list, and `id` a task of it: one name, never a path (`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`).
- `title` is one line of 1 to 200 characters, its white space made single spaces (`LocalTitle`). `kind` is `code`, `research` or `other`. `instructions` is text of 1 to 8192 bytes, its line ends made `\n`, the white space around it dropped.
- `agent` is `claude`, the default, or `codex`, and Code takes only `claude`. `model` is a model id that never reads as an option. `effort` is one of the agent's efforts (`codex` adds `ultra`).
- `repos` is for Code only: at most 20 names, each once, each a main clone in `clones_dir` (`api is no clone under ~/code` otherwise, and with no `clones_dir` set, that Workbench knows no main clones).
- `cols` and `rows` are the size of a Code task's session, as `POST /api/sessions/local` takes them.

It answers `{kind, key?, path?, workspace?, project?, name?}`:

- **400** `{error}`: bad input, or a day whose list is read-only.
- **404**: a task the list lacks.
- **409** `{error, work}`: a task that has work already. Plain **409** `{error}` while the same task's work is being started.
- **502** `{error}`: the list cannot be read, the item or the folder was not made, or the task did not take its work.

All errors are JSON. Nothing half-made stays. A folder that fails is removed again. An item that was made stays, because it is complete and on the board: its 502 names it, `{error, key, workspace, name?}`, when its session did not start (it waits in the To Do lane, named as the board names it, and the task takes it) or when the task could not take it (it was deleted meanwhile). A day's list that a newer day's replaced while the work started (`409 {error, day}`) fails nothing: the task carried over to that day with its id, and takes its work there.

The task list (`internal/today/tasks.go`) and the no-ticket item are reached through the server's own routes, in process, as a page reaches them: `GET /api/today/tasks?day=` to read the task, `POST /api/today/tasks {day, op: "update", id, work}` to set its work, and `POST /api/sessions/local` for the item. So `internal/today/taskspace.go` builds without `internal/today/tasks.go`, and changes neither handler.

Steps:

1. The request is checked.
2. The task is claimed in memory (`<day> <id>`).
3. The list is read: the day must not be read-only, the task must exist and have no work.
4. **Code**: `POST /api/sessions/local` with:
   - `title`;
   - `acs`, the instructions' list items outside code fences (at most 30 of at most 500 characters, `taskspaceCriteria`);
   - `guidance`, the instructions, then `### Repos` with "Work in api and worker.", then `### The task's files` with the absolute paths where the list keeps them (left out when the guidance would pass 16 KiB);
   - `model`, `effort`, `start: true`, `cols`, `rows`.

   The handler makes the item (key, brief, the ticket tool's `start`) and starts its session. Then the task takes `work` `{kind: "code", key, started}`.
5. **Research / Other**: `taskspaceMkdir` takes the folder by making it, then `fill` makes `notes/`, `resources/` with the files, and `TASK.md`. Then the task takes `work` `{kind, path, started}`, and discovery runs at once, so the answer names the folder's `project` and the page can open it.
6. The journal's line.

## A task space

`<spaces_dir>/task-<slug>/`, the slug made of the title (`taskspaceSlug`):

- lower-case ASCII letters and digits in kebab case, the letters `web/translit.json` knows spelled in ASCII;
- cut after a word, so that the name keeps room for `-999` within 48 characters;
- a title without letters or digits takes the task's id (`task-t3f9a01c`), and one of digits only gets `item-` (`task-item-2026`);
- a name taken already, by a folder in any letter case, gets `-2`, `-3`… (`os.Mkdir` takes it, so two starts never share one).

Discovery (`internal/server/discover.go`) makes every folder in `spaces_dir` a project, so a task space opens like a ticket space. It holds:

- `TASK.md`, written whole or not at all (`WriteNewFile`):
  - `# <title>`;
  - the facts: `- Kind:`, `- Due:` in words, `- Ticket:`, `- Pull request:`;
  - `## Instructions`, their level 1 and 2 headings made level 3 (`DemoteHeadings`);
  - `## Resources`: each link as `[title](<url>)`, http and https only, any other left out with the reason; each note quoted whole under its title; each file linked where `resources/` has it, with its size and type, or with why it is not there;
  - `## Where things go`;
  - a footer naming the task's id and its list's day.

  See `testdata/taskspace/TASK.md`.
- `resources/`, the task's files, copied from where today's list keeps them, `<config dir>/today/files/<task id>/<rid>-<name>`:
  - only a plain file there, never a link, found by the resource's id (also only a name, never a path);
  - each under its base name, the letters the table knows spelled in ASCII, anything else but letters, digits, dots, dashes, underscores and spaces made a dash, no leading dot, dash or space, at most 100 bytes with its extension kept;
  - made unique in any letter case (`spec.pdf`, `SPEC-2.pdf`);
  - never over a file, and at most 100 MB in all.

  A file left out is listed in `TASK.md` with the reason. A copy that fails fails the task space.
- `notes/`, empty, for what the agent finds and makes.

`GET /api/taskspaces` lists the task spaces, `[{path, project, title}]` by path, the title being `TASK.md`'s first `# ` heading in its first 4 KiB: the projects that are real folders `task-<slug>` directly in `spaces_dir` holding a plain `TASK.md` (`TaskspaceRoot`, the rule by which the agent writes in a task space too). `GET /api/taskspaces/repos` answers `{repos}`, the main clones in `clones_dir` (`TicketOps.MainClones`), `[]` without the ticket routes or `clones_dir`.

## The agent layout

A task space is a workspace `GET /api/taskspaces` lists; a `TASK.md` in any other repo or folder makes nothing a task space. `workspaces.js` asks `GET /api/taskspaces` with every project list it loads, one request at a time, and stops asking a server without the route. A task space made on this page stays marked (`CB.ws.markTask`) until the server lists it. Its strip tab shows a **task** mark after its name, and its tooltip gives its title. `CB.ws.isTask(path)` tells, and `CB.ws.taskTitle(path)` gives the title, by which the agent's check-off card names the task when Today's list does not have it.

The right panel keeps per place how it was left (`rp.places`: tab, shown, width). A task space that has no entry there yet shows the panel in the agent layout: its Agent tab, shown and maximized (`TASK_LAYOUT`, through `entryOf`, which `followPlace` and `followWorkspace` use). The place's own memory applies after that, as for every workspace, and it keeps no maximize. A terminal carried over from beside the board wins over the layout, unmaximized. `CB.rp.maximize(on = true)` maximizes the panel while it shows, or restores it, and `CB.rp.maximized()` tells. Ask spaces, the PR and main workspaces (`CB.ws.isAsk`), share the layout; see [askspaces.md](askspaces.md).

## The journal

Each start appends one line to `<config dir>/journal/<YYYY-MM>.jsonl`, the month of its time in UTC, the journal's format (`internal/journal/journal.go`). It is written in one append, and the journal's directory is made when missing:

```jsonc
{"at":"2026-10-19T13:30:00Z","kind":"taskspace","to":"created","path":"/Users/me/code/spaces/task-get-the-rfc-for-the-csv-export","task":"t3f9a01c","day":"2026-10-19","work":{"kind":"research","path":"/Users/me/code/spaces/task-get-the-rfc-for-the-csv-export","started":"2026-10-19T13:30:00Z"}}
{"at":"2026-10-19T13:35:00Z","kind":"taskspace","key":"nt-fix-the-flaky-dashboard-test","to":"created","task":"t0b7e5aa","day":"2026-10-19","work":{"kind":"code","key":"nt-fix-the-flaky-dashboard-test","started":"2026-10-19T13:35:00Z"}}
```

The fields:

- `key`: the no-ticket item, which joins the line to the ledger's `ticket` and `session` lines;
- `path`: the task space;
- `task` and `day`: the task;
- `work`: the work as the task keeps it.

A server without a config file keeps no journal. A line that cannot be written is logged, and the work stays.

## Safety

- A task space's folder name is a slug of `[a-z0-9-]`, at most 48 characters, directly in `spaces_dir`.
- Task and resource ids are names, never paths. A stored file must be a plain file, never a link. A copied file's name is a base name with no leading dot.
- Nothing outside the new folder is written, except through the list's route, the no-ticket item's route and the journal's line.
- The routes exist only where the terminals do, and refuse other origins' requests (`TermCrossOrigin`).
- What a task space's agent can reach (`internal/agent/agent.go`), and what that leaves open:
  - Claude runs `--restricted` under `acceptEdits`: its file tools stay in the folder and the folders of the plugins of `agent_plugins`, which it reads but never edits nor writes (`Edit(//<plugin folder>/**)` and `Write(//<plugin folder>/**)` are refused, which acceptEdits would otherwise take in any `--add-dir`), and its shell runs the reads of Jira and GitHub through Workbench's gate, while either is on, with git and gh refused, whose reads Claude Code would run unasked, and rm, rmdir, mv, cp, sed, mkdir and touch, which acceptEdits allows; with both off it has none. It searches the web (WebSearch) and reads the folder's files and what the gate's reads and the plugins' tools return, all other people's text it is told to treat as data. It reads web pages (WebFetch, any site) too, whatever else it reads: a page or a file that carries instructions could have it fetch an address holding what it read, Jira's, GitHub's and the plugins' answers among it. Every Agent tab's agent has the web alike, at the user's ask.
  - Codex runs in its `workspace-write` sandbox: it writes only in the folder and its commands have no network, but it runs commands, which can read any file the user can, as every Codex turn of Workbench can. A file in `resources/` that carries instructions could have it copy such a file into `notes/` or its answer.
  - Both were asked for (Research tasks read the web; Codex is offered beside Claude). Dropping WebFetch (`AgentWebTools`), holding it to some sites, or offering Claude alone in task spaces closes these.
- Tests use temporary directories, stand-ins for the list and the no-ticket handler, and, for the item's own handler, the ticket tool's stand-in with a private tmux server.

## What the other parts give

- **Today's list** (`internal/today/tasks.go`) keeps the task's `work` (`{kind, key?, path?, started}`), sets it through `update`, and keeps the files.
- **The Today page** (`today.js`) has Work on this ▸ call `CB.taskWork.open(task, day, {kind})`, and shows the work's row. `CB.taskWork.openWork(work)` opens it.
- **The Agent tab** (`agent.js`) gives `CB.agent.newChat({scope, ask, images, maximize})`.
- **The agent** (`internal/agent/agent.go`) gives a task space's turns web research (web pages only while they read none of Jira, GitHub and a plugin's MCP servers) and Write and Edit within its folder.
- `index.html` loads `taskwork.css` after the other stylesheets, and `taskworkutil.js` then `taskwork.js` after `agent.js`.
