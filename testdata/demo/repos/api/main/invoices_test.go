package main

import (
	"net/http/httptest"
	"testing"
)

func TestListFilters(t *testing.T) {
	s := newStore(sampleInvoices())
	for _, tc := range []struct {
		query string
		want  int
	}{
		{"", 6},
		{"?status=open", 3},
		{"?from=2026-09-10&to=2026-09-25", 2},
		{"?from=2027-10-01&to=2027-10-31", 0},
	} {
		f, err := parseFilter(httptest.NewRequest("GET", "/api/invoices"+tc.query, nil))
		if err != nil {
			t.Fatal(err)
		}
		if got := len(s.list(f)); got != tc.want {
			t.Errorf("%q: %d invoices, want %d", tc.query, got, tc.want)
		}
	}
}

func TestListNewestFirst(t *testing.T) {
	got := newStore(sampleInvoices()).list(filter{})
	if got[0].Number != "INV-2041" || got[len(got)-1].Number != "INV-2036" {
		t.Errorf("order %s … %s, want INV-2041 … INV-2036", got[0].Number, got[len(got)-1].Number)
	}
}
