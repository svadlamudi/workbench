# Working a ticket

Take a ticket from the Board to merged: hand it to a Claude Code session, review what comes back, bring it up to date with main, approve it and clean up. It needs a ticket tool ([Your setup](setup.md#the-ticket-tool)). [In depth](in-depth/board.md) has every detail.

## The Board

The lanes are your workflow's statuses, To Do to Done; a card is a ticket, with its age, its session's state and flags such as a sandbox or the review round it is in. **/** searches the cards, To Do's Jira issues too, and **Refresh** reads the PRs and Jira again.

[![The Board: lanes from To Do to In Review, a card per ticket](../board.png)](../board.png)

## 1. Start it

1. Press **Start** on an issue of the **To Do** lane, which lists your Jira issues not started yet. To start one by key, open **New ticket session…** from the Agent tab or the palette.
2. Check the model, the effort and the **Review** level (Auto, or Light to Max): how hard the session reviews its own work before it hands off.
3. Add extra instructions if you have any, and press **Start Session**.

[![Start Ticket Session with PROJ-18 typed, the command it runs, the model, effort and review level](../start.png)](../start.png)

The session runs in tmux, in the ticket's workspace: a worktree of each repo on a branch of its own. It researches, plans, implements and verifies, and moves the card as it goes. With Move to In Progress (`jira_workflow`), its Jira issue is assigned to you and moved to In Progress first.

## 2. Follow it

1. Press **Attach** on the card to open its workspace with its terminal. Its sessions keep running when you close the tab.
2. Press **Alt+7** for the Env tab: the sandbox or dev env it deploys to, with its URL and logins to copy.

[![The ticket's workspace: the Workspaces list, the api worktree in the project tree, export.go open, and a shell with the branch, origin/main three commits ahead and the diff's stat](../workspace.png)](../workspace.png)

[![The workspace with the Env tab: a sandbox, masked logins and Open & Copy Password](../env.png)](../env.png)

No-ticket work goes the same way: **New no-ticket item…** keys it `nt-<slug>`, with a brief in place of the Jira issue.

## 3. Review its hand-off

When the card reaches **Awaiting review**, click it: the details show the hand-off, what changed and each criterion's verdict. **Review** opens its workspace; **Alt+2** shows the same hand-off beside the code.

[![The workspace with the Ticket tab on the hand-off: the changes in api and web, and each acceptance criterion's verdict](../handoff.png)](../handoff.png)

The Ticket tab's **Details** shows the ticket on this machine and its Jira issue.

[![The workspace with the Ticket tab on Details: the ticket on this machine, then its Jira issue](../pane-ticket.png)](../pane-ticket.png)

Review it and send your comments back as rounds: [Reviewing changes](review.md).

## 4. Bring it up to date with main

1. Press **Pull in latest main** in the workspace's top bar. The badge counts the commits its repos are behind.
2. Pick what to do with each repo: **Rebase**, **Rebase into one commit**, **Merge**, **Update to main** or **Skip**, and whether to push when done. Each row says what will happen.
3. Press **Pull In**. The ticket's session does it, fixing conflicts by the plan and the hand-off, and runs the quick checks before it pushes.

[![Pull In Latest Main: api to merge, 2 behind; web to rebase, 1 behind](../pull-main.png)](../pull-main.png)

## 5. Approve it

1. Press **Commit & Open Draft PRs…** on the hand-off, or approve in Submit Review.
2. The session commits and opens draft PRs; the card moves to PR open.
3. Follow the PRs in the **PRs** tab: their CI, reviews and merge state. **Get PR feedback** lists their reviewers' threads, and **Send to agent…** sends them back as a round.

[![The workspace with the PRs tab: two draft PRs with their CI, reviewers and threads, and their feedback by file](../prs.png)](../prs.png)

## 6. Merge and clean up

1. **Refresh** reads the PRs: a ticket whose PRs are all out of draft moves to In Review, one whose PRs all merged to Ready to Ship, its Jira issue along with it.
2. **Clean up N**, beside Refresh, removes the workspaces, worktrees and local branches of the tickets that shipped. **Clean up** in a card's ⋯ menu previews then cleans one ticket.

With `refresh_every` set, the refresh runs on its own.
