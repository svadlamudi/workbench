package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"time"
)

// Invoice is an invoice of an account, its total in cents of its currency.
type Invoice struct {
	Number   string    `json:"number"`
	Customer string    `json:"customer"`
	Issued   time.Time `json:"issued"`
	Due      time.Time `json:"due"`
	Total    int64     `json:"total"`
	Currency string    `json:"currency"`
	Status   string    `json:"status"` // draft, open, paid or void
}

// filter is what the invoices page asks for: a status, or every one, and a period of issue dates,
// both ends included.
type filter struct {
	Status   string
	From, To time.Time
}

// parseFilter reads a filter from a request's query: status, and from and to as dates.
func parseFilter(r *http.Request) (filter, error) {
	f := filter{Status: r.FormValue("status")}
	var err error
	if v := r.FormValue("from"); v != "" {
		if f.From, err = time.Parse(time.DateOnly, v); err != nil {
			return f, fmt.Errorf("bad from %q: a date such as 2026-09-01", v)
		}
	}
	if v := r.FormValue("to"); v != "" {
		if f.To, err = time.Parse(time.DateOnly, v); err != nil {
			return f, fmt.Errorf("bad to %q: a date such as 2026-09-30", v)
		}
	}
	return f, nil
}

func (f filter) matches(inv Invoice) bool {
	day := inv.Issued.Truncate(24 * time.Hour)
	return (f.Status == "" || f.Status == inv.Status) &&
		(f.From.IsZero() || !day.Before(f.From)) &&
		(f.To.IsZero() || !day.After(f.To))
}

// store holds the invoices, newest first.
type store struct {
	invoices []Invoice
}

func newStore(invoices []Invoice) *store {
	s := &store{invoices: slices.Clone(invoices)}
	slices.SortFunc(s.invoices, func(a, b Invoice) int { return b.Issued.Compare(a.Issued) })
	return s
}

// list is the invoices f matches, newest first.
func (s *store) list(f filter) []Invoice {
	var out []Invoice
	for _, inv := range s.invoices {
		if f.matches(inv) {
			out = append(out, inv)
		}
	}
	return out
}

// handleList is GET /api/invoices?status=&from=&to=: the invoices the filter matches, as JSON.
func (s *store) handleList(w http.ResponseWriter, r *http.Request) {
	f, err := parseFilter(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(s.list(f))
}
