# PROJ-1024 — Show period, tax and currency on the reports overview

Jira: PROJ-1024 (Story)  
Space: `~/code/spaces/PROJ-1024` (web only), branch `me/PROJ-1024`

## Changes (web)

- `src/reports/BillingSummarySection.tsx` (new): a card listing the account's billing facts.
- `ReportsPage.tsx`: renders the card above the Reports card.

## Acceptance criteria

| ID | Verdict | Evidence |
|---|---|---|
| R-01 Billing summary card first, four facts, none editable | PASS | The card sits above Find Files and the Reports card, with 4 rows and no inputs. |
| R-02 Period reads from the account | PASS | "5 weeks" for a 5-week account; "-" until the account fetch returns, never "8 weeks". |
| R-03 Currency fixed value | PASS | "US dollar (USD)" on every account. |
| R-04 Tax never "None" before the first invoice; same on CSV export screen | PASS | A simulated no-invoice account shows "Waiting for the first invoice". |
| R-05 Contact row stays in Settings | PASS | Settings looks as it does on main. |
| R-06 No period editing | PASS | Nothing on the card takes input. |

## Evidence

The before captures are from main on dev, the after captures from this branch.
- Before:
  - `~/captures/proj-1024_before_reports_overview.png`
  - `~/captures/proj-1024_before_reports_settings_contact.png`
  - `~/captures/proj-1024_before_account_no_invoice.png` (simulated no invoice: "none")
- After:
  - `~/captures/proj-1024_after_reports_overview.png`
  - `~/captures/proj-1024_after_reports_overview_loading.png` (period "-" until the account fetch returns)
  - `~/captures/proj-1024_after_reports_pre_setup.png` (Created, period 0 → "Not picked yet")
  - `~/captures/proj-1024_after_reports_settings_contact.png`
  - `~/captures/proj-1024_after_account_no_invoice.png`
  - `~/captures/proj-1024_after_account_with_invoice.png` (no tax rate: "None")

## How to see it on dev

1. Open an account: a Billing Summary card shows above Find Files with four rows.

## Review level

**Light**: display only.

## Tests

- `BillingSummarySection.test.tsx`: renders each fact as plain text.

## Review round 1

| Comment | Action |
|---|---|
| `web/src/reports/labels.ts:131`: "Capitalize this label?" | **Changed.** QA on dev: "None" (`~/captures/proj-1024_after_account_with_invoice.png`). |
