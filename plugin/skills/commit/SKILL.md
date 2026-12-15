---
description: Commit this branch's changes - one commit per repo, granular commits in the repos the team marks granular; with a ticket KEY, in every repo of the ticket
argument-hint: [ticket KEY]
---

Commit the changes in this branch, following the guidelines below. Arguments: $ARGUMENTS

## Guidelines

## Settings
1. `ticket` is the ticket tool and `ticket-check` the ticket check, both on PATH from this plugin. Read the settings: `ticket config | jq '{branch_prefix, tickets_dir, spaces_dir, docs_dir, github_org, space, granular: [.repos | to_entries[] | select(.value.granular) | .key], references, user_references}'`. Below, `<prefix>` is `branch_prefix`, `<tickets>` is `tickets_dir`, `<spaces>` is `spaces_dir`, `<docs_dir>` is `docs_dir`, `<docs>` is `space.docs` and `<org>` is `github_org`.
1. The team's references: before committing, read the first five lines of each file `references` lists (`head -5`), where a reference names the skills it serves as `/ticket:<name>`, and read in full each one that names `/ticket:commit`, or names none. Where one is more specific than this skill, it wins. Then read every file `user_references` lists (the user's own references; none when it is empty or missing): they win over this skill and the team's references alike.
1. A step that defers to the team's or the user's references follows their text, not a memory of it: when that text isn't in your context (after a compaction, or in a fresh session), Read the files again before the step.

## Ticket context
1. It's ticket work when the argument names a ticket KEY, or the branch is `<prefix><KEY>` and `<tickets>/<KEY>.json` exists; stop and ask if the argument's KEY has no ledger file. Otherwise commit in the current repo only and skip this section.
  1. A KEY is a Jira key like `PROJ-123`, or a no-ticket key like `nt-export-csv`: lowercase `nt-` plus a slug, with no Jira issue even when the slug mentions one.
1. Commit in every repo the ledger records that has changes, from that repo's worktree: `jq -r '.repos | to_entries[] | "\(.key) \(.value.worktree // "-") \(.value.branch // "-")"' <tickets>/<KEY>.json`. Skip a worktree that isn't on its recorded branch and say so: a main checkout recorded for an older ticket may have moved on to other work.
1. The worktree's changes are in scope, less the local files the space adds: the team config's `space.local_files` (an entry ending in `/` is a folder, with everything under it) and anything under `<docs>/`.
1. Before committing, run the ticket check. Don't commit ticket work without its verdict unless the user says so.
  1. The session id is `$CLAUDE_CODE_SESSION_ID`, which the Bash tool exports (`echo "$CLAUDE_CODE_SESSION_ID"`); only when that is empty, the folder that contains the scratchpad directory. Never guess it from transcripts or `$TMPDIR`: with neither, stop and say so. Never dump the environment (`env`, `printenv`, `set`) to find it; echo only that one variable. `ticket session <session-id>` prints the ticket this session is registered to. If it prints nothing, register the session with `ticket start <KEY> --session <session-id>`, which adds it to the ticket and keeps the ticket's other sessions. If it prints another ticket, stop and ask; don't re-register the session or skip the check.
  1. Run it with the Bash timeout at 600000; if the Bash tool moves it to the background, wait for its completion notice: `printf '{"session_id":"%s"}' <session-id> | ticket-check`.
  1. Fix or explicitly justify every finding before committing; a blocked state is rechecked on every on-demand run.
  1. If a fix changes runtime behaviour, redeploy to the QA env (the ticket's sandbox with `ticket sandbox <KEY> deploy`, or the dev env under its lock) and rerun the affected acceptance criteria before committing, as `/ticket:ticket` describes, and update the hand-off file `<KEY>-review.md`, in the space's `<docs>/` (`<spaces>/<KEY>/<docs>/`) or else `<docs_dir>/`.
1. After committing, record each repo's newest commit: `ticket repo <KEY> <repo> --commit <sha>`.
1. Don't push; `/ticket:draft-pr` pushes.

## Understand changes
1. Identify all the changed files.
1. Identify the files that are in scope of this work.
  1. Any files that were asked to be changed as part of a prompt
  1. Any files that were created as part of a prompt.
  1. When in doubt, ask which files should be included.
1. Understand the changes in the files.
1. In a repo that takes granular commits (see Commit), break the changes up into small, self-contained sets.

## Commit
1. The repo decides the granularity (`git remote get-url origin` names it as `<org>/<repo>`):
  1. The repos the team's config marks granular (`granular` above): granular commits, as below. `/ticket:pull-main` reads the same list for its defaults (merge here, rebase elsewhere), and Workbench's `granular_repos` setting (in its profile) repeats it: change both together.
  1. Every other repo: exactly one commit for the work.
1. Fixes after review or CI are separate follow-up commits in every repo. Never amend or force push without approval.
1. The approval file a Workbench approval names (`<KEY>-approval-<N>.md`, at the path it gives) is that approval for the repos it marks amend under "Commits already on the branch". When it lists files (a partial approval), commit only those.
1. A `/ticket:pull-main` the user runs (Workbench's Pull in latest main types it with a choice per repo, or the user types it) is that approval for exactly what it chooses: the rebases and squashes of the repos that chose them, with the conflict fixes folded into the commits they replay, and the force-pushes of the repos that chose push. Nothing else, and never one you run yourself.
1. Granular commits:
  1. Always prefer granular commits over grouping changes together.
  1. Use small, self contained commits - one logical change per commit.
  1. Changes across separate files should each get their own commit, even if the change is identical (e.g. the same typo fix in two different files).
  1. Even within a single file, split into multiple commits if there are distinct logical changes.
    1. Use `echo -e "y\nq" | git add -p <file>` to stage individual chunks.
    1. Example: adding a "valid" job and an "invalid" job should be two separate commits.
    1. When the same change is made to multiple functions/handlers in one file, each function gets its own commit — use `git add -p` to stage one hunk at a time.
  1. For new modules or features, split into separate commits:
    1. Infrastructure/setup first (e.g., pom.xml, module config)
    1. Then group related types by domain (e.g., post types, stats types, report types)
  1. Order commits so each one compiles independently: add definitions before usages, remove usages before definitions.
1. Never use git add -A. Always add specific files.
1. Message: follow the repo's recent history (`git log --oneline -n 20`); the current convention is `<KEY>: <summary>` for ticket work, and for an `nt-` key `[No ticket] <summary>` (the key itself never goes in the subject). Be concise: a subject plus at most a 4–6 line body, wrapped at 72 characters, of what changed and why. Enumerated detail belongs in the PR body.
1. Follow the team's references and your own instructions on attribution and co-author trailers in the commit.
1. Report each repo's commits: short sha and subject.
