package main

import "time"

// sampleInvoices are the demo account's invoices.
func sampleInvoices() []Invoice {
	day := func(s string) time.Time {
		t, _ := time.Parse(time.DateOnly, s)
		return t
	}
	return []Invoice{
		{Number: "INV-2036", Customer: "Kestrel Bikes", Issued: day("2026-09-02"), Due: day("2026-10-02"), Total: 48000, Currency: "USD", Status: "paid"},
		{Number: "INV-2037", Customer: "Lumen Studio", Issued: day("2026-09-05"), Due: day("2026-10-05"), Total: 215000, Currency: "USD", Status: "paid"},
		{Number: "INV-2038", Customer: "Orchard Lane Cafe", Issued: day("2026-09-09"), Due: day("2026-10-09"), Total: 31250, Currency: "USD", Status: "open"},
		{Number: "INV-2039", Customer: "Fern & Finch Florists", Issued: day("2026-09-14"), Due: day("2026-10-14"), Total: 76040, Currency: "EUR", Status: "open"},
		{Number: "INV-2040", Customer: "Northgate Dental", Issued: day("2026-09-21"), Due: day("2026-10-21"), Total: 290000, Currency: "USD", Status: "paid"},
		{Number: "INV-2041", Customer: "Blue Harbor Bakery", Issued: day("2026-09-28"), Due: day("2026-10-28"), Total: 125000, Currency: "USD", Status: "open"},
	}
}
