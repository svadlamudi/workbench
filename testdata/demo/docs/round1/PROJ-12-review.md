# PROJ-12 — Export invoices as CSV

Jira: PROJ-12 (Story)  
Space: `~/code/spaces/PROJ-12` (api and web), branch `me/PROJ-12`

## Changes (api)

- `export.go` (new): `GET /api/invoices/export.csv`, the list's filters, a row per invoice.
- `main.go`: the route.

## Changes (web)

- `src/invoices/ExportButton.tsx` (new): a link to the export with the filters applied.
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

**Standard**: a new route and a new button.

## Tests

- `export_test.go`: the header, the rows, the filters, quotes in names.
- `ExportButton.test.tsx`: the link and the disabled button.
