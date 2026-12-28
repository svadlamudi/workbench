# Ask spaces

An **ask space** is a workspace to ask questions in rather than to change code in, beside the ticket spaces and the task spaces of `spaces_dir`. Its folder holds detached worktrees of your main clones, the git checkouts directly in `clones_dir` (see [configuration.md](configuration.md); without it there is none to take worktrees of), and it opens beside the workspace's agent, which reads it with read-only tools as it reads any workspace.

- A **PR space**, `<spaces_dir>/pr-<repo>-<n>/<repo>`, holds pull request `n` of the repo at its head. Its changes are compared with its fork, the commit where its head left the PR's base (`origin/<base>`, or once merged the merge commit's first parent), so the Changes view, a review tab, the agent's snapshot and a walkthrough show exactly the PR's diff, as `origin/<base>` moves on and once the PR is merged too.
- The **main space**, `<spaces_dir>/main/<repo>`, holds each repo you pick at its freshly fetched `origin/main`, for questions on how the code works now.
- A **review space**, `<spaces_dir>/review-<key>/<repo>-<n>`, holds a ticket's pull requests, other people's work to review, a worktree each at its head, each compared with its own fork as a PR space's is; **Run Reviewer** has Claude review them ([A review space](#a-review-space)).

**Ask a question** at the end of the Dashboard's header (or **A** on the Dashboard) asks how code works in one of them, or in a ticket's workspace, in a conversation that reads and explains only, whose answers can become walkthroughs of their code: see [Ask a Question](#ask-a-question).

Open a PR space with **Open PR Workspace…** in the workspace strip's **+** menu (a link to paste), or with **Open PR workspace** on a PR row of a ticket's drawer or a session panel on the board (`dashboard.js`). Open the main space with **Open Main Workspace…** in the same menu, and a review space with **Open Review Workspace…** there (a ticket's key and its PRs' links) or with **Open review workspace** on a card of the Board's Review mode. Opening a space that is there already brings it up to date. **Clean Up Space…** in its tab's right-click menu removes it.

| File | What |
| --- | --- |
| `internal/askspace/askspace.go` | `GET /api/askspaces/pr`, `POST /api/askspaces`, `GET /api/askspaces`, `GET /api/askspaces/repos` and `POST /api/askspaces/remove`, registered where the terminals are. |
| `internal/askspace/reviewspace.go` | The review space: `POST /api/askspaces {kind: "review", key, urls}`, its PRs' bases (`askspaceReviewBases`, through `WorkspaceRepoBaseHooks`), `ReviewSpacePR`, and `POST /api/askspaces/review/run`, the reviewer. |
| `internal/config/operations.go` | `review_prs`, what the reviewer is told (`reviewPRs`, its built-in `builtinReviewPRs`). |
| `internal/agent/question.go`, `internal/agent/agent.go` | A question's conversation (kind `question`): its rules and its read-only command line, and the answer a walkthrough of code tours. |
| `internal/walkthrough/walkthrough.go` | The walkthrough of an answer's code, `mode: "code"` of `POST /api/walkthrough/generate`. |
| `web/askspace.js` | `CB.askSpace`: the PR dialog (`openPR(url)`), the main dialog (`openMain()`), the review dialog (`openReview({key, urls})`) and `startReview({key, urls})`, Run Reviewer (`runReviewer(path)`), Ask a Question (`ask()`), the cleanup dialog (`cleanUp(path)`), and what follows a start: the tab in the agent layout, a PR or review space's first question, its Changes view back on its Default base. |
| `web/askspaceutil.js` | The pure helpers: a PR link read and made canonical, the folder names (as `internal/askspace/askspace.go` and `internal/askspace/reviewspace.go` make them), a review space's key, links and request (`reviewKey`, `reviewLinks`, `reviewRequest`), the first question, the toasts, what a PR or review space's Default base is, the repos offered, the request bodies, and Ask a Question's: the repos picked and kept, the tickets whose workspace is there, the question's request, the recent questions and what Ask does (tested in `test/askspaceutil.test.js`). |
| `web/askspace.css` | The dialogs' own styles, Ask a Question's among them, the **ask** mark of a workspace tab, the Today row button. |
| `web/dashboard.js` | **Ask a question** at the header's end, and **A**. |
| `web/agent.js`, `web/agentutil.js` | A question's chat: no proposals, **Walkthrough** under each answer, its code links; `CB.agent.newChat({…, kind})` and `CB.agent.openIn`. |
| `web/walkthrough.js`, `web/wtutil.js` | `CB.walk.answer`: the walkthrough of an answer's code, named by the question it answers, opened beside the panel, beside the way back to the walkthrough of the changes; each walkthrough's chat its own. |
| `web/workspaces.js`, `web/app.js` | The strip: the **ask** mark and tooltip, the **+** menu's three items, the tab menu's Run Reviewer (a review space's) and Clean Up Space…, `CB.ws.isAsk`, `CB.ws.askSpace` and `CB.ws.markAsk`; the agent layout of a space shown the first time (`entryOf`). |
| `web/today.js` | The PR inbox lines' **Open PR workspace** button (⧉), and **PR workspace** in the ⋯ menus of the waits about PRs (Who's waiting on me? and its detail). |
| `web/palette-ide-nav.js` | ⌘K's Open Main, PR and Review Workspace…, Run Reviewer and Clean Up Space…. |
| `web/reviewboard.js`, `web/dashboard.js` | The Board's Review mode, whose cards open a review space or the one that holds them and run its reviewer, and the Ticket tab's Run Reviewer beside a review space ([frontend.md › Review board](frontend.md)). |
| `testdata/askspace/` | `names.json`, the PR links and repos with the folders they get, and the tickets with their review spaces' folders, which `go test` and `node --test` both check; `gh.sh`, the stand-in for gh the Go tests install. |

## The PR dialog

`CB.askSpace.openPR(url)` opens it, with the PR's link filled in and looked up at once; without `url` the link field comes first. A link to one of the PR's tabs (`/files`, `/commits/<id>`, `/checks`), with a query or a fragment, is made the PR's own (`askspaceutil.normalize`), and so is `OWNER/REPO#N`. Look Up, or Enter in the field, asks `GET /api/askspaces/pr?url=`, and the dialog shows:

- **Repo**: `OWNER/REPO` and the clone it is fetched into;
- **PR**: its number, title and state (merged or closed shown);
- **Base**: the PR's base branch, and `origin/<base>`, what its changes are compared with, from where its head left it;
- **Workspace**: the worktree's folder, and whether the space is there already, and if so whether its worktree would stay as it is (uncommitted changes, commits of its own, a branch checked out).

Start (Open for a space that is there) sends `POST /api/askspaces {kind: "pr", url}`. Esc or a click outside closes the dialog, but not while Start runs. It has the look of Start Ticket Session (`.modal`, `.form`, `.dash-new` and its `dn-` parts).

## The main dialog

`CB.askSpace.openMain()` lists the main clones in `clones_dir` (`GET /api/askspaces/repos`; with no `clones_dir`, `Set clones_dir to pick repos`), each checked, those the main space holds already marked **there**, with All and None. Start sends `POST /api/askspaces {kind: "main", repos}`.

## The review dialog

`CB.askSpace.openReview({key, urls})` opens it, the ticket's key and the PRs' links filled in when given: **Ticket**, a Jira key (typed in any case, made upper case) or a no-ticket key, and **Pull requests**, the links one to a line (a link to a PR's tab, or `OWNER/REPO#N`, is made the PR's own, `askspaceutil.reviewLinks`), 40 at most. A line under them says what Start does (`askspaceutil.reviewPlan`): *Start makes review-abc-12: 2 worktrees (api-175, web-12) at the PRs' heads, then opens it*, or, for a space there already, that it adds the PRs it lacks and brings each to its PR's latest head. Start, or ⌘/Ctrl+Enter, sends `POST /api/askspaces {kind: "review", key, urls}` once `askspaceutil.reviewRequest` finds nothing the route would refuse.

`CB.askSpace.follow(answer)` shows a space as `POST /api/askspaces` answered it, for a caller that posts itself. `CB.askSpace.startReview({key, urls})` does the same as the dialog without it, a toast saying what it fetches, and answers the space (`null` once a toast said why it could not).

## After a start

The space is marked an ask space (`CB.ws.markAsk`), the project list reloads, a PR space's project goes back to its Default base (below), and its tab opens (`CB.ws.open`). A new space gets a new chat in its scope, the panel maximized (`CB.agent.newChat({scope, ask, maximize: true})`, then `CB.rp.maximize(true)`):

- a PR space's first question names the PR, its head, its base and its fork, and asks for a short overview (`askspaceutil.prNote`):

  > This workspace is pull request api#175, “Retry the invoice export” (https://github.com/acme/api/pull/175): api is checked out at its head 1a2b3c4 and compared with origin/main at 9f8e7d6, where it forked, so its changes are the PR's diff. Give me a short overview of what it changes and how, then I'll ask about the details.

- a review space's first question names the ticket and each PR, its folder and its base and fork, and asks for a short overview of what they change together (`askspaceutil.reviewNote`);
- the main space's chat waits for your question.

A space that was there already only opens. A toast says what became of each worktree (`askspaceutil.outcomeText`): `Made pr-api-175: api at the PR's head 1a2b3c4`, `Brought pr-api-175 to the PR's latest head 5d6e7f8`, `api has uncommitted changes, so it stays at 1a2b3c4`, `main: web added, api and worker brought up to date`.

### The compare base

Workbench compares a workspace with the base its Changes view picked, kept per project in `localStorage` (`base.<project>`), else with the base a feature names for the workspace, a PR space's fork (`server.WorkspaceBase` of `internal/server/workbench.go`, whose hook `askspaceBase` reads the space's marker), else with the default bases (`internal/git/gitdiff.go`: the latest fork point from `origin/main`, `origin/master`, `main` or `master`). The Changes view, a review tab (`GET /api/file/base`) and the agent's snapshot send the base picked, none for Default, and the walkthrough generator asks for none: so with Default they all show the PR's own diff. The fork is shown under the PR's base, `origin/main` (`base` of `GET /api/changes`, and of the worktree's repo there; the walkthrough's and the agent's diff is against the fork itself), and the base menu's Default says `where the PR forked from origin/main` (`askspaceutil.defaultNote`). Opening a PR space puts its project back on Default (`defaultBase`), forgetting a base picked for an earlier space of its name; a base picked from the menu afterwards stays the project's. The main space names none: its worktrees are at the default bases' commits.

A review space names one base per worktree, each PR's fork, labelled with that PR's base (`WorkspaceRepoBaseHooks` of `internal/server/workbench.go`, whose hook `askspaceReviewBases` reads the marker's `prs`): `api-175` compared with its PR's fork from `origin/main`, `web-12` with its PR's from `origin/release/2`, and the space as a whole none (`WorkspaceBase` answers `""`). Everywhere a PR space's base reaches, each repo of a review space takes its own: the Changes view (`base` of each repo of `GET /api/changes`, the first repo's as the answer's), a review tab's `GET /api/file/base` (the repo the file is in), the agent's snapshot and a walkthrough's diff (each repo against its own fork). The base menu's Default says `where each PR forked from its base`. A base picked from the menu applies to every worktree, as anywhere.

`internal/askspace/askspace.go` finds the fork each time it opens a PR space and keeps it in the marker (`fork`): `git merge-base <head> origin/<base>` for a PR open or closed, `git merge-base <head> <merge commit>^1` for one merged, whose merge commit's first parent is the base as it was then (with a merge commit, a squash or a rebase alike). Pinned so, the fork stays put as `origin/<base>` moves on, which any fetch of the clone moves: a PR merged with a merge commit, GitHub's default, whose head `origin/<base>` then holds, still shows its diff, the same three-dot diff as GitHub's. Only a PR space's marker names a base, never a file a repo commits.

## POST /api/askspaces

`{kind: "pr", url}`, `{kind: "main", repos}` or `{kind: "review", key, urls}`, as JSON:

- `url` is a pull request's link, `https://HOST/OWNER/REPO/pull/N`, as the ticket routes take one (`ValidPRURL`): no user, query or fragment, `N` from 1 to 999999999, a repo whose name holds a letter or a digit.
- `repos` are 1 to 20 names of main clones in `clones_dir` (`TicketOps.MainClones`), each once, no two whose worktrees would share a folder (`my_repo` and `my-repo`).
- `key` is the review space's ticket, a Jira key (`ABC-12`) or a no-ticket key (`nt-fix-export`), and `urls` 1 to 40 pull request links as `url` takes one, each once (as rebuilt), no two whose worktrees would share a folder (`acme/api#7` and `other/api#7`, both `api-7`).

It answers the space's mark (below) with `{path, project, new, results}`, `results` saying for each worktree asked for `{name, path, head, outcome, note}`, `outcome` one of:

- `created`: the worktree was added to the space;
- `updated`: it was moved to the new head;
- `current`: it was at the head already;
- `kept`: it stays as it is, `note` saying why: `has uncommitted changes`, `has commits of its own`, `is on branch me/x`, `is no worktree of ~/code/api`, `cannot be read by git`;
- `failed`: `note` says why (git's last line).

The errors, all JSON `{error}`:

- **400**: bad input.
- **404**: a PR (of a review space: any of its PRs) whose repo has no clone in `clones_dir` (`no clone of acme/api under ~/code: clone it there first`), or no `clones_dir` at all.
- **409**: a clone whose `origin` is another repo (`RepoSlug` of `remote.origin.url`, read raw), a folder of the space's name that is no space Workbench made, or a space being made, refreshed or removed meanwhile.
- **502**: `spaces_dir` is no directory, gh could not read the PR, the fetch failed, or a new PR space's worktree could not be added. A main space, and a review space, answers 200 while one of its worktrees was placed; one made in the request whose every worktree failed answers 502.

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

### A review space

1. The key and the links are read, and the space's name taken (`review-<key in lower case>`), so that no other request makes, refreshes or removes it meanwhile. GitHub must be on (503).
2. A folder of that name must be a review space of the same ticket, or not be there.
3. The PRs it brings up to date: those its marker lists, in its order, then those asked for that it lacks, 40 at most (400 past that). A PR it holds need not be asked for again; none is dropped.
4. Each PR's clone, as a PR space's (`cloneFor`), every one found before anything is fetched or made: 404 or 409 for the first that has none.
5. A new space: the folder and its marker.
6. For each PR, as a PR space's: `gh pr view` (its author too), the fetch of its head into `refs/workbench/pr/<n>` with its base, its fork (`readPR`), then its worktree `<repo>-<n>` added at the head, or brought there while that loses nothing (`placeTree`). Two PRs of one repo are two worktrees of its clone. A PR enters the marker once its worktree was placed; one whose gh, fetch or worktree failed has the result `failed` and stays out of it (or keeps the entry it had), and the others go on.
7. The marker is written: each PR placed or kept with its title, state, base, fork, folder and head (`prs`), each worktree placed (`trees`), and the space's title, the Jira summary the Jira routes read lately, else the title it had, else the first PR's. The journal gets its line, with the key, and discovery runs.

The results name each PR by its folder (`api-175`).

### The main space

The name `main` is taken, the folder made with its marker when missing, and for each repo picked: its default branch (`refs/remotes/origin/HEAD`, else `main`) fetched as a PR's base is, into `refs/remotes/origin/<branch>`, then its worktree `main/<repo>` added at `origin/<branch>`, or brought there. Worktrees of repos not picked this time stay as they are.

### Bringing a worktree up to date

A worktree there already moves to the new commit with `git checkout --quiet --detach <commit>` when that loses nothing: it is a worktree of the clone, clean (`git status --porcelain` empty: untracked files count, as `git worktree remove` counts them), detached, and at the commit Workbench put it at last (which a force-pushed PR leaves behind) or behind the new one. Otherwise it stays, and its result says why.

## A space's folder

- `<repo>/`: a worktree per repo, its folder the clone's name in kebab case (`AskspaceSlug`: `My_Repo.JS` gives `my-repo-js`), at most 60 characters.
- `.workbench-askspace.json`, the marker, written whole (`WriteFileAtomic`): what the space is. A folder without it is no ask space, and the routes never touch it.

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

  A review space's names its ticket and its pull requests, each as a PR space's marker names its one, with its author as `gh pr view` read it last (`author`, the GitHub login, and `authorName`, the name on their profile, each left out for none), its worktree's folder (`dir`) and the commit that worktree was put at last (`head`, the PR's head as fetched then; a worktree kept as it was keeps it, so a PR whose head moved on GitHub since shows by it); its trees are by folder, two of one clone for two PRs of a repo:

  ```json
  {
    "kind": "review",
    "key": "ABC-12",
    "title": "Retry the invoice export",
    "prs": [{"url": "https://github.com/acme/api/pull/175", "repo": "acme/api", "number": 175, "title": "Retry the export", "state": "OPEN",
             "base": "origin/main", "fork": "9f8e7d6c…", "dir": "api-175", "head": "1a2b3c4d…", "author": "ana-dev", "authorName": "Ana Lee"}],
    "trees": [{"name": "api", "dir": "api-175", "branch": "main", "head": "1a2b3c4d…"}],
    "created": "2026-10-19T13:30:00Z",
    "refreshed": "2026-10-19T15:02:00Z"
  }
  ```

  `ReviewSpacePRs(spaces, root)` gives a review space's key and PRs in the marker's order (none for any other folder), and `ReviewSpacePR(spaces, root, file)` maps a file of a review space, its path from the space (`api-175/pkg/x.go`) or absolute, to its PR's entry and its path in the repo (`pkg/x.go`): the PRs tab and the drafts posted as GitHub reviews find a file's PR by it.

`GET /api/askspaces` lists the projects that are ask spaces (`AskspaceRoot`: a real folder `pr-<repo>-<n>`, `review-<key>` or `main` directly in `spaces_dir`, holding a plain marker of that kind), `[{path, project, kind, url?, repo?, number?, title?, state?, base?, fork?, key?, prs?, trees, created, refreshed?}]` by path, a review space's with `key` and `prs`. A PR whose marker names no author, of a space made before Workbench kept it, is listed with the author the Board's Review mode holds for it (`reviewSpaceAuthors`: what its last fetch read or its cache kept, by repo and number; nothing is fetched for it), else with none. `GET /api/askspaces/pr?url=` answers `{url, ref, repo, number, title, state, base, head, clone, path, worktree, exists, kept}` with the errors of a PR's start (but 502 for gh only; it fetches nothing). `GET /api/askspaces/repos` answers `{repos}`, the main clones in `clones_dir`, none without it.

## The agent layout

`workspaces.js` asks `GET /api/askspaces` with every project list it loads, one request at a time, stops asking a server without the route, and tells `cb:askspaces` when the list changed, and once the first answer makes the ask spaces known (`CB.ws.askKnown()`, a server without the route answering none). A space opened on this page stays marked (`CB.ws.markAsk`) until the server lists it. Its strip tab shows an **ask** mark after its name; its tooltip names the PR, its title and base, or the main space's repos (`askspaceutil.tip`). A review space's tooltip names its ticket, its title and its PRs (`Review space: ABC-12 “Retry the invoice export”, 2 pull requests: api#175 and web#12`, six named, the rest counted). `CB.ws.isAsk(path)` tells, and `CB.ws.askSpace(path)` gives its mark, a review space's `kind: "review"`, `key` and `prs` among it.

The first time an ask space shows, the right panel shows its Agent tab, maximized (`TASK_LAYOUT` through `entryOf`, as for a task space); after that the place keeps the panel as it was left. Closing the tab forgets the place, so a space made again opens in the agent layout again.

A review space has its marker's ticket's Ticket tab beside it, the board's ticket or not (`dashutil.workspaceTicket`). A PR space whose pull request belongs to a ticket also has that ticket's Ticket tab beside it (see docs/frontend.md): the ticket whose repos the ledger records the PR for, else the first Jira key in the PR's title of a project the board knows (`dashutil.workspaceTicket` with its mark). The main space has none. Until the ask spaces are known, a workspace the board gives no ticket may yet be a PR space, so its Ticket tab waits (`rightTicket` is null) rather than going: a reload finds a PR space's Ticket tab as it was left, though `GET /api/askspaces` answers after the board's first poll.

The agent is the read-only workspace agent (`internal/agent/agent.go`), in a review space as in a PR space: an ask space is neither a task space (no `TASK.md`, no `task-` name) nor a ticket's, so a Claude turn gets Read, Grep and Glob and the ticket tool's commands that only read, those `ticket_reads` names (`AgentAllowed`), the reads of Jira and GitHub through Workbench's gate while either is on, and the plugins of `agent_plugins` ([configuration.md › What the agents run with](configuration.md#what-the-agents-run-with)), restricted, never Write, Edit or the web (`AgentDenied`), Codex its read-only sandbox, and both a snapshot of the workspace: each repo's commit and base, the changed files and the diff. A question Ask a Question asks there is a question's conversation instead, which only reads and explains, with no ticket tool and no git ([The question's conversation](#the-questions-conversation)).

## Walkthroughs

The Walkthrough tab generates as it does in any workspace. In a PR space it walks through the PR's changes, and in a review space through each PR's against its own fork (`AskspacePR` takes both kinds), and its Claude has Read, Grep and Glob (`WalkPRAllowed`), and a shell for the reads of Jira and GitHub through the gate alone, never git (refused, as gh is, and the shell bare while both are off, `walkPRDenied`): the PR's code, `CLAUDE.md` files among it, is its author's, and `git diff`, `git log` and `git show`, which a walkthrough elsewhere may run, write any file their `--output` names. It runs `--restricted`, so that no settings file of the PR's, nor its `.mcp.json`, reaches it. The PR's diff is in the generator's prompt; Codex runs in its read-only sandbox as anywhere. In the main space, whose worktrees have no changes against their base, the generator asks for "a walkthrough of this workspace for someone new to it: how the code is organised and how its main flow works", the code as it stands. For a walkthrough of one part, ask a question (above): **Walkthrough** under each of its answers tours the code that answer is about.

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

A question's conversation (`internal/agent/agent.go`'s kind `question`, `internal/agent/question.go`) reads and explains only, in whatever workspace it is asked, a task space too:

- Claude has Read, Grep, Glob, WebSearch and WebFetch (`--tools Read,Grep,Glob,WebSearch,WebFetch`, the same allowed under `--permission-mode dontAsk` and `--restricted`; Edit, Write and NotebookEdit refused), and while Jira or GitHub is on, Bash for the reads through Workbench's gate alone (`agentQuestionKit`: the gate's rules allowed, its deny rules added, and git and gh refused, whose reads Claude Code would otherwise run with no rule; with both off, Bash is refused): no git, whose `--output` writes a file, and no ticket tool. It reads only the workspace (`--add-dir`), and the plugins of `agent_plugins`, their skills and MCP servers, with their folders ([configuration.md › `agent_plugins`](configuration.md#agent_plugins)). Codex runs in its read-only sandbox, whose commands have no network, with its own web search off whatever its config says (`-c web_search="disabled"`, `CodexOffline`).
- Its rules (`agentQuestionPrompt`) have it read the code that answers the question, explain how the code works across the repos it crosses, change nothing itself, and link code as `[name](api/server.go:42)`, the repo's folder first (`examples.file` names the file of the example).
- Each turn's snapshot is the workspace's: its ticket, each repo's branch or commit and base, its changes and their diff.
- When the user asks it to act on what it found, it proposes cards, as a workspace's agent does (`agentQuestionActions`): `open_file`, `nudge_session` (a message to any ticket's Claude session, sent with Enter by `POST /api/tickets/message` once applied) and the writes to Jira and GitHub, a GitHub card's repo one of the workspace's. Nothing changes until the user clicks Apply.
- The Agent tab opens the code its answers link.

### A walkthrough of an answer

**Walkthrough** under each answer of a question's chat that came whole, and on a recent question, has the Walkthrough tab write a walkthrough of the code the answer is about: `CB.walk.answer({conversation, answer, topic})`, `POST /api/walkthrough/generate {project, mode: "code", conversation, answer}`. `internal/walkthrough/walkthrough.go` finds the answer and the question before it in the agent's conversations (`agents.answered`; without an answer named, the last that came whole) and has the walkthrough's agent tour the code, with no diff: its prompt holds the workspace's repos, the conversation before the question, the question and the answer (`WalkCodePrompt`); its rules (`walkCodeSystemPrompt`) ask for 3 to 12 steps, each a file's line ranges with a note, in the order that teaches the answer, across repos; its Claude has Read, Grep and Glob, a shell for the gate's reads of Jira and GitHub alone and the plugins, and its Codex searches no web. It is checked, fixed and saved as any walkthrough is, and recorded apart: each answer's walkthrough in `<config dir>/walkthroughs/<project>/<conversation>-<answer>.json` (the 50 written last), the workspace's walkthrough of its changes in `walkthroughs/<project>.json` as before, so none replaces another, and a ticket's workspace or a PR space keeps the walkthrough of its changes, its conversation and its chat. The Walkthrough tab shows one of them at a time, the one asked for last: an answer's with Prev and Next, its questions about a step in its own conversation (`POST /api/walkthrough/ask` with its `mode`, `conversation` and `answer`), named by the question it answers (*Tours the answer to “And on the worker's side?”*, a follow-up's own, not the chat's title), its first step opened beside the panel, which the question's chat left maximized; **Walkthrough of <workspace>** beside it shows the walkthrough of the changes again, or offers to write it. A walkthrough of code is out of date once one of its steps' files changed (`walkCodeFingerprint`), when Regenerate writes it again of that answer; asked for again while it is current, from the answer or the recent list, it opens as it is, with its chat and no new run. Walkthrough while another walkthrough is being written writes none and says which one is. Every walkthrough written also stays in the Walkthroughs list.

### Safety of a question

- Nothing in an ask space is written by the agent: a question's tools only read, and so do the walkthrough's of its answers. Workbench itself writes there only what the ask space routes write for any start.
- Opening a space again never discards what you changed: a worktree with changes or commits of its own stays where it is ([Bringing a worktree up to date](#bringing-a-worktree-up-to-date)).
- Questions and their walkthroughs never change GitHub, Jira or the dev env: Claude's shell runs only the reads of Jira and GitHub through Workbench's gate, while either is on; a question's Claude searches the web and reads its pages (a walkthrough's has no web), and a question's Codex searches live (`CodexLive`); the plugins it loads are those `agent_plugins` lists, which should be plugins whose tools read. Codex runs only the commands its read-only sandbox lets through, which have no network, with its own web search off (`CodexOffline`). Workbench's own gh call is the PR space's `gh pr view`, which reads.

## Run Reviewer

**Run Reviewer**, in a review space's tab menu and in ⌘K beside it, on the Ticket tab's header beside a review space (the dock of its ticket's details), on a card of the Board's Review mode that a review space holds, and as the Open Review Workspace dialog's **Run reviewer when it opens** (ticked by default; the reviewer starts once the space shows), has Claude review the space's pull requests: `CB.askSpace.runReviewer(path)` sends `POST /api/askspaces/review/run {path, cols, rows}`, which starts an ad-hoc Claude session of the workspace, named as the terminal's **+** names one (`<project>-<n>`), running `claude` at the space's root on the `review_prs` operation's message, and answers `{name}`; the page shows its terminal (`CB.term.show`). It runs at the root, never in a worktree: no `.claude/` settings or `.mcp.json` a PR commits load there as the project's (a `CLAUDE.md` in a worktree may still reach it as it reads that worktree's files, as Claude Code reads a subfolder's). Its launch, which holds the message, is not kept: a resume continues its conversation with `--resume`, as any ad-hoc Claude session's.

The message is the `review_prs` operation's ([configuration.md › Session operations](configuration.md#session-operations)): its skill with the PRs' links (`/reviewer https://github.com/acme/api/pull/175 https://github.com/acme/web/pull/12`), then a blank line and the drafts note; its template filled in (`{key}`, `{space}`, `{urls}`, `{prs}`, `{dirs}`, `{title}`, `{gh}`, `{twg}`, `{drafts}`); or the built-in, which names each PR, its folder, its base and its diff (`git -C api-175 diff <fork>`), has it learn what the change should do from the issue and the PRs' descriptions, read each diff, report the findings with links `[api-175/pkg/x.go:42](api-175/pkg/x.go:42)` and a verdict per PR, then ends with the drafts note, and changes no file of the space.

**The drafts note** (`DraftsNote`) has the reviewer leave its findings as drafts in the space's review, where you edit them and send them with Submit to GitHub… ([frontend.md › Submit to GitHub…](frontend.md)), as yours: it lists the comments open there first (`workbench review <space> --open`), never repeating yours (no author) or its own earlier ones, and resolves its own the code now fixes (`--author reviewer --resolve <id>,…`); then writes each verified finding and question not there yet to a JSON array in a new file under `$TMPDIR`, never in the space, each `{"file": "<PR folder>/<path in its repo>", "side": "new", "start", "end", "body"}` (`old`, with the base's line, for a removed line), the note naming each PR's folder (`api#175 in api-175/`); and posts them, `workbench review <space> --author reviewer --comments <file>` ([contracts.md › Agent review](contracts.md#5-the-session-protocol)). A body is the comment exactly as it would go on GitHub, in the reviewer's house voice, its severity in words (a leading `Blocking:`) only where it matters, since you may post it as it is. It ends with a short summary in the terminal, the verdict per PR and how many drafts it left, and writes nothing to GitHub or Jira. `workbench` is the running binary's path, with `WORKBENCH_CONFIG=<path>` before it when the config is not at the default path, as `{walkthrough}` names it (plain `workbench` when the path is unknown); the space's path is a path in no ticket's workspace, so the command finds it among Workbench's projects, the deepest holding it. The drafts show on their lines with a **reviewer · agent** chip, and you edit or delete any of them as your own. Errors, `{error}`: 400 for a path that is no review space, 409 for one with no PR yet, 500 when the operation cannot word the message (its prompt file gone or wrong) or tmux fails, 503 without the terminals. The session is Claude Code as you run it, your settings and skills loaded: the operation's words, not a sandbox, keep it from writing.

## Publish, re-review and the watcher

**Publish** (the header's Review & publish N…) opens the publish page in the review space's PRs pane, maximized: a row per PR with its tick, its verdict (Comment, Request changes or Approve; the last two off on your own PR), its drafts counted by kind, a summary per PR, a field the PRs' names pick (the reviewer's suggestion first, one you cleared staying cleared; empty, the review posts with no body, and Request changes waits for one, when it left one: `workbench review <space> --verdicts <file>`, a JSON array of `{url, event, body}`, sent as `POST /api/reviews/verdicts {workspace, author, verdicts}` and shown with the review as `verdicts`), and Preview, which shows exactly what posts: the verdict, the comments inline and the body with the drafts outside the PR's diff folded in. The header's primary is then **Publish N comments on M PRs · posts to GitHub**: it posts through `POST /api/reviews/github`, the route of Submit to GitHub…, with every refusal it has (head moved, PR closed, your own PR, an empty comment) and its outcome toasts, an unknown outcome included. Each review posted is kept on the space's review as a publish record (`published: [{at, url, event, head, reviewURL, inline, folded}]`), the head it went on included, so the re-review can tell a push since.

**Outdated drafts.** A draft whose lines a push changed is outdated. While any outdated draft is still in, the primary is **Move n drafts** and publishing waits. The Comments pane offers, under each one, Move to new line k (the line `GET /api/reviews/outdated?workspace=` suggests: the nearest of the most words in common with its old text), Rewrite (moves it, then opens it to edit) and Drop. `POST /api/reviews/comments/move {workspace, id, line}` anchors it there, a draft again; 409 for a draft that is not outdated.

**Re-review.** Once something was published, the space's Rounds pane shows each published comment next to what became of it: `GET /api/reviews/rereview?workspace=` answers `{prs: [{url, event, head, now, state, pushed, approved}], threads: [{id, pr, file, line, body, severity, folded, thread, threadURL, resolved, outdated, replies, agentCheck, agentNote, myCheck}]}`, each draft matched to your thread on GitHub (the PR feedback kept, by its file and first words) and the author's replies since. Verify keeps your check (`POST /api/reviews/comments/checked {workspace, id, checked}`); Reply… posts on the thread (`POST /api/github/pr/thread/reply`); Ask the agent to re-check runs the reviewer with `POST /api/askspaces/review/run {path, mode: "recheck"}`, which records a verdict per comment with `workbench review <space> --checks <file>` (`POST /api/reviews/checks {workspace, author, checks: [{id, verdict: fixed|not-fixed|answered|unclear, note}]}`). The primary **Approve <PRs> on GitHub · posts an approval** names the open PRs whose comments are all resolved (and not judged not fixed) or checked by you. It asks first, in a dialog of its own (the PRs, that their authors are notified, the keyboard on Cancel); Approve reads GitHub again and, unless a PR was pushed to since you looked (the dialog then says so and approves nothing), posts the approvals as a job: the same dialog shows "Approving on GitHub" and each PR as it lands, then ✓ with **Open PRs**, which goes to the space's PRs pane, and Done. It never moves you by itself.

**The watcher.** With [`watch_pr_feedback`](configuration.md#watch_pr_feedback) set, every interval Workbench reads each review space's PRs: a head past the one the space holds marks the space as needing a re-review, and a space all of whose PRs are merged or closed is cleaned up as Clean Up Space… does, never forced (a space with work left stays, its reason shown on the Approved page). A space with drafts not published is never cleaned up on its own: the watcher raises the clean up ask naming them, and the Approved page's Clean up again… opens the dry run that shows what would go. `POST /api/askspaces/watch {path, paused}` pauses or resumes a space's watch, and `GET /api/askspaces/watch` lists what it knows; the state is kept in `<spaces_dir>/.workbench-watch.json`, outside every space.

## Cleaning up

**Clean Up Space…** in an ask space's tab menu opens `CB.askSpace.cleanUp(path)`: it names the worktrees that go, a PR space's ref of the PR's head with them (a review space's of each PR's), and says the clones, their branches and origin's refs stay. Remove sends `POST /api/askspaces/remove {path, force}`:

- Without Force it refuses, removing nothing (409 `{error, dirty, commits, unreadable, others}`), while a worktree has uncommitted changes, or holds a commit no branch, remote ref or PR ref holds (`git for-each-ref --contains HEAD refs/heads refs/remotes refs/workbench/pr`), or git cannot read it (its clone gone), or the folder holds anything but its worktrees and marker. The dialog shows why and points at Force.
- Each worktree goes with `git -C <clone> worktree remove [--force] <worktree>`; one whose clone git cannot tell any more goes as a folder (forced only). A PR space's `refs/workbench/pr/<n>` goes after its worktree (`git -C <clone> update-ref -d`; one that cannot go is logged), and a review space's of each PR after its; a ref another space still holds a worktree of that PR in (a PR space of one of a review space's PRs, or another review space's) stays (`prRefHeld`). Then the marker and the folder, which must be empty unless forced, when it goes whole (`os.RemoveAll`, which never follows a link).
- 400 for a path that is no ask space; 502 when git failed (what was removed until then stays removed).

Then the tab closes, the project list reloads, and the journal gets its line.

A space made before the rename ([Installing › Renamed from codebrowse](guide/install.md#renamed-from-codebrowse)) has its marker and its PR's ref under their names of then (`LegacyNameAskspaceMarker`, `legacyNameAskspacePRRefs`): the marker is read when the space has no other (`AskspaceReadMark`), so the space keeps its walkthroughs without a shell and its fork; the ref holds the head as the new one does, and goes with it; and the next marker written, as the space is opened again, replaces the old one.

## The journal

Each space made, refreshed or removed appends one line to `<config dir>/journal/<YYYY-MM>.jsonl` with `JournalAppend` (`internal/journal/journal.go`):

```jsonc
{"at":"2026-10-19T13:30:00Z","kind":"askspace","url":"https://github.com/acme/api/pull/175","to":"created","path":"/Users/me/code/spaces/pr-api-175"}
{"at":"2026-10-19T13:42:25Z","kind":"askspace","to":"refreshed","path":"/Users/me/code/spaces/main"}
{"at":"2026-10-19T16:05:10Z","kind":"askspace","url":"https://github.com/acme/api/pull/175","to":"removed","path":"/Users/me/code/spaces/pr-api-175"}
```

`to` is `created`, `refreshed` or `removed`; `url` is a PR space's pull request, `key` a review space's ticket. A server without a config file keeps no journal; a line that cannot be written is logged.

## Safety

- The folders the routes make directly in `spaces_dir` are named `pr-<repo>-<n>`, `review-<key>` and `main`, of `[a-z0-9-]`; a worktree's folder in a space is the clone's name in `[a-z0-9-]`. A folder of such a name without the marker is never touched.
- Nothing outside `<spaces_dir>/pr-*/`, `<spaces_dir>/review-*/` and `<spaces_dir>/main/` is written but the refs fetched into a clone (`refs/remotes/origin/<base>`, and `refs/workbench/pr/<n>`, which Clean Up removes again), the clones' records of their worktrees (`git worktree add` and `remove`), and the journal's line. The clones' own checkouts, branches and refs otherwise stay as they were.
- No git hook runs on a PR's tree: every git command Workbench runs, the ask spaces' and the Changes view's alike, has its hooks off (`-c core.hooksPath=/dev/null`, `GitNoHooks`). A checkout runs `post-checkout`, and a status or a diff refreshing the index runs `post-index-change`; with hooks on, the clone's own hooks would run on the PR's tree (a hook manager such as lefthook reads its commands from the worktree), and under a `core.hooksPath` relative to the worktree, such as husky's `.husky/_`, files the PR commits would run as hooks.
- A walkthrough's Claude runs no git in a PR space (above), its shell the gate's reads alone; the workspace agent's Bash rules are the ticket tool's read-only commands of `ticket_reads`, exactly, anywhere, and the gate's reads.
- gh only reads (`gh pr view`). git and gh run through the login shell as the ticket routes run their programs (`TicketOps.command`), with `GIT_TERMINAL_PROMPT=0` and `GH_PROMPT_DISABLED=1`, each git command within 3 minutes and gh within 30 seconds. Every argument is checked: the PR's number, the base branch, the commits (40 or 64 hex digits), the paths.
- A PR is fetched only into a clone whose `origin` is the PR's repo, so a PR is never fetched from where it is not.
- A worktree moves only when that loses nothing, and cleaning up refuses what would lose something unless forced.
- The routes exist only where the terminals do, and refuse other origins' requests (`TermCrossOrigin`).
- Tests use temporary repos: a bare `origin` holding `refs/pull/<n>/head` that each clone's `url.<bare>.insteadOf` reaches from its GitHub URL, the gh stand-in of `testdata/askspace/gh.sh`, and the ticket routes' login shell and clones directory pointed at them. They cover PRs merged with a merge commit and squashed, a stacked PR whose base branch is gone, a branch of origin named `pr/<n>`, a pruning fetch, and hooks of the clone and of the PR that must not run; and a review space's two PRs of one repo against different bases beside a third repo's, opened again, cleaned up beside a PR space of one of its PRs, refused, and its reviewer started in a test tmux with a stand-in for claude (`internal/askspace/reviewspace_test.go`).

## What the other parts give

- **The ticket routes** (`internal/tickets/tickets.go`, `internal/tickets/sessionmove.go`) give the clones directory, `MainClones`, the login shell (`command`), `ValidPRURL`, `PRParts` (`internal/github/prs.go`) and `RepoSlug`.
- **The Agent tab** (`agent.js`) gives `CB.agent.newChat({scope, ask, maximize})`, with `kind: "question"` for Ask a Question's chat, and `CB.agent.openIn({scope, id, maximize})`, which opens a recent question's.
- **The walkthrough** (`walkthrough.js`) gives `CB.walk.answer({conversation, answer, topic})`, the walkthrough of an answer's code.
- **The journal** (`internal/journal/journal.go`) gives `JournalAppend` and `JournalLine`.
- **The board** (`dashboard.js`) calls `CB.askSpace.openPR(url)` from the PR rows of a ticket's drawer and of a session panel.
- **The changes** (`internal/git/gitdiff.go`, `internal/server/filebase.go`) take the base a feature names for a workspace when none is asked for (`server.WorkspaceBase`, `WorkspaceBaseHooks` of `internal/server/workbench.go`), or for each of its repos (`server.WorkspaceRepoBases`, `WorkspaceRepoBaseHooks`), shown by its label, in `project.changes` and GET /api/file/base; `internal/askspace/askspace.go` names a PR space's fork, labelled `origin/<base>`, and `internal/askspace/reviewspace.go` each PR's fork of a review space.
- **The terminals** (`internal/terminal/sessions.go`) give the ad-hoc Claude session's name and pane command (`adhocName`, `adhocArgv`), which the reviewer starts with (`terminals.startClaude`).
- `index.html` loads `askspace.css` after `taskwork.css`, and `askspaceutil.js` then `askspace.js` after `taskwork.js`.
