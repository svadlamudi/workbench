# PROJ-12 QA 1

Run: 1  
Verdict: PASS  
Started: 2026-10-23 14:02 UTC  
Finished: 2026-10-23 14:31 UTC  
Worker: qa-agent; independent: wrote none of the code  

## Build and deploy

| Repo | Branch | Commit | Built with | Deployed to | At (UTC) |
|---|---|---|---|---|---|
| api | me/PROJ-12 | aaaaaaaaa + uncommitted | make build | dev.example.test | 2026-10-23 13:58 |
| web | me/PROJ-12 | bbbbbbbbb + uncommitted | make build | dev.example.test | 2026-10-23 13:58 |

Environment: dev, the demo account, Chrome, light theme  
Before evidence: dev on main, before the deploy  

## Criteria

| ID | Criterion | Verdict | Evidence | Artifacts |
|---|---|---|---|---|
| R-01 | Export CSV in the invoices page's filter bar | PASS | The button sits at the end of the bar, after Apply; the list and its filters are unchanged. | proj-12_before_invoices_overview.png, proj-12_after_invoices_overview.png |
| R-02 | The file holds the invoices the filters show, newest first | PASS | September on the demo account: 6 rows, the list's 6 in its order. | proj-12_after_invoices_overview.png |
| R-03 | A row per invoice, the seven columns of the plan | PASS | Header Number, Customer, Issued, Due, Amount, Currency, Status; amounts with two decimals; "Fern & Finch Florists" kept whole. | |
| R-04 | A period without invoices | PASS | October 2027: the list is empty and the button disabled, its tooltip saying why. | proj-12_after_invoices_empty.png |

## Testing notes

- The file opened in a spreadsheet and in a text editor: UTF-8, the header and six rows, the dates read as dates.
- `export_test.go` and `ExportButton.test.tsx` pass.

## Findings

None.

## Artifacts

- `~/code/spaces/PROJ-12/ticket-docs/qa/proj-12_before_invoices_overview.png`
- `~/code/spaces/PROJ-12/ticket-docs/qa/proj-12_after_invoices_overview.png`
- `~/code/spaces/PROJ-12/ticket-docs/qa/proj-12_after_invoices_empty.png` (the button disabled, its tooltip shown)
