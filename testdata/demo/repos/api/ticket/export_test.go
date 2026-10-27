package main

import (
	"encoding/csv"
	"net/http/httptest"
	"testing"
)

func export(t *testing.T, s *store, query string) (name string, rows [][]string) {
	t.Helper()
	w := httptest.NewRecorder()
	s.handleExport(w, httptest.NewRequest("GET", "/api/invoices/export.csv"+query, nil))
	if w.Code != 200 {
		t.Fatalf("%q: status %d: %s", query, w.Code, w.Body)
	}
	rows, err := csv.NewReader(w.Body).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	return w.Header().Get("Content-Disposition"), rows
}

func TestExport(t *testing.T) {
	name, rows := export(t, newStore(sampleInvoices()), "?from=2026-09-01&to=2026-09-30")
	if want := `attachment; filename="invoices-2026-09-01-2026-09-30.csv"`; name != want {
		t.Errorf("Content-Disposition %s, want %s", name, want)
	}
	if len(rows) != 7 || rows[0][0] != "Number" || rows[1][0] != "INV-2041" || rows[1][4] != "1250.00" {
		t.Errorf("rows %q", rows)
	}
}

func TestExportEmptyPeriod(t *testing.T) {
	if _, rows := export(t, newStore(sampleInvoices()), "?from=2027-10-01&to=2027-10-31"); len(rows) != 1 {
		t.Errorf("rows %q, want the header alone", rows)
	}
}

func TestExportQuotes(t *testing.T) {
	s := newStore([]Invoice{{Number: "INV-1", Customer: `Fern, Finch & "Co"`, Currency: "USD", Status: "open"}})
	if _, rows := export(t, s, ""); rows[1][1] != `Fern, Finch & "Co"` {
		t.Errorf("customer %q", rows[1][1])
	}
}
