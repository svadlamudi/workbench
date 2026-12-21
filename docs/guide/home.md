# Home

Home is the first tab and the one place that says what needs you: every question for you across your workspaces, every workspace at its stage, and your open PRs by how far they are from merging. One list feeds its count, the rail's badges and the **Home** badge, so they always agree.

## Read it top to bottom

1. The **state bar** counts your workspaces by state: **Stopped** (an agent died or never started), **You** (workspaces with an ask of yours, and each ask that belongs to no workspace), **Agents working**, **Waiting on others**, **Idle**, **Done** and **Parked & quiet** (**Parked** is a workspace you parked; **Quiet** is one where nothing moved for over 7 days, that asks nothing and has no agent at work; the segment says the one it holds, and each fleet line says which, "Parked" or "Quiet · 9d"). A segment is as wide as its count, and the bar adds up to what the page shows: the fleet, the parked ones it leaves out and the merged ones under the ladder. Review spaces and project folders are not counted (the bar's end says how many there are, "+ 1 review space · 1 project", since the workspace switcher counts them by state too); their asks still get a row. Click a segment to show only those workspaces; click it again for all. At its right: the environments in one line, read when Home opens (click opens **Environments**), and when GitHub was last read.
2. **Needs you** is one row per workspace: its state, its name, what is asked in a real sentence, the PRs it is about (a dot for checks, a square for review; a PR's name is shown whole or not at all: it goes when the sentence needs the room or says it already, and stays in the tooltip), how long it has waited on one shared scale (it spreads the first hours and is full at 48 hours), and one verb that names what you do: **Answer** a question, **Reply** to an agent that finished its turn and asked nothing, **Review** work handed to you, **Fix** a failed check or a conflict, **Merge** a PR that can merge. A row never shows a cut piece of the agent's message: it leads with the question, or says the agent finished its turn; the open row has the whole message, folded at a sentence end with **More** when it is long. Within a workspace a question, decision or merge leads; a **Reply** row comes last, and it does not quote the row's own name. A row shows three PRs and **+N** for the rest. Stopped workspaces come first, as many as the bar's **Stopped** says, each with **Resume** (*Agent stopped · during Review*, the words its header says) or **Start session…** (*No agent session at Review*) and its asks under **+N more**; then agents blocked on you, then people waiting on you, then wrap-ups.
3. The **Fleet** is every workspace once, at its stage from Research to Ship, coloured by who acts next. A ring pulses round the dot while its agent runs, and an orange number is its open asks. On a wide window it is six lanes (a stage with no workspace is only its label), on a narrower one a line each with its stage bar. Click one to open its workspace; rest on it for what it does now.
4. The **Merge ladder** is your open PRs on five rungs: **Ready**, **1 step**, **2+ steps**, **With reviewers** and **Drafts** (yours to mark ready). A ready PR carries **Merge**, which opens its workspace's PRs pane on Merge (or GitHub for a PR no workspace holds); nothing merges from Home. **Merged · clean up** lists the workspaces whose work is merged; they are listed there and not in the fleet.
5. **Shipped** is tickets shipped per day for 14 days, shown once something shipped; rest on a day for its number. **History** opens **Stats**.

On a very wide window (2200 px and up) the rows take the widest column with the merge ladder under them, the selected row opens in a reader column of its own with the agent's whole message (one row is always open there), the fleet is a line per workspace with what each does now (its stage is on the line, so the words leave it out) and also shows parked workspaces (dashed), and **Shipped** spans 30 days: a chart with its axes, or, when fewer than five days shipped anything, a short line with a dot and its count on each such day. Under a short open row the reader lists the workspace's other asks (else the next ones in the list; click one to open it there) and what the workspace did last (**Recent**: what its agent's session last said and did, with the dates of its rounds and checks). There each panel ends where its content ends. Names take the width they need, up to a share of the row. On such a window **Stats** puts **Now** beside the history, and a chart with three bars or fewer stays short. **Stats** counts **Tickets in progress** (tickets on the board, by lane); the **Fleet** counts workspaces.

On a window 2200 px wide or more Home is three columns: the rows, the selected row opened in a reader of its own (so the list does not move under a long message), then the fleet, the ladder and the trend. The columns run to the foot of the window.

## Answer an ask

- **j**/**k** or **↑**/**↓** move the selection; the selected row opens in place with its question, the rest of the message, its context, the workspace's stepper and its options **①②③**, each said once. **Space** folds it.
- **Enter**, a click on the row and its verb all do the same thing: open the workspace on the exact spot the ask is answered at (the agent's composer, the plan, the hand-off, the PRs pane, the sign-in).
- To answer without leaving: pick an option (click, or **1**-**9**) and **Send ① to the agent** (**⌘↵**), or **Reply here…** to write your own words (offered on what an agent asked, not on a PR to merge or a check to fix). Nothing commits or pushes.
- An answer waits 10 s behind **Undo**, then goes to the agent's session: picked in its question picker when one is open, else typed as a message. It says **delivered**, **queued** or **failed**.
- Several decisions of one workspace (a plan's, say) show as **1 of 2**, **2 of 2**, the recommended option picked; **Send 2 answers to the agent** sends them as one message.
- A gate on a ticket with no session offers **Start session…** instead.
- **No longer needed · not counted** lists asks an agent withdrew, with why; **Dismiss** removes one.

Rows and chips slide to their new place when the order changes, and counts tick to their new value. With **Reduce motion** on in your system settings nothing animates.

## When there is nothing, or no server

- With no workspace yet, Home is one card: what Workbench does, **Start a ticket workspace…** and **Open a folder…**.
- If the server stops answering, a band across the top says **Can't reach Workbench · this is what it last read**, with **Try again**. It goes as soon as the server answers.

## Getting back

Leaving a workspace for a tab puts **‹ name** after the tabs; back in the workspace its header offers **‹ Home** (or the tab you left). **⌘[** takes either. **Esc** only closes what is open.

## Asks from agents

An agent raises an ask with `workbench ask`:

```
workbench ask set --kind decision --title "Where does the retry ceiling live?" \
  --option "Per account|one account cannot starve the others|recommended" --option "Global|simpler" \
  --explainer why.md --ref R-04 --asked-by "planner agent"
workbench ask obsolete --id s-1a2b3c --why "plan v2 settled it"
workbench ask done --id s-1a2b3c
```

The workspace is the current directory's unless `--workspace` names one (a key or a path). A ticket space keeps its asks in its docs folder (`asks/asks.json`), so they go with the space; other workspaces keep theirs in the config folder's `asks/`. Questions a Claude session asks itself (AskUserQuestion, and a plan to approve) show up on their own.
