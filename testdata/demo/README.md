# The demo world

`demo.mjs` builds a world in which a made-up team has a ticket in review beside the rest of its board,
runs Workbench in it, and takes the README's screenshots into `docs/`: the Board, Today, the ticket's
details, New Ticket Session, Ask a Question, the palette, the ticket's workspace with a shell
terminal, the workspace with each of its Ticket (on the hand-off and on Details), PRs, Plan,
Artifacts, Rounds, Env and Walkthrough tabs open, the QA report, the lightbox on a capture, its before
beside its after and on a recording at the frame of its comment, a file's diff in edit mode beside its
comment, Submit Review… and Pull in latest main. Nothing in the world is anyone's own: the team is
Acme of `examples/profile`, the ticket `PROJ-12`, "Export invoices as CSV", in an invoicing app with
the repos `api` and `web`.

    go build -o /tmp/workbench .
    node testdata/demo/demo.mjs all --out /tmp/workbench-demo --workbench /tmp/workbench --docs docs

`all` builds the world in `--out` (a new or empty folder), then takes the screenshots into `--docs`
(`<out>/shots` by default). `world` and `shots` do one each, and `serve` runs Workbench in a world
built before, on `--port`, until Ctrl-C: its password is in `<out>/config/config.json`. Take the
screenshots on a world just built, as `all` does: `shots` adds round 2's last two drafts after the
Plan tab's shot, and the cards say how long ago each comment was left. Look at every image before
committing them: the leak guard (`tools/leakcheck`) passes an image only once its sha256 is in the
`images-reviewed.txt` beside the deny-list, the maintainer's own, where one is installed. The guard reads an image's bytes too: should a run of them spell a denied term by chance, save the image again losslessly (its pixels the same, its bytes not) and list the new sum.

| File | What it is |
| --- | --- |
| `demo.mjs` | the world, Workbench in it, and the screenshots |
| `jobs.mjs` | waits on a job a route starts (202 `{job}`), as Break Up Changes' making is, to its result in `GET /api/activity`, and on the jobs it starts after (its stack check) |
| `repos/<repo>/main`, `repos/<repo>/ticket` | each repo's main branch, and the ticket's changes, a commit on its branch |
| `repos/<repo>/stack` | the changes of `PROJ-14` of the board, which Break Up Changes makes a stack of: `PROJ-14-stack/G1` (`api`, "Tax per line in the API") and `G2` (`web`, "Tax column on the invoice") |
| `docs/round1`, `docs/round2` | the ticket's plans, QA report and hand-off as review round 1 reads them, and as the ticket session revised them for round 2 |
| `app/invoices.html` | the app's invoices page, which the QA captures are rendered from (`?state=before`, `after` or `empty`) and the recording of the export (`idle`, `after`, `exported`) |
| `board.json` | the rest of the team's board: the other tickets, in every lane, written into the ledger with their times relative to now |
| `comments.json` | the review comments: round 1's, sent, each with what the agent did of it (`did`, recorded as round 1's outcome, one entry a comment led by its id, so each shows the agent's answer); round 2's, drafts, one on a frame of the recording; and the two `shots` adds before Send round… |
| `tour.json` | the walkthrough `shots` shows, made a link by `workbench tour` |
| `remote.json` | the made-up Jira issue of `PROJ-12` and its two draft PRs with their reviews, which the Ticket and PRs tabs show |
| `tix.mjs` | the ticket tool (`ticket_cli`): the ledger of the world, in the protocol of `docs/contracts.md` |
| `agent.mjs` | what runs wherever an agent would: it notes what it was asked, in `<out>/logs/agent.log`, and does nothing |
| `walk.mjs` | what runs where claude writes a walkthrough (`walkthrough_cmd`): a short walkthrough of the branch's changes, in claude's stream-json, and exit 0 |
| `gh.mjs`, `github.json` | the made-up GitHub of `--github`: `gh` as Workbench runs it, over the board's PRs and the teammates', their reviews and how long CI runs as `github.json` has them |

The world, all of it in `--out`:

- `home/`, the `HOME` of every program the demo runs, with a `PATH` of the system's folders and
  `home/bin`, and a shell prompt naming no user or machine: `code/api` and `code/web`, the clones; `code/spaces/PROJ-12`, the ticket's space, with a
  worktree of each on `me/PROJ-12` and its docs folder `ticket-docs`, captures in `ticket-docs/qa`;
  `tickets/`, the ledger; `bin/tix`, `bin/agent`, `bin/walk` and, with `--github`, `bin/gh`.
- `config/`, Workbench's config folder: `config.json`, with the machine keys of
  `examples/profile/config-additions.json`, every agent command `bin/agent` and the walkthrough's `bin/walk`; `profile/`, a copy of
  `examples/profile`; `reviews/`, the review of the space.
- `origin/api.git`, `origin/web.git`: the clones' `origin`, whose `main` moved on by three commits
  after the ticket's branches left it, for Pull in latest main.
- `github/prs.json`, with `--github`: the made-up GitHub's PRs, as `gh` leaves them.
- `logs/`: Workbench's log, the agent's (and the walkthroughs') and `gh.log`, each call of `bin/gh`.

How the review comes about: the ticket tool starts `PROJ-12` and makes its space; each repo's changes
are committed on its branch, and `origin`'s `main` moves on. The plans, the QA report and the hand-off
of round 1 go into its docs folder, and the captures are rendered in headless Chrome, the recording
too: the page's frames played into a canvas that a `MediaRecorder` records as WebM. Workbench then
takes round 1's comments, on the plans, the hand-off, a capture and a line of code, through
`POST /api/reviews/comments`, and sends the round (`POST /api/reviews/submit`) to the ticket's
session, a new one in tmux running `bin/agent`. Its answer is `docs/round2`: the plan and the hand-off
revised, which leaves three of round 1's comments outdated, and the ticket handed off again. Round 2's
drafts follow, the one on the recording with the still of its frame (`POST /api/attachments`). Last,
`PROJ-14` of the board, an implementing ticket with no session and no PR, gets its space with
`repos/<repo>/stack` committed in each repo, and Break Up Changes' own route
(`POST /api/stacks/breakup`, stacked) breaks it up into the groups `G1` and `G2` of
`code/spaces/PROJ-14-stack`, the world's one stack, for the Stacks pane and Split off.

`test/demoworld.test.js` builds a world with a build of the tree in the gates' node tests (about 30 s),
and checks what each of those routes made: so a route the world calls that answers in a new shape
fails there, and the kit changes with it. The routes only `shots` calls (`POST /api/envs/set`, the
page's stubs of the remote ones) are not in it.

`shots` opens the space in Chrome and goes through the screenshots in the order `demo.mjs`'s `shots`
lists them: it sets the ticket's sandbox (`POST /api/envs/set`) with a file of two made-up logins,
0600 in `home/.cache/tix`, before the Env tab, starts a shell for the terminal, and makes the
walkthrough's link with `workbench tour < tour.json`. A tab's shot is the whole window, the
Workspaces pane folded and a file open beside the tab. The world has no Jira and no GitHub: for the
Ticket and PRs tabs, the page answers `GET /api/jira/issue`, `/api/prs/workspace`, `/api/prs` and
`/api/prs/feedback` itself with `remote.json`'s issue and PRs, in the shape Workbench's routes give
them, and turns the profile's Jira and GitHub on, as the browser tests' stubs do, until the
walkthrough's shot loads the page again. Chrome runs with `--disable-3d-apis`, so that a
terminal draws its text in the page rather than in WebGL, where the demo could not read it. The demo
refuses a `--port` something answers on already.

## GitHub and walkthroughs

The world has no GitHub unless asked: `world --github` (once the world is built, so the build is the
same) or `serve --github` (a world built before too) puts `gh.mjs` on the world's `PATH` as `bin/gh`,
as the Go tests put their stand-ins for gh (`internal/testkit`), and Workbench, finding gh, turns
GitHub on at its next start. It reads nothing from the network: its PRs are those the board's ledger
entries record and the teammates' that `github.json` lists, in `github/prs.json`.

    node testdata/demo/demo.mjs world --out /tmp/workbench-demo --workbench /tmp/workbench --github
    node testdata/demo/demo.mjs serve --out /tmp/workbench-demo --workbench /tmp/workbench

- A merge run: `PROJ-13`'s `api#41` and `web#88` are approved, `api#41`'s CI running. Merge 2 in
  order on its PRs tab (its space first: `tix space PROJ-13 api web` with the world's `HOME`) waits on
  CI, which turns green 20 seconds (`ciSeconds`) after GitHub is first asked, merges it, waits on the
  next PR's CI, which a merge starts again as on a new base, and merges that: done in about a minute.
- A run that stops: `PROJ-9`'s `api#39` waits on a review, so a merge run there stops at it.
- The Review board: `dana`'s `api#43` asks your review (To review), `lee`'s `web#90` moved on since
  you asked changes (Re-review), and `lee`'s `api#44` asks no one: Add PRs with its link puts it on
  the board, read. A link of yours (`api#39`) is not for review: Add PRs says so, with Open.
- CI by hand: `HOME=<out>/home <out>/home/bin/gh demo ci <PR address> running|green|red` sets a PR's CI
  (running: green `ciSeconds` later); `gh demo show` lists the PRs as they stand.

gh merges a PR only once it is approved and its CI is green, as a protected branch would; the clones
and their `origin` do not move. `shots` refuses a world with `bin/gh`: the screenshots are of GitHub
off. Remove `home/bin/gh` and start Workbench again to turn it off.

Walkthroughs need no flag: Generate on a workspace's Walkthrough tab runs `bin/walk` in claude's place,
which answers at once with a walkthrough of the branch's first changed lines, four files at most, a repo
at a time, and Workbench checks and shows it as it does claude's.

Options: `--github` (above), `--port` (7979), `--tmux-socket` (`workbench-demo`; the demo refuses a socket a tmux server
answers on already, and stops the one it started), `--cdp-port` (9339, Chrome's debugging port),
`--chrome` (`$CHROME`, else macOS's Chrome, else `google-chrome` or `chromium` on `PATH`) and `--fonts`.
Chrome runs headless (`--use-mock-keychain`, a profile of its own in `<out>/chrome`) and loads nothing
but Workbench's pages, the world's files and the page's fonts: Google's, as Workbench loads them, or
with `--fonts DIR` those of a folder holding Inter and JetBrains Mono (`Inter-Regular.otf`,
`Inter-SemiBold.otf`, `JetBrainsMono-Regular.ttf` and the like), when it resolves no host name but
loopback's and the demo uses no network at all. Before each screenshot the page names the world's
home `~`, as it names a home under `/Users` or `/home`, and the demo refuses a screenshot whose text
names the folder it runs in, the user or the machine.
