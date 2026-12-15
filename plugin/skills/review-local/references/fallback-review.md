# The fallback review

What `/ticket:review-local` runs when the team names no reviewer (`tools.reviewer` empty, or not listed in this
session). It reviews the snapshot as Local mode says: the diffs are the change, the working tree the head, nothing
but read-only git and file reads. It is weaker than a team's own reviewer with its personas and house rules; it
says so on its coverage line (`reviewed by the fallback review`).

## Principles
1. **Blind means independent discovery.** With `--blind`, form and record findings before seeing any plan, QA
   verdict, builder rationale or earlier review conclusion. The requirements and the user's comments stay in scope.
1. **Evidence or silence.** A finding names the line, what the code does there, what goes wrong and for whom, and
   an anchor that makes it checkable: the precedent `path:line` it diverges from, the repo rule it breaks, the
   acceptance criterion it misses, or the caller `path:line` that breaks. No anchor, no finding.
1. **Decision-changing first.** Report what would change the merge decision, the code or user-visible behaviour.
   Drop speculative cases that change nothing; ask a question when unsure whether something is a defect.
1. **Rules.** Each repo's `CLAUDE.md`, `AGENTS.md`, `.claude/CLAUDE.md` and `.claude/rules/*.md` whose globs match
   the changed files (a rule file without frontmatter always applies), and the code rules of the team config
   (`ticket config review.code_rules`). One repo's rules never apply to another.
1. **No shell.** The agents read with Read, Grep and Glob, and `git -C <repo> show <base>:<path>` for an old
   version. They never build, test, check out or write.

## Checklists
Apply a checklist until it stops producing decision-relevant material; don't run one to prove it clean. Name the
checklists applied on the coverage line.

### engineer
1. Correctness: each changed function against its callers and callees; the error, empty, nil and boundary paths;
   off-by-one, ordering, retries and idempotency; concurrency (shared state, locks, goroutines or async work that
   outlives its request).
1. Requirements: trace each acceptance criterion to the code that meets it; say which have none.
1. Contracts: a changed signature, schema, API shape, config key or default, and every caller or consumer of it.
1. Tests: the regression test fails without the change and passes with it; assertions check behaviour, not
   implementation; no sleeps or timing; the edge cases above have a test.
1. Reuse and idiom: an existing helper it duplicates; the surrounding file's naming, constants and patterns; the
   repo's rules.

### security
1. Authentication and authorization on every new or changed entry point; privilege checks on the server, never
   only in the client.
1. Isolation: a query or cache scoped to the caller's account or organization; no data of one customer reachable
   by another.
1. Input: validation at the boundary; injection (SQL, shell, path, template, header); unbounded sizes.
1. Data handling: secrets, tokens and personal data out of logs, errors, URLs and responses; secrets out of code.
1. New dependencies, endpoints, ports or permissions: what each opens.

### product
1. What a user sees and does: copy, defaults, empty and error states, the flow from start to finish, accessibility.
1. A behaviour change the requirements didn't ask for; an external contract (an API, an export, a webhook) that
   changes for its consumers.

### support
1. Diagnosability: logs with the context to find the case (ids, not personal data), errors a user or operator can
   act on, metrics on the new path.
1. Silent changes: behaviour support relies on that changes without a trace.

### architect
1. Right problem, right layer, simplest shape; a concept duplicated; coupling that will hurt.
1. The design assessment: a verdict, the cost accepted, at most one credible alternative. Empty when the change
   has no structural content.

## Specialists
The inline pass and `--escalate` add the specialists the diff clearly warrants: security when it touches an entry
point, a permission, a query's scoping or input parsing (always in the inline pass); product when it changes what a
user sees; support when it changes logging, errors or an operational path; architect when it adds a component, a
layer or a contract. `--full` runs all five.

## Merge, verify, bucket
1. Merge the personas' findings, dedupe (one issue, one finding, the clearest anchor), and verify each at its line
   in the working tree. Drop what doesn't survive.
1. Bucket each: **Blocking** (a defect that must change before merge: wrong behaviour, a broken contract, a
   security hole, a criterion unmet, a missing regression test for the bug fixed), **Disagreement** (a better way
   that matters, by a precedent or a rule), **Nit** (polish, only with `--nits`).
1. Budget: at most five findings, at most two Disagreements, Blockers first, and at most three questions; without
   `--all-findings` say how many were held back. `--all-findings` keeps every verified finding.
1. Verdict: `request_changes` while any Blocker survives; else `approve`, or `approve_with_nits` when `--nits`
   was asked and nits remain.

## Headless JSON
With `--headless`, the final message is exactly one JSON object, no prose before or after it, no code fence:
- `reviewer`: `"fallback"`.
- `summary`: one short paragraph on the change as a whole.
- `verdict`: `approve`, `approve_with_nits` or `request_changes`.
- `design_assessment`: the architect's assessment, or `""`.
- `perspectives`: `[{"persona", "text"}]`, only those that earn their place.
- `open_questions`: `[{"persona", "text"}]`, deduped.
- `coverage_omissions`: what was skimmed or skipped and why (and, from Local mode, a moved fingerprint); `[]` when
  the risk-scaled coverage was complete.
- `prs`: `[{"repo", "number": 0, "worktree", "summary"}]`, one per target repo.
- `findings`: `[{"repo", "number": 0, "worktree", "file", "line", "end", "snippet", "bucket", "persona", "anchor",
  "what", "why", "fix", "github_comment"}]`: `file` repo-relative, `line` 1-based in the working-tree file,
  `snippet` the smallest anchoring lines quoted verbatim, `bucket` `Blocking`, `Disagreement` or `Nit`.
  `github_comment` is the finding as a short comment in plain words: a Blocker states the mechanism and its
  consequence, a Disagreement asks a question, a Nit is `nit: <fix>`; no labels, no praise.
