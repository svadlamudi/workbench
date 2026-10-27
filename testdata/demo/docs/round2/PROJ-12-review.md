# PROJ-12 — Export invoices as CSV

Jira: PROJ-12 (Story)  
Space: `~/code/spaces/PROJ-12` (api and web), branch `me/PROJ-12`

## Changes (api)

- `export.go` (new): `GET /api/invoices/export.csv`, the list's filters, a row per invoice.
- `main.go`: the route.

## Changes (web)

- `src/invoices/ExportButton.tsx` (new): Export CSV, a link to the export of the invoices listed; disabled, saying why, while the list is empty.
- `src/invoices/FilterBar.tsx`: the button at the end of the bar.
- `src/api.ts`: `exportUrl`.

## Acceptance criteria

| ID | Verdict | Evidence |
|---|---|---|
| R-01 Export CSV in the filter bar | PASS | At the end of the bar, after Apply. |
| R-02 The invoices the filters show, newest first | PASS | September on the demo account: the list's 6 invoices, in its order. |
| R-03 A row per invoice, seven columns | PASS | Header and rows as the plan's table. |
| R-04 A period without invoices | PASS | The button is disabled, its tooltip saying why. |

## Evidence

The before capture is from main on dev, the after captures from this branch.
- Before: `~/code/spaces/PROJ-12/ticket-docs/qa/proj-12_before_invoices_overview.png`
- After:
  - `~/code/spaces/PROJ-12/ticket-docs/qa/proj-12_after_invoices_overview.png`
  - `~/code/spaces/PROJ-12/ticket-docs/qa/proj-12_after_invoices_empty.png`

## How to see it on dev

1. Open Invoices on the demo account, set From and To to September 2026, and press Export CSV.

## Review level

**Light**: a new route and a new button; no page changes for those who don't use it.

## Tests

- `export_test.go`: the header, the rows, the filters, quotes in names.
- `ExportButton.test.tsx`: the link and the disabled button.

## Review round 1

| Comment | Action |
|---|---|
| Plan L8–10: "Name the support request that asked for this." | Answered: the accounts team asked for it for their month-end close. |
| Plan L14–15: "Newest first, or the order the list is sorted in?" | Answered: the list is newest first and has no other order. |
| Plan L37: "What does such an account see instead?" | **Changed** the plan: the button is disabled and says why (Risks, Steps 3). |
| `proj-12_after_invoices_overview.png`: "Make it a secondary button: Apply is the primary one." | Answered: it is secondary already; the capture shows its hover. |
| `api/export.go:25`: "The write errors go unchecked." | Answered: a failed write means the client went away; nothing is left to tell. |
| Hand-off L36: "Which demo account? There are two." | Answered: Demo; the other one has no invoices. |
| Hand-off L13 and L40: the ExportButton line and the review level | **Changed.** |
