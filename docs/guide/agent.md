# Agents, ask spaces and questions

Chat with Claude Code or Codex beside the Board, Today or a workspace; open a pull request or the latest main in a space of its own to ask about it; and ask how code works, for an answer that links to the code. [In depth](in-depth/agent.md) has every detail.

## The Agent tab

1. Press the sparkle on the right strip: the Agent tab, beside the Board or the workspace you are in.
2. Pick Claude or Codex, the model and the effort, and ask. Beside a workspace, the agent knows its ticket, its repos and their changes; beside the Board, your tickets.
3. Paste or drop images into the box to show what you mean.
4. When the agent proposes an action, a card (start a session, move a ticket, write to Jira or GitHub), press **Apply** to do it.

Each place keeps as many conversations as you like, picked in the panel's header.

## Ask spaces

An ask space is a workspace to ask questions in rather than change code in.

- **A pull request's**: press ⧉ on a PR in Today's PR inbox, **Open PR workspace** on a ticket's PR, or **Open PR Workspace…** in the workspace strip's **+** menu with a link. Workbench checks the PR's head out in a worktree, compared with where it forked from main.
- **The latest main's**: **Open Main Workspace…** in the same menu checks out the freshly fetched `origin/main` of the repos you pick.

Each opens beside a new chat of its agent. Opening a space again brings it up to date; **Clean Up Space…** in its tab's menu removes it. Both need `clones_dir`, a clone of each repo.

### Ask a Question

1. Press **Ask a question** at the end of the Dashboard's header, or **A** on the Dashboard.
2. Type the question, as many lines as you need, with images if they help.
3. Pick where to read: the latest `origin/main` of the repos you pick, or a ticket's workspace.
4. Pick the agent, the model and the effort, and press **Ask**.

[![Ask a Question with a question typed and the repos to read](../ask.png)](../ask.png)

The space opens with its Agent panel maximized, and an agent that only reads answers with links to the code. One click turns the answer into a [walkthrough](walkthroughs.md).
