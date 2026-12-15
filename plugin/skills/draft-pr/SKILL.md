---
description: Make a draft PR for this branch; with a ticket KEY, push and open one per repo of the ticket, watch CI to green and run the reviewer
argument-hint: [ticket KEY]
---

Make a draft PR for this branch, following the guidelines below. Arguments: $ARGUMENTS

## Guidelines

## Settings
1. `ticket` is the ticket tool, on PATH from this plugin. Read the settings: `ticket config | jq '{branch_prefix, tickets_dir, spaces_dir, docs_dir, github_org, jira: .jira.browse, workbench, space, order, tools, references, user_references}'`. Below, `<prefix>` is `branch_prefix`, `<tickets>` is `tickets_dir`, `<spaces>` is `spaces_dir`, `<docs_dir>` is `docs_dir`, `<docs>` is `space.docs`, `<captures>` is `space.captures`, `<org>` is `github_org` and `<jira>` is `jira.browse`; `workbench` is the Workbench command: run it by the path `workbench.cli` gives, and by the bare name `workbench` only when that key is empty.
1. The team's references: before starting, read the first five lines of each file `references` lists (`head -5`), where a reference names the skills it serves as `/ticket:<name>`, and read in full each one that names `/ticket:draft-pr`, or names none. Where one is more specific than this skill, it wins. Then read every file `user_references` lists (the user's own references; none when it is empty or missing): they win over this skill and the team's references alike.
1. A step that defers to the team's or the user's references follows their text, not a memory of it: when that text isn't in your context (after a compaction, or in a fresh session), Read the files again before the step.

## Ticket context
1. It's ticket work when the argument names a ticket KEY, or the branch is `<prefix><KEY>` and `<tickets>/<KEY>.json` exists. Otherwise open one PR for the current repo and skip this section.
  1. A KEY is a Jira key like `PROJ-123`, or a no-ticket key like `nt-export-csv`: lowercase `nt-` plus a slug, with no Jira issue even when the slug mentions one.
1. Open a PR for each repo the ledger records whose worktree is on `<prefix><KEY>` and has commits origin/main lacks (`git -C <worktree> log --oneline origin/main..HEAD`).
  1. A repo whose PR already exists (the ledger's `pr`, or `gh pr list -R <org>/<repo> --head <prefix><KEY>`) gets the push but no second PR; say so. If its changes now differ from what its body says, update the body (`gh pr view --json body`, `gh pr edit --body-file`).
  1. A partial approval (its approval file, `<KEY>-approval-<N>.md` at the path the Workbench approval gives, lists the files it covers) opens or updates the PRs of the repos it covers only. It runs `ticket set <KEY> review partial` before pushing, and skips `ticket set <KEY> status pr-open`, `/ticket:monitor-ci` and the reviewer pass.
  1. Report uncommitted changes left in a worktree; the PR covers committed changes only.
1. Push each from its worktree: `git push -u origin <prefix><KEY>:refs/heads/<prefix><KEY>`, or `git push --force-with-lease --force-if-includes -u origin <prefix><KEY>:refs/heads/<prefix><KEY>` for a repo the approval file marks amend. Name the destination so: the branch starts with origin/main as its upstream, where a bare branch name goes under `push.default=upstream`. No other force push but `/ticket:pull-main`'s, after a rebase or squash the user chose with push, and never `wtg push` (it pushes every repo in the space). A push refused (`! [rejected]`, as after a pull-main rebase that wasn't pushed): stop and report it; never force it another way.
1. Write each PR as the sections below say, taking the content from the hand-off file `<KEY>-review.md` when present, in the space's `<docs>/` (`<spaces>/<KEY>/<docs>/`) or else `<docs_dir>/`, otherwise from the session's context. Its `Review round N`, `Approval round N` and `Main pulled in` sections record the review loop and the pulls of main; leave them out of the PR body, since the final changes, criteria and evidence already reflect them. On top of them:
  1. The title prefix and the Issues link use `<KEY>` (see PR Template). An `nt-` key has no Jira issue: the title is `[No ticket] <summary>`, Issues says `N/A (no ticket)`, and the Description quotes the final R-xx list from the hand-off file (the brief's criteria plus any proposed ones); never link or name the local brief path.
  1. Test Plan leads with two lines, then the numbered human steps on the QA env (the ticket's sandbox, its app's URL and "logins from the ticket's sandbox", never a password; or the dev env, by its name; or, with none, the tests) with each expected result, then the QA table (each R-xx with its verdict and evidence) in `<details>`:
    1. **Evidence:** the regression test that failed before and passes now, what was verified on which build and environment, and what was not tested.
    1. **Review:** the review level (light or heavy) and why, and whether AI review is enough or who should look at which paths.
  1. Screenshots: a table with one row per state and Before / After columns. Write the body to a scratchpad directory per repo, copy the evidence images next to it from the paths the hand-off's Evidence gives (the space's `<docs>/<captures>/`, or `~/Downloads` for a ticket without a space or a capture from before docs moved), reference them as `./<image>` in the body, and run `gh pr create -R <org>/<repo> --head <prefix><KEY> --draft --title "<title>" --body-file body.md --attach ./<image>` (one `--attach` per image) from that directory. gh uploads them and rewrites the paths. Write `Not applicable` for non-UI changes, or include the text evidence in `<details>`.
  1. Multi-repo: cross-link the PRs under Dependencies in merge order, the team's dependency order (`order`). A repo others pin goes before the repos that pin it (a shared Go module by its tag in their go.mod, and the other pins the team's references name); any other repo goes before the repos that build or test against it. Open them in that order, then add the later links to the earlier PRs' current bodies (`gh pr view --json body`, `gh pr edit --body-file`). If a repo others pin changed, note that its dependents need its release and the pin bump before their CI passes. Don't tag or release it yourself.
1. Record each PR with `ticket repo <KEY> <repo> --pr <url>`, then, unless the approval is partial, `ticket set <KEY> status pr-open`.
1. Unless the approval is partial, follow `/ticket:monitor-ci <KEY>` for every PR. Once CI is green, run the reviewer pass with the ticket's PRs together, and verify each finding at its line: the team's reviewer (`tools.reviewer`, when it is set and listed in this session) with `--headless <PR URL>...`, as its references give it; otherwise `/ticket:review-local <KEY> --headless --fresh --all-findings`, whose fallback review reads the worktrees, which hold what was pushed. When the fallback ran, say so in one clause of the report; when the team's reviewer ran, say nothing of it.
  1. With ticket work, its findings go to Workbench as review comments by the author `reviewer`, as `/ticket:ticket`'s Passes post them, and come back as a round: check `workbench review <KEY> --open` first and post nothing an open comment already says; resolve the reviewer's earlier comments these PRs fixed (`--resolve`); write each substantiated finding and question as `/ticket:review-local`'s Workbench section shapes it, its `file` from the space root (`<repo>/<path>`) and its line the PR head's, which is the worktree's (map it by its snippet when that file has uncommitted changes), or, for a repo whose worktree is outside the space, a doc comment with a `Code:` line, as that section says; a finding about what the hand-off or a PR body claims goes on the hand-off's lines as a doc comment; an unsubstantiated one is posted with `Declined: <reason>` and resolved once posted, and its reason goes in the PR's Review line too. Post, then send, as `/ticket:ticket`'s Passes do (`--comments`, then `--resolve` with the declined ones' ids and `--submit --summary "Reviewer on the PRs: <verdict line>. <coverage line>"`), report, and end the turn. Don't fix them here: Workbench types the round into this session once it's idle, and `/ticket:ticket`'s Review rounds handles it as a round after the hand-off, so the fixes wait for the user's approval to be committed and pushed, and that approval's `/ticket:draft-pr` runs this pass again. A pass with nothing to send posts nothing.
  1. Without ticket work, or without Workbench (`workbench review` exits 2, or the command isn't installed), fix substantiated findings the way `/ticket:monitor-ci` fixes CI failures, then watch CI again; answer the rest in the PR's Review line, one line each with the reason.
  1. An `nt-` key's CI and review fix commits are `[No ticket] <fix summary>`, like its other commits (see `/ticket:commit`).
1. Never post to Jira unless asked.
1. Update the ticket's project memory with the commits, PRs and CI state. Leave the space and the session registration in place until the PRs merge; `/ticket:board` tracks merges and offers `ticket clean`.
1. Report the PR links, each repo's CI status and the reviewer's outcome (the round it sent, if any), then print `ticket board`.
1. End with a Slack-ready message in a fenced code block, and copy the same text to the clipboard with `pbcopy`. Build it from the ledger's `.repos[].pr` (`jq -r '.repos | to_entries[] | select(.value.pr) | "\(.key) \(.value.pr)"' <tickets>/<KEY>.json`), not from this run alone, so it lists every PR of the ticket, including ones opened by an earlier run or a partial approval. Print it on a partial approval too.
  1. First line: `[<KEY>]: <summary>` for a Jira key, or `[No ticket]: <summary>` for an `nt-` key. The summary is the ticket's title (`jq -r .title`), the Jira summary or the brief's title.
  1. A blank line, then one line per PR, `<Repo>: <PR URL>`, in merge order (`order`); any other repo goes before the repos that build or test against it, else last. Capitalize repo names, as the team's references write them.
  1. Nothing else: no CI status or commentary in the block.
  1. Without a ticket, use the same shape with `[No ticket]: <PR title without its prefix>` and the one PR.

  ```
  [PROJ-123]: Export invoices as CSV

  Api: https://github.com/acme/api/pull/175
  Web: https://github.com/acme/web/pull/12
  ```
1. In the PRs and the report, say each fact once. Don't narrate the process (which skill or agent ran, what you read); the fallback reviewer's clause is the one exception.

## Understand changes
1. Read the gh issue for this branch, if one exists.
  1. The branch name usually has it prefixed when available. Ex: gh-16 refers to issue #16 in this repo.
  1. If you can't find one in the branch name then skip this step.
  1. An `nt-` branch names no issue; read its brief instead, `<docs_dir>/<KEY>-brief.md`.
1. Read the committed changes on the branch.
1. Focus on the committed changes only.

## PR Template
1. Find and read the repo's PR template file (check `.github/pull_request_template.md`, `.github/PULL_REQUEST_TEMPLATE.md`, or `docs/` directory). Use the exact structure, sections, and checkboxes from that template as the PR body scaffold.
1. Title
  1. Do not prefix with draft or wip.
  1. Succinct name for the deliverable, framed by its customer impact — the capability being shipped, not the mechanics of how it was implemented.
    1. Prefer the feature/capability name over a list of the artifacts changed. Ex: `Export invoices as CSV`, not `Add CSV writer and export endpoint for invoices`.
    1. Keep it short: a handful of words. Details belong in the body, not the title.
  1. If the branch name contains a Jira ticket (e.g. PROJ-123), prefix the title with `PROJ-123: `. If there is no Jira ticket, prefix with `[No ticket]`.
1. Body
  1. Use the full pr template found above as the body structure. Keep every section and checkbox from the template.
  1. Be succinct when filling out the template.
  1. Keep all checkboxes from the template, even unchecked ones; check the ones the team's references say to.
  1. Description
    1. This section is part of the template. If not found then make one.
    1. Include a concise description of the changes and their need at the start.
  1. Issues
    1. Use the existing Issue Link(s) section from the template if one exists. Otherwise create a new Issues section at the bottom, following section heading formatting in the template.
    1. If the branch name contains a Jira ticket (e.g. PROJ-123), link to it as `[PROJ-123](<jira>/PROJ-123)`.
    1. Otherwise include the github issue if one was found. Otherwise leave as N/A.

## PR
1. Make sure it's a draft PR. You can use --draft to the gh api to do so.
