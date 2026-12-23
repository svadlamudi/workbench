# Environments, the dev env queue and shipping

Every environment your workspaces use, in one place; the shared dev env's queue; how a ticket's PRs go from open to merged.

## The Environments tab

**Environments** (Q) lists every environment of every workspace in one table: the workspace, the env's name, its kind (sandbox, staging, local), its status, when it expires, its URL and the builds deployed to it. The worst come first: an env that ran out or failed, then those expiring within a day, then the rest. The head sums it up, as in `4 environments in 3 workspaces · 1 in trouble · 1 expiring within a day`.

Each row joins two sources:

- what the skills and tools of a workspace set (its `envs` file, the Env tab's cards), and
- the ticket ledger's sandbox of each ticket, which shows even when the ticket's space is gone (its workspace name is then the ticket's key, and it cannot be opened).

Click a row to open its drawer: the same card as the workspace's Env tab, with its links, logins (masked until **Show**), hosts, deployed builds and commands. **Open workspace** goes to the workspace; Esc or **Close** shuts the drawer. A command typed from the drawer goes into a new shell of the env's own workspace.

## The dev env queue

Under the table sits the shared dev env's queue, the one the board's Queue view showed: who holds the lock and since when, who waits in line, and who is parked. Park, Resume, Resume at the front, Release… and Remove work as before; Park on the holder, Resume and Remove give you 5 seconds to undo. The tab's badge counts the tickets waiting.

A ticket waiting for the dev env shows **Waiting for dev…** in its workspace menu, and its Sandbox pane turns into the waiting page: its place in line, which of your workspaces' agents holds the lock and for how long (click a row to open that workspace; **Message <agent>** types a message to the holder's agent, for example to finish and release it), **Leave the queue** and **Park workspace**, what happens when its turn comes, and what keeps going in the sandbox meanwhile. When the lock is granted, the primary action becomes **Sign in & go**. Miss the turn and the ticket goes to the back of the line, not out.

## Shipping a ticket's PRs

Maximize the PRs pane of a ticket's space to see its ship stages, picked by where the ticket is:

- **PRs open**: the PRs chained in merge order (the profile's PR announcement order), a row per PR with its CI and state, the failing checks of a red CI, and the commits not pushed. **Push fix to api#12** pushes them (a repo with uncommitted changes is refused, and nothing is pushed). **Ready for review: notifies reviewers…** asks once, then marks every draft ready. **Copy PR list for chat** and **Open in GitHub** are beside it.
- **PR feedback**: the reviewers' threads sorted by who has to act. A question is your decision (**Send to agent with my answer**, or **Reply** on GitHub), a change asked for is the agent's (**Send to agent**), praise is FYI. Retag any thread; the tag is kept per thread.
- **Merge**: **Merge N in order** stays in the Merge tab, disabled with why (its title) while a PR waits or GitHub is off; a draft shows Draft, and while any is left Merge says which ("api#41 and web#88 are drafts", as GitHub merges no draft), with **Ready for review** beside it marking those ready; once every PR is approved and green, it starts a merge run in the Workbench server: it merges one PR at a time on GitHub, waits for the next PR's CI, and stops on the first failure. The run survives a closed tab or a restart; a restart pauses it, so nothing merges until you press Resume merge. **Pause after this PR** stops before the next merge; **Resume merge** goes on. A failure raises an ask, *Merge stopped: <reason>*, in Needs you: **Send to the agent** gives the agent the failure to fix, **Retry merge** merges again from that PR. The cards below say where Jira goes, what **Clean up** removes, and the follow-up tickets to ask the agent for; the chips sum up the ticket's cycle, **→ Stats** opening its numbers.

## Stats

**Stats** answers *How am I doing?* by day, week or month: cycle time, prompts per day and progress against the period before, with the history table under them. Opened from a ticket's **→ Stats** (or `#stats?key=PROJ-12`), it shows that ticket's cycle first.
