package main

import (
	"encoding/csv"
	"fmt"
	"net/http"
	"time"
)

// exportColumns are the columns of an export, in order.
var exportColumns = []string{"Number", "Customer", "Issued", "Due", "Amount", "Currency", "Status"}

// handleExport is GET /api/invoices/export.csv?status=&from=&to=: the invoices the list's filter
// matches, newest first, a row each, written as they are read. A period without invoices gives the
// header row alone.
func (s *store) handleExport(w http.ResponseWriter, r *http.Request) {
	f, err := parseFilter(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", exportName(f)))
	cw := csv.NewWriter(w)
	_ = cw.Write(exportColumns)
	for _, inv := range s.list(f) {
		_ = cw.Write([]string{inv.Number, inv.Customer, inv.Issued.Format(time.DateOnly), inv.Due.Format(time.DateOnly),
			amount(inv.Total), inv.Currency, inv.Status})
	}
	cw.Flush()
}

// exportName names an export after its period, invoices-2026-09-01-2026-09-30.csv, an open end as
// "start" or "today", or invoices.csv for every invoice.
func exportName(f filter) string {
	if f.From.IsZero() && f.To.IsZero() {
		return "invoices.csv"
	}
	from, to := "start", "today"
	if !f.From.IsZero() {
		from = f.From.Format(time.DateOnly)
	}
	if !f.To.IsZero() {
		to = f.To.Format(time.DateOnly)
	}
	return "invoices-" + from + "-" + to + ".csv"
}

// amount writes cents as a decimal with two places: 125000 as 1250.00.
func amount(cents int64) string {
	sign := ""
	if cents < 0 {
		sign, cents = "-", -cents
	}
	return fmt.Sprintf("%s%d.%02d", sign, cents/100, cents%100)
}
