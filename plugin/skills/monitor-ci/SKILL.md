---
description: Monitor CI for the current branch's PR, or for every PR of a ticket, and fix any failures related to our code
argument-hint: [ticket KEY]
---

Monitor the CI run for the current branch's PR and fix any failures related to our code. Arguments: $ARGUMENTS

## Settings
1. `ticket` is the ticket tool, on PATH from this plugin. Read the settings: `ticket config | jq '{branch_prefix, tickets_dir, github_org, references, user_references}'`. Below, `<prefix>` is `branch_prefix`, `<tickets>` is `tickets_dir` and `<org>` is `github_org`.
1. The team's references: before starting, read the first five lines of each file `references` lists (`head -5`), where a reference names the skills it serves as `/ticket:<name>`, and read in full each one that names `/ticket:monitor-ci`, or names none. Where one is more specific than this skill, it wins. Then read every file `user_references` lists (the user's own references; none when it is empty or missing): they win over this skill and the team's references alike.
1. A step that defers to the team's or the user's references follows their text, not a memory of it: when that text isn't in your context (after a compaction, or in a fresh session), Read the files again before the step.

## Ticket context
1. It's ticket work when the argument names a ticket KEY, or the branch is `<prefix><KEY>` and `<tickets>/<KEY>.json` exists. Then monitor every open PR the ledger records (`.repos[].pr`), not just the current repo's.
  1. A KEY is a Jira key like `PROJ-123`, or a no-ticket key like `nt-export-csv`: lowercase `nt-` plus a slug, with no Jira issue even when the slug mentions one.
1. `gh` infers the repo from cwd, so run it from each repo's worktree or pass `-R <org>/<repo>` with `--branch <prefix><KEY>`.
1. Fix failures in that repo's worktree and commit them as `/ticket:commit <KEY>` does; its ticket check run checks the fix against that repo's rules.
1. Push fixes from the worktree as follow-up commits named `<KEY>: <fix summary>`, or `[No ticket] <fix summary>` for an `nt-` key (see `/ticket:commit`). Never amend or force push to keep the single commit without approval.
1. If a fix changes runtime behaviour, redeploy to the ticket's QA env (on the dev env, take its lock first and release it afterwards; the sandbox needs none) and rerun the affected acceptance criteria, as `/ticket:ticket` describes. Then update each affected PR's Evidence line and QA table to that build (`gh pr view --json body`, then `gh pr edit --body-file`).

## Steps
1. Find the PR for the current branch using `gh pr view`.
1. List ALL workflow runs for the branch using `gh run list --branch <branch>` (no `--workflow` filter). There may be multiple workflows (e.g. `ci`, `PR Validation`).
1. Watch each in-progress or queued run in the background with `gh run watch <run-id> --exit-status` and `run_in_background`, so one slow workflow doesn't block the rest. For a ticket, watch every PR's runs at once.
1. Once all runs complete, check each for failures. Report the final status of every workflow, in every repo for a ticket.
1. If all runs pass, report success and stop.
1. If any run fails, inspect the failing step logs with `gh run view <run-id> --log-failed`.

## Fixing failures
1. Determine if the failure is related to our code changes or is expected.
1. Expected failures are not code fixes: report them and stop.
  1. Infrastructure: DNS timeouts, disk space, runner issues.
  1. A dependent repo failing on a change to a repo it pins (a shared module) that isn't tagged or released yet.
1. For simple code fixes (lint warnings, unused params, missing checks, type assertion errors, import ordering):
  1. Fix the issue locally.
  1. Commit following the `/ticket:commit` guidelines.
  1. Push.
  1. Resume watching until CI is green.
1. For non-trivial failures (test logic errors, flaky tests, significant refactors needed, unclear root cause):
  1. Present the failure details and options.
  1. Walk through the fix together — do not guess.
1. When in doubt, ask rather than auto-fixing.
