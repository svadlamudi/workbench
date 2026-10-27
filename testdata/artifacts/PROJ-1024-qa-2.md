# PROJ-1024 QA 2

Run: 2 (after review round 1)  
Verdict: PASS  
Started: 2026-10-20 22:34 UTC  
Finished: 2026-10-20 22:41 UTC  
Worker: qa-agent; independent: wrote none of the code  

## Build and deploy

| Repo | Branch | Commit | Built with | Deployed to | At (UTC) |
|---|---|---|---|---|---|
| web | me/PROJ-1024 | aaaaaaaaa + uncommitted | make build | dev.example.test | 2026-10-20 22:33 |

Environment: dev, the demo account, Chrome, light theme  
Before evidence: dev on the nt-fix-invoice-export-wording web build, which leaves these screens as they were  

## Criteria

| ID | Criterion | Verdict | Evidence | Artifacts |
|---|---|---|---|---|
| R-01 | Billing summary card first, four facts, none editable | PASS | The card sits above Find Files and the Reports card, 4 rows, no inputs; Schedule moved out of the Reports card. | proj-1024_before_reports_overview.png, proj-1024_after_reports_overview.png |
| R-02 | Period reads from the account | PASS (simulated statuses) | "5 weeks" for the sample account; "-" until the account fetch returns, never "8 weeks"; Created, period 0 → "Not picked yet". | proj-1024_after_reports_overview_loading.png, proj-1024_after_reports_pre_setup.png |
| R-03 | Currency fixed value | PASS | "US dollar (USD)" on all 4 accounts. | proj-1024_after_reports_overview.png |
| R-04 | Tax never "None" before the first invoice; same on CSV export screen | PASS (CSV by unit test) | "Waiting for the first invoice" before an invoice, "None" after one with no rate. | proj-1024_before_account_no_invoice.png, proj-1024_after_account_no_invoice.png, proj-1024_after_account_with_invoice.png |
| R-05 | Contact row stays in Settings | PASS | Settings looks as it does on main ("Contact — Managed by Acme"). | proj-1024_before_reports_settings_contact.png, proj-1024_after_reports_settings_contact.png |
| R-06 | No period editing | PASS | Nothing on the card takes input; ReportsSetupDialog alone sets the period. | |

## Testing notes

- Pre-setup statuses were simulated by rewriting the account detail response in the page (created, connected, disconnected and paused, with period 0 or 3); nothing was saved.
- The no-invoice account is a patched response, since every dev account already has an invoice.
- No CSV export is on dev: CsvExportSection is covered by its unit test only.

## Findings

None.

## Artifacts

- `~/captures/proj-1024_before_reports_overview.png`
- `~/captures/proj-1024_after_reports_overview.png`
- `~/captures/proj-1024_after_reports_overview_loading.png` (period "-" until the account fetch returns)
- `~/captures/proj-1024_after_reports_pre_setup.png` (Created, period 0 → "Not picked yet")
- `~/captures/proj-1024_before_account_no_invoice.png` (simulated no invoice: "none")
- `~/captures/proj-1024_after_account_no_invoice.png`
- `~/captures/proj-1024_after_account_with_invoice.png` (no tax rate: "None")
- `~/captures/proj-1024_before_reports_settings_contact.png`
- `~/captures/proj-1024_after_reports_settings_contact.png`
