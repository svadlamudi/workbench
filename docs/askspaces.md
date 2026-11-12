# Ask spaces

An **ask space** is a workspace to ask questions in rather than to change code in, beside the ticket spaces and the task spaces of `spaces_dir`. Its folder holds detached worktrees of your main clones, the git checkouts directly in `clones_dir` (see [configuration.md](configuration.md); without it there is none to take worktrees of), and it opens beside the workspace's agent, which reads it with read-only tools as it reads any workspace.

- A **PR space**, `<spaces_dir>/pr-<repo>-<n>/<repo>`, holds pull request `n` of the repo at its head. Its changes are compared with its fork, the commit where its head left the PR's base (`origin/<base>`, or once merged the merge commit's first parent), so the Changes view, a review tab, the agent's snapshot and a walkthrough show exactly the PR's diff, as `origin/<base>` moves on and once the PR is merged too.
- The **main space**, `<spaces_dir>/main/<repo>`, holds each repo you pick at its freshly fetched `origin/main`, for questions on how the code works now.

**Ask a question** at the end of the Dashboard's header (or **A** on the Dashboard) asks how code works in one of them, or in a ticket's workspace, in a conversation that reads and explains only, whose answers can become walkthroughs of their code: see [Ask a Question](#ask-a-question).

Open a PR space with ⧉ on a PR's line in the Today page's PR inbox, What can I wrap up?'s detail (or PR workspace in the ⋯ menu of a wait about the PR in Who's waiting on me? and its detail), with **Open PR Workspace…** in the workspace strip's **+** menu (a link to paste), or with **Open PR workspace** on a PR row of a ticket's drawer or a session panel on the board (`dashboard.js`). Open the main space with **Open Main Workspace…** in the same menu. Opening a space that is there already brings it up to date. **Clean Up Space…** in its tab's right-click menu removes it.

| File | What |
| --- | --- |
| `askspace.go` | `GET /api/askspaces/pr`, `POST /api/askspaces`, `GET /api/askspaces`, `GET /api/askspaces/repos` and `POST /api/askspaces/remove`, registered where the terminals are. |
| `question.go`, `agent.go` | A question's conversation (kind `question`): its rules and its read-only command line, and the answer a walkthrough of code tours. |
| `walkthrough.go` | The walkthrough of an answer's code, `mode: "code"` of `POST /api/walkthrough/generate`. |
| `web/askspace.js` | `CB.askSpace`: the PR dialog (`openPR(url)`), the main dialog (`openMain()`), Ask a Question (`ask()`), the cleanup dialog (`cleanUp(path)`), and what follows a start: the tab in the agent layout, a PR space's first question, its Changes view back on its Default base. |
| `web/askspaceutil.js` | The pure helpers: a PR link read and made canonical, the folder names (as `askspace.go` makes them), the first question, the toasts, what a PR space's Default base is, the repos offered, the request bodies, and Ask a Question's: the repos picked and kept, the tickets whose workspace is there, the question's request, the recent questions and what Ask does (tested in `test/askspaceutil.test.js`). |
| `web/askspace.css` | The dialogs' own styles, Ask a Question's among them, the **ask** mark of a workspace tab, the Today row button. |
| `web/dashboard.js` | **Ask a question** at the header's end, and **A**. |
| `web/agent.js`, `web/agentutil.js` | A question's chat: no proposals, **Walkthrough** under each answer, its code links; `CB.agent.newChat({…, kind})` and `CB.agent.openIn`. |
| `web/walkthrough.js`, `web/wtutil.js` | `CB.walk.answer`: the walkthrough of an answer's code, named by the question it answers, opened beside the panel, beside the way back to the walkthrough of the changes; each walkthrough's chat its own. |
| `web/workspaces.js`, `web/app.js` | The strip: the **ask** mark and tooltip, the **+** menu's two items, the tab menu's Clean Up Space…, `CB.ws.isAsk`, `CB.ws.askSpace` and `CB.ws.markAsk`; the agent layout of a space shown the first time (`entryOf`). |
| `web/today.js` | The PR inbox lines' **Open PR workspace** button (⧉), and **PR workspace** in the ⋯ menus of the waits about PRs (Who's waiting on me? and its detail). |
| `testdata/askspace/` | `names.json`, the PR links and repos with the folders they get, which `go test` and `node --test` both check; `gh.sh`, the stand-in for gh the Go tests install. |

## The PR dialog

`CB.askSpace.openPR(url)` opens it, with the PR's link filled in and looked up at once; without `url` the link field comes first. A link to one of the PR's tabs (`/files`, `/commits/<id>`, `/checks`), with a query or a fragment, is made the PR's own (`askspaceutil.normalize`), and so is `OWNER/REPO#N`. Look Up, or Enter in the field, asks `GET /api/askspaces/pr?url=`, and the dialog shows:

- **Repo**: `OWNER/REPO` and the clone it is fetched into;
- **PR**: its number, title and state (merged or closed shown);
- **Base**: the PR's base branch, and `origin/<base>`, what its changes are compared with, from where its head left it;
- **Workspace**: the worktree's folder, and whether the space is there already, and if so whether its worktree would stay as it is (uncommitted changes, commits of its own, a branch checked out).

Start (Open for a space that is there) sends `POST /api/askspaces {kind: "pr", url}`. Esc or a click outside closes the dialog, but not while Start runs. It has the look of Start Ticket Session (`.modal`, `.form`, `.dash-new` and its `dn-` parts).

## The main dialog

`CB.askSpace.openMain()` lists the main clones in `clones_dir` (`GET /api/askspaces/repos`; with no `clones_dir`, `Set clones_dir to pick repos`), each checked, those the main space holds already marked **there**, with All and None. Start sends `POST /api/askspaces {kind: "main", repos}`.

## After a start

The space is marked an ask space (`CB.ws.markAsk`), the project list reloads, a PR space's project goes back to its Default base (below), and its tab opens (`CB.ws.open`). A new space gets a new chat in its scope, the panel maximized (`CB.agent.newChat({scope, ask, maximize: true})`, then `CB.rp.maximize(true)`):

- a PR space's first question names the PR, its head, its base and its fork, and asks for a short overview (`askspaceutil.prNote`):

  > This workspace is pull request api#175, “Retry the invoice export” (https://github.com/acme/api/pull/175): api is checked out at its head 1a2b3c4 and compared with origin/main at 9f8e7d6, where it forked, so its changes are the PR's diff. Give me a short overview of what it changes and how, then I'll ask about the details.

- the main space's chat waits for your question.

A space that was there already only opens. A toast says what became of each worktree (`askspaceutil.outcomeText`): `Made pr-api-175: api at the PR's head 1a2b3c4`, `Brought pr-api-175 to the PR's latest head 5d6e7f8`, `api has uncommitted changes, so it stays at 1a2b3c4`, `main: web added, api and worker brought up to date`.

### The compare base

Workbench compares a workspace with the base its Changes view picked, kept per project in `localStorage` (`base.<project>`), else with the base a feature names for the workspace, a PR space's fork (`server.workspaceBase` of `workbench.go`, whose hook `askspaceBase` reads the space's marker), else with the default bases (`gitdiff.go`: the latest fork point from `origin/main`, `origin/master`, `main` or `master`). The Changes view, a review tab (`GET /api/file/base`) and the agent's snapshot send the base picked, none for Default, and the walkthrough generator asks for none: so with Default they all show the PR's own diff. The fork is shown under the PR's base, `origin/main` (`base` of `GET /api/changes`, and of the worktree's repo there; the walkthrough's and the agent's diff is against the fork itself), and the base menu's Default says `where the PR forked from origin/main` (`askspaceutil.defaultNote`). Opening a PR space puts its project back on Default (`defaultBase`), forgetting a base picked for an earlier space of its name; a base picked from the menu afterwards stays the project's. The main space names none: its worktrees are at the default bases' commits.

`askspace.go` finds the fork each time it opens a PR space and keeps it in the marker (`fork`): `git merge-base <head> origin/<base>` for a PR open or closed, `git merge-base <head> <merge commit>^1` for one merged, whose merge commit's first parent is the base as it was then (with a merge commit, a squash or a rebase alike). Pinned so, the fork stays put as `origin/<base>` moves on, which any fetch of the clone moves: a PR merged with a merge commit, GitHub's default, whose head `origin/<base>` then holds, still shows its diff, the same three-dot diff as GitHub's. Only a PR space's marker names a base, never a file a repo commits.

## POST /api/askspaces

`{kind: "pr", url}` or `{kind: "main", repos}`, as JSON:

- `url` is a pull request's link, `https://HOST/OWNER/REPO/pull/N`, as the ticket routes take one (`validPRURL`): no user, query or fragment, `N` from 1 to 999999999, a repo whose name holds a letter or a digit.
- `repos` are 1 to 20 names of main clones in `clones_dir` (`ticketOps.mainClones`), each once, no two whose worktrees would share a folder (`my_repo` and `my-repo`).

It answers the space's mark (below) with `{path, project, new, results}`, `results` saying for each worktree asked for `{name, path, head, outcome, note}`, `outcome` one of:

- `created`: the worktree was added to the space;
- `updated`: it was moved to the new head;
- `current`: it was at the head already;
- `kept`: it stays as it is, `note` saying why: `has uncommitted changes`, `has commits of its own`, `is on branch me/x`, `is no worktree of ~/code/api`, `cannot be read by git`;
- `failed`: `note` says why (git's last line).

The errors, all JSON `{error}`:

- **400**: bad input.
- **404**: a PR whose repo has no clone in `clones_dir` (`no clone of acme/api under ~/code: clone it there first`), or no `clones_dir` at all.
- **409**: a clone whose `origin` is another repo (`repoSlug` of `remote.origin.url`, read raw), a folder of the space's name that is no space Workbench made, or a space being made, refreshed or removed meanwhile.
- **502**: `spaces_dir` is no directory, gh could not read the PR, the fetch failed, or a new PR space's worktree could not be added. A main space answers 200 while one of its worktrees was placed; one made in the request whose every worktree failed answers 502.

A space made in the request that fails is removed again: its worktrees with `git worktree remove --force`, then its folder.

### A PR space

1. The link is read, and the space's name taken (`pr-<repo>-<n>`), so that no other request makes, refreshes or removes it meanwhile.
2. A folder of that name must be a PR space of the same PR, or not be there.
3. The clone: the main clone in `clones_dir` named as the repo, in any letter case, whose `origin` is the PR's repo.
4. `gh pr view <url> --json number,title,state,baseRefName,headRefOid,mergeCommit`, through the login shell. The base branch must be a name git takes as an argument (`askspaceBranch`: no leading dash, dot or slash, no `..`, no part starting with a dot or ending in `.lock`).
5. `git -C <clone> fetch --quiet --no-tags origin +refs/heads/<base>:refs/remotes/origin/<base> +refs/pull/<n>/head:refs/workbench/pr/<n>`, and the head is the commit fetched. A merged PR fetches its merge commit by its id in place of the base branch, which may be gone (a stacked PR's): `… origin +refs/pull/<n>/head:refs/workbench/pr/<n> <merge commit>` (`fetchPR`). No refspec of origin names `refs/workbench/`, so no fetch or prune of the clone moves or deletes the head's ref, and a branch of origin named `pr/<n>` is left alone.
6. The fork, the commit its changes are compared with: `git merge-base <head> origin/<base>`, or `<merge commit>^1` for a merged PR (`mergedBy`; one whose merge commit is its head, pushed onto the base, tells nothing of the base and goes as one not merged). None found, as for unrelated histories, leaves the default bases.
7. A new space: the folder and its marker, then `git -C <clone> worktree add --quiet --detach <space>/<repo> <head>`. A worktree deleted by hand that the clone still records there is cleared first (`git worktree remove` of a missing worktree drops its record alone).
8. A space there: its worktree follows the head while that loses nothing (below).
9. The marker is written, with the fork found, the journal gets its line, and discovery runs at once, so the answer names the project.

### The main space

The name `main` is taken, the folder made with its marker when missing, and for each repo picked: its default branch (`refs/remotes/origin/HEAD`, else `main`) fetched as a PR's base is, into `refs/remotes/origin/<branch>`, then its worktree `main/<repo>` added at `origin/<branch>`, or brought there. Worktrees of repos not picked this time stay as they are.

### Bringing a worktree up to date

A worktree there already moves to the new commit with `git checkout --quiet --detach <commit>` when that loses nothing: it is a worktree of the clone, clean (`git status --porcelain` empty: untracked files count, as `git worktree remove` counts them), detached, and at the commit Workbench put it at last (which a force-pushed PR leaves behind) or behind the new one. Otherwise it stays, and its result says why.

## A space's folder

- `<repo>/`: a worktree per repo, its folder the clone's name in kebab case (`askspaceSlug`: `My_Repo.JS` gives `my-repo-js`), at most 60 characters.
- `.workbench-askspace.json`, the marker, written whole (`writeFileAtomic`): what the space is. A folder without it is no ask space, and the routes never touch it.

  ```json
  {
    "kind": "pr",
    "url": "https://github.com/acme/api/pull/175",
    "repo": "acme/api",
    "number": 175,
    "title": "Retry the invoice export",
    "state": "OPEN",
    "base": "origin/main",
    "fork": "9f8e7d6c…",
    "trees": [{"name": "api", "dir": "api", "branch": "main", "head": "1a2b3c4d…"}],
    "created": "2026-10-19T13:30:00Z",
    "refreshed": "2026-10-19T15:02:00Z"
  }
  ```

  `base` is the PR's base branch as origin's ref, `fork` the commit its changes are compared with, found as it was opened last (left out when git found none). `trees[].head` is where Workbench put the worktree last; a worktree kept as it was keeps its entry. The main space's has `kind: "main"`, no PR fields, and a tree per repo with its branch.

`GET /api/askspaces` lists the projects that are ask spaces (`askspaceRoot`: a real folder `pr-<repo>-<n>` or `main` directly in `spaces_dir`, holding a plain marker of that kind), `[{path, project, kind, url?, repo?, number?, title?, state?, base?, fork?, trees, created, refreshed?}]` by path. `GET /api/askspaces/pr?url=` answers `{url, ref, repo, number, title, state, base, head, clone, path, worktree, exists, kept}` with the errors of a PR's start (but 502 for gh only; it fetches nothing). `GET /api/askspaces/repos` answers `{repos}`, the main clones in `clones_dir`, none without it.

## The agent layout

`workspaces.js` asks `GET /api/askspaces` with every project list it loads, one request at a time, stops asking a server without the route, and tells `cb:askspaces` when the list changed, and once the first answer makes the ask spaces known (`CB.ws.askKnown()`, a server without the route answering none). A space opened on this page stays marked (`CB.ws.markAsk`) until the server lists it. Its strip tab shows an **ask** mark after its name; its tooltip names the PR, its title and base, or the main space's repos (`askspaceutil.tip`). `CB.ws.isAsk(path)` tells, and `CB.ws.askSpace(path)` gives its mark.

The first time an ask space shows, the right panel shows its Agent tab, maximized (`TASK_LAYOUT` through `entryOf`, as for a task space); after that the place keeps the panel as it was left. Closing the tab forgets the place, so a space made again opens in the agent layout again.

A PR space whose pull request belongs to a ticket also has that ticket's Ticket tab beside it (see docs/frontend.md): the ticket whose repos the ledger records the PR for, else the first Jira key in the PR's title of a project the board knows (`dashutil.workspaceTicket` with its mark). The main space has none. Until the ask spaces are known, a workspace the board gives no ticket may yet be a PR space, so its Ticket tab waits (`rightTicket` is null) rather than going: a reload finds a PR space's Ticket tab as it was left, though `GET /api/askspaces` answers after the board's first poll.

The agent is the read-only workspace agent (`agent.go`): an ask space is neither a task space (no `TASK.md`, no `task-` name) nor a ticket's, so a Claude turn gets Read, Grep and Glob and the ticket tool's commands that only read, those `ticket_reads` names (`agentAllowed`), the reads of Jira and GitHub through Workbench's gate while either is on, and the plugins of `agent_plugins` ([configuration.md › What the agents run with](configuration.md#what-the-agents-run-with)), restricted, never Write, Edit or the web (`agentDenied`), Codex its read-only sandbox, and both a snapshot of the workspace: each repo's commit and base, the changed files and the diff. A question Ask a Question asks there is a question's conversation instead, which only reads and explains, with no ticket tool and no git ([The question's conversation](#the-questions-conversation)).

## Walkthroughs

The Walkthrough tab generates as it does in any workspace. In a PR space it walks through the PR's changes, and its Claude has Read, Grep and Glob (`walkPRAllowed`), and a shell for the reads of Jira and GitHub through the gate alone, never git (refused, as gh is, and the shell bare while both are off, `walkPRDenied`): the PR's code, `CLAUDE.md` files among it, is its author's, and `git diff`, `git log` and `git show`, which a walkthrough elsewhere may run, write any file their `--output` names. It runs `--restricted`, so that no settings file of the PR's, nor its `.mcp.json`, reaches it. The PR's diff is in the generator's prompt; Codex runs in its read-only sandbox as anywhere. In the main space, whose worktrees have no changes against their base, the generator asks for "a walkthrough of this workspace for someone new to it: how the code is organised and how its main flow works", the code as it stands. For a walkthrough of one part, ask a question (above): **Walkthrough** under each of its answers tours the code that answer is about.

## Ask a Question

**Ask a question** (`.bd-ask`, a speech bubble holding a question mark, at the end of the Dashboard's header after Refresh, built once with the header's frame so that no poll replaces it), or **A** anywhere on the Dashboard but in a box, the drawer, the session panel, a menu or a dialog (never with Ctrl, Alt or Cmd), opens the dialog `CB.askSpace.ask()`, in the look of Start Ticket Session:

- **Question**: a box of several lines (⌘/Ctrl+Enter asks), which takes images pasted or dropped as the Agent tab's composer does (`CB.attach.tray`); what is typed and not asked yet is kept (`ask.draft`).
- **Read**: where the agent reads the code (`askspaceutil.WHERES`), the one picked last kept (`ask.where`):
  - **origin/main**, the default: the main space, with **Repos**, the main clones in `clones_dir` (`GET /api/askspaces/repos`), those picked last checked (`ask.repos`), else those the main space holds (`GET /api/askspaces`), none at first; **All**, kept as all when every clone was picked, which then takes in the clones made since, is there while the main space can take every clone, 20 at most, and with more clones is off, saying why (`askspaceutil.repoPicks` and `keptRepos`);
  - **A ticket's workspace**: one of the board's tickets whose workspace is there (`askspaceutil.ticketSpaces`, the latest active first, the one picked last kept as `ask.ticket`), read as it is, its branches untouched;
  - **A pull request**: its link (as the PR dialog takes one), read in its PR space at the PR's head.
- **Agent**, **Model** and **Effort**, as the Agent tab picks them (the model a box offering the models by name, its placeholder naming the model Default runs), kept for next time (`ask.run`).
- A line saying what Ask does (`askspaceutil.askPlan`): *Fetches origin/main into the main space's worktrees of api and worker, moving the clean ones only; then Claude reads their code and answers. Nothing is changed.*
- **Recent questions**: the six asked last in any workspace (`GET /api/agent/sessions?kind=question`, `askspaceutil.recentQuestions`), each with where it was asked (origin/main, `repo#n`, the ticket's key, else the folder) and when. A click opens its chat in its workspace, the panel maximized (`CB.agent.openIn`), and its **Walkthrough** also tours the code of its last answer that came whole, past a follow-up that failed or was stopped; it is off, saying why, while no answer came whole (`toured` of the listing). A question whose workspace is gone is only named. While Ask brings a space up to date the list waits, as Esc and Cancel do.

**Ask** checks what the routes would refuse first (`askspaceutil.questionRequest`, `agentutil.questionProblem`), then makes the space or brings it up to date with the existing route, `POST /api/askspaces {kind: "main", repos}` or `{kind: "pr", url}` (a ticket's workspace opens as it is, with no route), shows it as a start does (marked, its tab in the agent layout), and asks the question in a new chat of the space's scope, the panel maximized: `CB.agent.newChat({scope, ask, images, maximize, agent, model, effort, kind: "question"})`, titled from the question as every chat is. A toast says what became of the worktrees. Until the chat took the question (asked it, or kept it with Retry), the question stays the dialog's: its text as `ask.draft` and its images for its next opening, so a space that is no project yet, or a chat that refused it, loses nothing.

### Why the main space, not a space per question

A question is asked in the main space (or the ticket's workspace or the PR space picked), not in a folder of its own:

- the main space is already a workspace across repos: a detached worktree of each clone picked, at its freshly fetched `origin/main`, which a refresh moves only while that loses nothing;
- it is one project: one index, one gopls, one tab. A space per question would check every repo out again for each question (large repos take a while), index it and start its gopls, and leave a folder to clean up each time;
- each question is a conversation of the space's scope, so the earlier ones stay there to read and to go on with, and the recent list is a listing of them;
- what a space per question would add is the code pinned at the commit an answer was given at. But a question asks how the code works now, the space is refreshed only as a question is asked, and a walkthrough of an answer says it is out of date once the code it tours changed (below).

### The question's conversation

A question's conversation (`agent.go`'s kind `question`, `question.go`) reads and explains only, in whatever workspace it is asked, a task space too:

- Claude has Read, Grep, Glob, WebSearch and WebFetch (`--tools Read,Grep,Glob,WebSearch,WebFetch`, the same allowed under `--permission-mode dontAsk` and `--restricted`; Edit, Write and NotebookEdit refused), and while Jira or GitHub is on, Bash for the reads through Workbench's gate alone (`agentQuestionKit`: the gate's rules allowed, its deny rules added, and git and gh refused, whose reads Claude Code would otherwise run with no rule; with both off, Bash is refused): no git, whose `--output` writes a file, and no ticket tool. It reads only the workspace (`--add-dir`), and the plugins of `agent_plugins`, their skills and MCP servers, with their folders ([configuration.md › `agent_plugins`](configuration.md#agent_plugins)). Codex runs in its read-only sandbox, whose commands have no network, with its own web search off whatever its config says (`-c web_search="disabled"`, `codexOffline`).
- Its rules (`agentQuestionPrompt`) have it read the code that answers the question, explain how the code works across the repos it crosses, change nothing itself, and link code as `[name](api/server.go:42)`, the repo's folder first (`examples.file` names the file of the example).
- Each turn's snapshot is the workspace's: its ticket, each repo's branch or commit and base, its changes and their diff.
- When the user asks it to act on what it found, it proposes cards, as a workspace's agent does (`agentQuestionActions`): `open_file`, `nudge_session` (a message to any ticket's Claude session, sent with Enter by `POST /api/tickets/message` once applied) and the writes to Jira and GitHub, a GitHub card's repo one of the workspace's. Nothing changes until the user clicks Apply.
- The Agent tab opens the code its answers link.

### A walkthrough of an answer

**Walkthrough** under each answer of a question's chat that came whole, and on a recent question, has the Walkthrough tab write a walkthrough of the code the answer is about: `CB.walk.answer({conversation, answer, topic})`, `POST /api/walkthrough/generate {project, mode: "code", conversation, answer}`. `walkthrough.go` finds the answer and the question before it in the agent's conversations (`agents.answered`; without an answer named, the last that came whole) and has the walkthrough's agent tour the code, with no diff: its prompt holds the workspace's repos, the conversation before the question, the question and the answer (`walkCodePrompt`); its rules (`walkCodeSystemPrompt`) ask for 3 to 12 steps, each a file's line ranges with a note, in the order that teaches the answer, across repos; its Claude has Read, Grep and Glob, a shell for the gate's reads of Jira and GitHub alone and the plugins, and its Codex searches no web. It is checked, fixed and saved as any walkthrough is, and recorded apart: each answer's walkthrough in `<config dir>/walkthroughs/<project>/<conversation>-<answer>.json` (the 50 written last), the workspace's walkthrough of its changes in `walkthroughs/<project>.json` as before, so none replaces another, and a ticket's workspace or a PR space keeps the walkthrough of its changes, its conversation and its chat. The Walkthrough tab shows one of them at a time, the one asked for last: an answer's with Prev and Next, its questions about a step in its own conversation (`POST /api/walkthrough/ask` with its `mode`, `conversation` and `answer`), named by the question it answers (*Tours the answer to “And on the worker's side?”*, a follow-up's own, not the chat's title), its first step opened beside the panel, which the question's chat left maximized; **Walkthrough of <workspace>** beside it shows the walkthrough of the changes again, or offers to write it. A walkthrough of code is out of date once one of its steps' files changed (`walkCodeFingerprint`), when Regenerate writes it again of that answer; asked for again while it is current, from the answer or the recent list, it opens as it is, with its chat and no new run. Walkthrough while another walkthrough is being written writes none and says which one is. Every walkthrough written also stays in the Walkthroughs list.

### Safety of a question

- Nothing in an ask space is written by the agent: a question's tools only read, and so do the walkthrough's of its answers. Workbench itself writes there only what the ask space routes write for any start.
- Opening a space again never discards what you changed: a worktree with changes or commits of its own stays where it is ([Bringing a worktree up to date](#bringing-a-worktree-up-to-date)).
- Questions and their walkthroughs never change GitHub, Jira or the dev env: Claude's shell runs only the reads of Jira and GitHub through Workbench's gate, while either is on; a question's Claude searches the web and reads its pages (a walkthrough's has no web), and a question's Codex searches live (`codexLive`); the plugins it loads are those `agent_plugins` lists, which should be plugins whose tools read. Codex runs only the commands its read-only sandbox lets through, which have no network, with its own web search off (`codexOffline`). Workbench's own gh call is the PR space's `gh pr view`, which reads.

## Cleaning up

**Clean Up Space…** in an ask space's tab menu opens `CB.askSpace.cleanUp(path)`: it names the worktrees that go, a PR space's ref of the PR's head with them, and says the clones, their branches and origin's refs stay. Remove sends `POST /api/askspaces/remove {path, force}`:

- Without Force it refuses, removing nothing (409 `{error, dirty, commits, unreadable, others}`), while a worktree has uncommitted changes, or holds a commit no branch, remote ref or PR ref holds (`git for-each-ref --contains HEAD refs/heads refs/remotes refs/workbench/pr`), or git cannot read it (its clone gone), or the folder holds anything but its worktrees and marker. The dialog shows why and points at Force.
- Each worktree goes with `git -C <clone> worktree remove [--force] <worktree>`; one whose clone git cannot tell any more goes as a folder (forced only). A PR space's `refs/workbench/pr/<n>` goes after its worktree (`git -C <clone> update-ref -d`; one that cannot go is logged). Then the marker and the folder, which must be empty unless forced, when it goes whole (`os.RemoveAll`, which never follows a link).
- 400 for a path that is no ask space; 502 when git failed (what was removed until then stays removed).

Then the tab closes, the project list reloads, and the journal gets its line.

A space made before the rename (README › Renamed from codebrowse) has its marker and its PR's ref under their names of then (`legacyNameAskspaceMarker`, `legacyNameAskspacePRRefs`): the marker is read when the space has no other (`askspaceReadMark`), so the space keeps its walkthroughs without a shell and its fork; the ref holds the head as the new one does, and goes with it; and the next marker written, as the space is opened again, replaces the old one.

## The journal

Each space made, refreshed or removed appends one line to `<config dir>/journal/<YYYY-MM>.jsonl` with `journalAppend` (`journal.go`):

```jsonc
{"at":"2026-10-19T13:30:00Z","kind":"askspace","url":"https://github.com/acme/api/pull/175","to":"created","path":"/Users/me/code/spaces/pr-api-175"}
{"at":"2026-10-19T13:42:25Z","kind":"askspace","to":"refreshed","path":"/Users/me/code/spaces/main"}
{"at":"2026-10-19T16:05:10Z","kind":"askspace","url":"https://github.com/acme/api/pull/175","to":"removed","path":"/Users/me/code/spaces/pr-api-175"}
```

`to` is `created`, `refreshed` or `removed`; `url` is a PR space's pull request. A server without a config file keeps no journal; a line that cannot be written is logged.

## Safety

- The folders the routes make directly in `spaces_dir` are named `pr-<repo>-<n>` and `main`, of `[a-z0-9-]`; a worktree's folder in a space is the clone's name in `[a-z0-9-]`. A folder of such a name without the marker is never touched.
- Nothing outside `<spaces_dir>/pr-*/` and `<spaces_dir>/main/` is written but the refs fetched into a clone (`refs/remotes/origin/<base>`, and `refs/workbench/pr/<n>`, which Clean Up removes again), the clones' records of their worktrees (`git worktree add` and `remove`), and the journal's line. The clones' own checkouts, branches and refs otherwise stay as they were.
- No git hook runs on a PR's tree: every git command Workbench runs, the ask spaces' and the Changes view's alike, has its hooks off (`-c core.hooksPath=/dev/null`, `gitNoHooks`). A checkout runs `post-checkout`, and a status or a diff refreshing the index runs `post-index-change`; with hooks on, the clone's own hooks would run on the PR's tree (a hook manager such as lefthook reads its commands from the worktree), and under a `core.hooksPath` relative to the worktree, such as husky's `.husky/_`, files the PR commits would run as hooks.
- A walkthrough's Claude runs no git in a PR space (above), its shell the gate's reads alone; the workspace agent's Bash rules are the ticket tool's read-only commands of `ticket_reads`, exactly, anywhere, and the gate's reads.
- gh only reads (`gh pr view`). git and gh run through the login shell as the ticket routes run their programs (`ticketOps.command`), with `GIT_TERMINAL_PROMPT=0` and `GH_PROMPT_DISABLED=1`, each git command within 3 minutes and gh within 30 seconds. Every argument is checked: the PR's number, the base branch, the commits (40 or 64 hex digits), the paths.
- A PR is fetched only into a clone whose `origin` is the PR's repo, so a PR is never fetched from where it is not.
- A worktree moves only when that loses nothing, and cleaning up refuses what would lose something unless forced.
- The routes exist only where the terminals do, and refuse other origins' requests (`termCrossOrigin`).
- Tests use temporary repos: a bare `origin` holding `refs/pull/<n>/head` that each clone's `url.<bare>.insteadOf` reaches from its GitHub URL, the gh stand-in of `testdata/askspace/gh.sh`, and the ticket routes' login shell and clones directory pointed at them. They cover PRs merged with a merge commit and squashed, a stacked PR whose base branch is gone, a branch of origin named `pr/<n>`, a pruning fetch, and hooks of the clone and of the PR that must not run.

## What the other parts give

- **The ticket routes** (`tickets.go`, `sessionmove.go`) give the clones directory, `mainClones`, the login shell (`command`), `validPRURL`, `prParts` (`prs.go`) and `repoSlug`.
- **The Agent tab** (`agent.js`) gives `CB.agent.newChat({scope, ask, maximize})`, with `kind: "question"` for Ask a Question's chat, and `CB.agent.openIn({scope, id, maximize})`, which opens a recent question's.
- **The walkthrough** (`walkthrough.js`) gives `CB.walk.answer({conversation, answer, topic})`, the walkthrough of an answer's code.
- **The journal** (`journal.go`) gives `journalAppend` and `journalLine`.
- **The board** (`dashboard.js`) calls `CB.askSpace.openPR(url)` from the PR rows of a ticket's drawer and of a session panel.
- **The changes** (`gitdiff.go`, `filebase.go`) take the base a feature names for a workspace when none is asked for (`server.workspaceBase`, `workspaceBaseHooks` of `workbench.go`), shown by its label, in `project.changes` and GET /api/file/base; `askspace.go` names a PR space's fork, labelled `origin/<base>`.
- `index.html` loads `askspace.css` after `taskwork.css`, and `askspaceutil.js` then `askspace.js` after `taskwork.js`.
