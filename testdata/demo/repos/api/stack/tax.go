package main

// Line is a line of an invoice: what was sold, how many, its unit price in cents of the invoice's
// currency, and its tax rate in basis points (2000 is 20%).
type Line struct {
	Description string `json:"description"`
	Quantity    int64  `json:"quantity"`
	UnitPrice   int64  `json:"unitPrice"`
	TaxRate     int64  `json:"taxRate"`
}

// Tax is the line's tax in cents, rounded half up.
func (l Line) Tax() int64 {
	return (l.Quantity*l.UnitPrice*l.TaxRate + 5000) / 10000
}

// tax is an invoice's tax: its lines' taxes, each rounded on its own.
func tax(lines []Line) int64 {
	var sum int64
	for _, l := range lines {
		sum += l.Tax()
	}
	return sum
}
