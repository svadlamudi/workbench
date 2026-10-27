# PROJ-12 plan

Status: approved at the gate  
Repos: api, web

## Goal

Accountants want a month of invoices in a spreadsheet without opening each one: who was billed,
how much, when it was due and whether it was paid. The invoices page gets an **Export CSV** button
that downloads those facts for the invoices its filters show, in the order it lists them.

## Steps

1. api: `GET /api/invoices/export.csv` takes the list's filters (`status`, `from`, `to`) and
   writes the matching invoices as CSV, newest first, through `encoding/csv`.
2. api: a row per invoice, with the columns below; amounts in the invoice's own currency.
3. web: an **Export CSV** button at the end of the filter bar of `InvoicesPage`, a link to the
   export with the filters applied; disabled, saying why, while the list is empty.
4. api: the file is named after the period, `invoices-2026-09-01-2026-09-30.csv`.

## The columns

| Column | From | Example |
|---|---|---|
| Number | `invoice.number` | INV-2041 |
| Customer | `invoice.customer` | Blue Harbor Bakery |
| Issued | `invoice.issued`, a date | 2026-09-28 |
| Due | `invoice.due`, a date | 2026-10-28 |
| Amount | `invoice.total`, two decimals | 1250.00 |
| Currency | `invoice.currency` | USD |
| Status | `invoice.status` | open |

## Risks

- A month of thousands of invoices: rows are written as they are read, so memory stays flat.
- Several currencies in one file: each row names its own, and nothing is converted.
- A period without invoices: the button is disabled and its tooltip says so; no file is offered.

## Testing

- api: `export_test.go` checks the header, a row per invoice, the filters, and commas and quotes
  in customer names.
- web: the button's link carries the filters, and the button is disabled for an empty list.
- QA on dev: export September on the demo account and open the file in a spreadsheet.

## Revisions

- Review round 1: a period without invoices disables the button rather than offering a file with
  the header alone (Steps 3, Risks); the file is named after the period (Steps 4).
