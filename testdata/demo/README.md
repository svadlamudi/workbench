# The demo world

`demo.mjs` builds a world in which a made-up team has a ticket in review, runs Workbench in it, and
takes the README's screenshots of that review: `docs/review-plan.png` (the Plan tab with its comments)
and `docs/review-round.png` (Submit Review… from the Artifacts tab). Nothing in the world is anyone's
own: the team is Acme of `examples/profile`, the ticket `PROJ-12`, "Export invoices as CSV", in an
invoicing app with the repos `api` and `web`.

    go build -o /tmp/workbench .
    node testdata/demo/demo.mjs all --out /tmp/workbench-demo --workbench /tmp/workbench --docs docs

`all` builds the world in `--out` (a new or empty folder), then takes the screenshots into `--docs`
(`<out>/shots` by default). `world` and `shots` do one each, and `serve` runs Workbench in a world
built before, on `--port`, until Ctrl-C: its password is in `<out>/config/config.json`. Take the
screenshots on a world just built, as `all` does: `shots` adds round 2's last two drafts after the
Plan tab's shot, and the cards say how long ago each comment was left. Look at both images before
committing them: the leak guard (`tools/leakcheck`) passes an image only once its sha256 is in the
`images-reviewed.txt` beside the deny-list, the maintainer's own, where one is installed.

| File | What it is |
| --- | --- |
| `demo.mjs` | the world, Workbench in it, and the screenshots |
| `repos/<repo>/main`, `repos/<repo>/ticket` | each repo's main branch, and the ticket's changes, left uncommitted in its worktree |
| `docs/round1`, `docs/round2` | the ticket's plans, QA report and hand-off as review round 1 reads them, and as the ticket session revised them for round 2 |
| `app/invoices.html` | the app's invoices page, which the QA captures are rendered from: `?state=before`, `after` or `empty` |
| `comments.json` | the review comments: round 1's, sent; round 2's, drafts; and the two `shots` adds before Submit Review… |
| `tix.mjs` | the ticket tool (`ticket_cli`): the ledger of the world, in the protocol of `docs/contracts.md` |
| `agent.mjs` | what runs wherever an agent would: it notes what it was asked, in `<out>/logs/agent.log`, and does nothing |

The world, all of it in `--out`:

- `home/`, the `HOME` of every program the demo runs, with a `PATH` of the system's folders and
  `home/bin`: `code/api` and `code/web`, the clones; `code/spaces/PROJ-12`, the ticket's space, with a
  worktree of each on `me/PROJ-12` and its docs folder `ticket-docs`, captures in `ticket-docs/qa`;
  `tickets/`, the ledger; `bin/tix` and `bin/agent`.
- `config/`, Workbench's config folder: `config.json`, with the machine keys of
  `examples/profile/config-additions.json` and every agent command `bin/agent`; `profile/`, a copy of
  `examples/profile`; `reviews/`, the review of the space.
- `logs/`: Workbench's log and the agent's.

How the review comes about: the ticket tool starts `PROJ-12` and makes its space; the plans, the QA
report and the hand-off of round 1 go into its docs folder, and the captures are rendered in headless
Chrome. Workbench then takes round 1's comments, on the plans, the hand-off, a capture and a line of
code, through `POST /api/reviews/comments`, and sends the round (`POST /api/reviews/submit`) to the
ticket's session, a new one in tmux running `bin/agent`. Its answer is `docs/round2`: the plan and the
hand-off revised, which leaves three of round 1's comments outdated, and the ticket handed off again.
Round 2's drafts follow. `shots` opens the space in Chrome, shows the Plan tab with a sent comment
picked, adds the last two drafts, and opens Submit Review… from the Artifacts tab with the code left
out of the round.

Options: `--port` (7979), `--tmux-socket` (`workbench-demo`; the demo refuses a socket a tmux server
answers on already, and stops the one it started), `--cdp-port` (9339, Chrome's debugging port),
`--chrome` (`$CHROME`, else macOS's Chrome, else `google-chrome` or `chromium` on `PATH`) and `--fonts`.
Chrome runs headless (`--use-mock-keychain`, a profile of its own in `<out>/chrome`) and loads nothing
but Workbench's pages, the world's files and the page's fonts: Google's, as Workbench loads them, or
with `--fonts DIR` those of a folder holding Inter and JetBrains Mono (`Inter-Regular.otf`,
`Inter-SemiBold.otf`, `JetBrainsMono-Regular.ttf` and the like), when it resolves no host name but
loopback's and the demo uses no network at all. Before each screenshot the page names the world's
home `~`, as it names a home under `/Users` or `/home`, and the demo refuses a screenshot whose text
names the folder it runs in, the user or the machine.
