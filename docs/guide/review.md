# Reviewing changes

Review a ticket's work the way you would review a colleague's: the code against main, the plan, the QA evidence and the hand-off. Then send your comments to its agent in a round. [In depth](in-depth/review.md) has every detail.

## Review the code

1. Open the ticket's workspace (Review on its card or in its hand-off) and press **Alt+0** for the Changes view: every changed file of every repo, against where the branch left `origin/main`.
2. Click a file: its diff opens in a review tab. **F7** and **Shift+F7** step through the changes, on into the next file.
3. Press **X** to check off the change at the caret and jump to the next one. **U** steps through only the unreviewed ones, so a review is read, **X**, read, **X**.
4. Press **D**, or hover a change's gutter marker, to see its old code.

| Changes and review marks | Old code of a change | Only the unreviewed |
|---|---|---|
| [![Changes against main, with reviewed files checked off](../review-changes.png)](../review-changes.png) | [![The old code from main in a popup](../review-oldcode.png)](../review-oldcode.png) | [![The review menu: all or unreviewed changes, and review marks](../review-filter.png)](../review-filter.png) |

## Comment on a line, or fix it yourself

1. Select lines in the diff and press **C**, or click the **+** in the gutter, then write your comment. It is a draft of the ticket's review.
2. For a quick fix, press **E** (or double-click the new side) and edit right there, with go to definition and gopls's diagnostics; **Esc** goes back to reviewing, **Cmd+S** saves.

[![A file's diff in edit mode, a draft comment under line 9, the Changes view beside it](../diff.png)](../diff.png)

## Comment on the plan

1. Press **Alt+3** for the Plan tab. The outline jumps to a heading and counts its comments.
2. Select a passage and press **C** to comment on it. **N** and **Shift+N** go through the comments.

A comment follows its passage as the agent revises the plan, and turns outdated, with what it said, when its passage goes.

[![The Plan tab with a draft and a sent comment](../review-plan.png)](../review-plan.png)

## Check the QA evidence

1. Press **Alt+4** for the Artifacts tab. **Report** shows the QA report: each criterion's verdict, with the captures that prove it.
2. **Gallery** shows every capture by QA round, each before beside its after.

[![The QA report: four criteria passed, each with its before and after captures](../qa-report.png)](../qa-report.png)

[![The Artifacts gallery: a recording, then the before and after of the invoices page](../artifacts.png)](../artifacts.png)

## Comment on a screenshot or a video

1. Click a capture to open it full size. **←** and **→** go through the others.
2. Press **B** and drag a box, or **P** and click a point, then write what to change.
3. Press **C** to compare it with its before, side by side or swiped, zoomed and panned together.
4. On a recording, play it, pause on the frame (**Space**; **,** and **.** step a frame) and comment the same way: the comment keeps its time, and the agent gets the still with the spot drawn on it.

[![The lightbox with a box comment on the Export CSV button and its card](../capture.png)](../capture.png)

[![The before and after of the invoices page side by side](../compare.png)](../compare.png)

[![The lightbox on a WebM paused at 0:03.4, a point comment on the download's toast](../video.png)](../video.png)

## Send a round

1. Press **Submit Review…** in the Changes view, the Plan, the Artifacts or the Rounds tab.
2. Write a summary, and pick **Request changes** or **Approve**.
3. Tick what the round covers: the plan, code, screenshots and videos, the QA reports and the hand-off. Leave one out to send it in a round of its own.
4. Press **Submit**. The ticket's Claude session gets the round: with Request changes, it researches, fixes and verifies again, then hands off for another review; with Approve, it commits and opens draft PRs.

[![Submit Review with Request changes picked and the code left out of the round](../review-round.png)](../review-round.png)

## Follow the rounds

Press **Alt+6** for the Rounds tab: the drafts of the round you are writing, then each round sent, newest first, with what came of it and its comments as they stand now.

[<img src="../rounds.png" width="420" alt="The Rounds tab: round 2's drafts and round 1's comments, some outdated">](../rounds.png)

## Answer the pull requests' reviews

Once the PRs are open, the **PRs** tab lists them with their CI and reviews:

1. Press **Get PR feedback** to list what the reviewers said, by PR and file.
2. **Next** and **Previous** (**Alt+F9**, **Alt+Shift+F9**) walk the unresolved comments.
3. Press **Send to agent…** to hand them to the ticket's session as a review round.
4. **Ready for review** takes a draft PR out of draft; **Copy for chat** copies a message naming the PRs, to post in a chat.

[<img src="../prs.png" width="420" alt="The PRs tab: two draft PRs with their CI, reviewers and threads, and their feedback by file">](../prs.png)
