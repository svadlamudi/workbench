# Review feedback, round 3 — PROJ-1024

Workspace: `/Users/me/code/spaces/PROJ-1024`; the paths below are relative to it.

Close. The card's place first.

## Comments on the plan

These comments are on the plan, not on code. Each names the plan and the lines of the passage it is on, the headings the passage sits under, the plan's path, the words the reviewer selected when they selected some, and the passage. Revise the plan in place where a comment asks for a change, adding each change to its Revisions section, and change and QA the work the revision changes; a comment on the brief goes into the plan, or for an item without a plan file into the hand-off, the brief staying as written. Answer each comment by the plan's name and lines in the hand-off's Review round section, or in your report of the round while there is no hand-off.

### PROJ-1024-drawer-plan.md:31-33
_Under Approach › Where the card goes._
- Plan: `/Users/me/code/spaces/PROJ-1024/ticket-docs/PROJ-1024-drawer-plan.md`
- Selected: `above the Reports card`

```markdown
Render `BillingSummarySection` in `ReportsPage.tsx` above the Reports
card, as `ReportsSettingsSection` sits above Find Files
(`ReportsPage.tsx:212`).
```

Put it under the Reports card: the account's name should stay first.

## Comments

### web/src/reports/BillingSummarySection.tsx:40-40

```tsx
<Row label="Currency" value="US dollar (USD)" />
```

Read the currency from the account.

## Comments on screenshots and videos

These comments are on QA captures, not on lines of code. Each names the capture, the spot the reviewer marked in pixels from its top left, and an annotated copy, the whole capture with that spot drawn in pink: open the annotated copy with Read. Change the code each comment needs, capture that state's after evidence again under the same name on the redeployed build, and answer each comment by capture name in the hand-off's Review round section.

### proj-1024_after_reports_overview.png: box 18,839 to 643,908
_664×1504 PNG._
- Capture: `/Users/me/code/spaces/PROJ-1024/ticket-docs/qa/proj-1024_after_reports_overview.png`
- Annotated copy: `/Users/me/code/spaces/PROJ-1024/ticket-docs/attachments/2026-10-21/5d0e9a51c2f3a7b4e8d1c6f09a2b3c4d.png`

Use sentence case, "Billing summary".

## Comments on the QA reports and the hand-off

These comments are on the QA reports and the hand-off, not on code. Each names the document and the lines of the passage it is on, the headings the passage sits under, the document's path, the words the reviewer selected when they selected some, and the passage. Never edit a QA report: recheck what a comment doubts in this round's QA run, whose report answers each under Review comments. Correct the hand-off where a comment shows it wrong. Answer each comment by the document's name and lines in the hand-off's Review round section, or in your report of the round while there is no hand-off.

### PROJ-1024-qa-2.md:25-25
_Under Criteria › R-04. QA 3 is the latest run._
- QA report: `/Users/me/code/spaces/PROJ-1024/ticket-docs/PROJ-1024-qa-2.md`
- Selected: `CSV by unit test`

```markdown
| R-04 | Tax never "None" before the first invoice; same on CSV export screen | PASS (CSV by unit test) | "Waiting for the first invoice" before an invoice, "None" after one with no rate. | proj-1024_before_account_no_invoice.png, proj-1024_after_account_no_invoice.png, proj-1024_after_account_with_invoice.png |
```

A unit test isn't evidence of the screen. Can QA export a CSV on dev?

### PROJ-1024-review.md:39-39
_Under How to see it on dev. Still open from round 2._
- Hand-off: `/Users/me/code/spaces/PROJ-1024/ticket-docs/PROJ-1024-review.md`

```markdown
1. Open an account: a Billing Summary card shows above Find Files with four rows.
```

Which account? One without a period shows a dash.

## Outdated comments on the plan

The passages these comments were left on have changed since, or their plan is gone: each quotes the passage as the reviewer read it. Check whether each comment still applies.

### PROJ-1024-drawer-plan.md:12-12
_Under Requirements. Still open from round 2. The plan changed after this comment._
- Plan: `/Users/me/code/spaces/PROJ-1024/ticket-docs/PROJ-1024-drawer-plan.md`

```markdown
- R-03: Currency shows a fixed value.
```

Fixed for now, but say where it will come from.

### PROJ-1024-export-plan.md:5-5
_Still open from round 1. The plan is gone._
- Plan: `/Users/me/notes/docs/PROJ-1024-export-plan.md`

```markdown
Export the drawer's facts as CSV too.
```

Not in this ticket.

## Outdated comments on the QA reports and the hand-off

The passages these comments were left on have changed since, their document is gone, or a later QA run has reported since: each quotes the passage as the reviewer read it. Check whether each comment still applies; a later run's Review comments may answer it.

### PROJ-1024-qa-1.md:23-23
_Under Criteria › R-02. Still open from round 1. QA 3 ran after this comment was sent._
- QA report: `/Users/me/code/spaces/PROJ-1024/ticket-docs/PROJ-1024-qa-1.md`

```markdown
| R-02 | Period reads from the account | PASS (simulated statuses) | "5 weeks" for the sample account. | proj-1024_after_reports_overview_loading.png |
```

Simulated how?
