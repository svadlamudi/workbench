// Command api serves Acme Billing's invoices to the web app.
package main

import (
	"log"
	"net/http"
)

func main() {
	s := newStore(sampleInvoices())
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/invoices", s.handleList)
	mux.HandleFunc("GET /api/invoices/export.csv", s.handleExport)
	log.Fatal(http.ListenAndServe("127.0.0.1:8080", mux))
}
