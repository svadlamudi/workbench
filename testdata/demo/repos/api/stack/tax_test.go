package main

import "testing"

func TestTax(t *testing.T) {
	for _, tc := range []struct {
		lines []Line
		want  int64
	}{
		{nil, 0},
		{[]Line{{Quantity: 2, UnitPrice: 1250, TaxRate: 2000}}, 500},
		{[]Line{{Quantity: 1, UnitPrice: 333, TaxRate: 750}, {Quantity: 1, UnitPrice: 333, TaxRate: 750}}, 50},
	} {
		if got := tax(tc.lines); got != tc.want {
			t.Errorf("tax(%v) = %d, want %d", tc.lines, got, tc.want)
		}
	}
}
