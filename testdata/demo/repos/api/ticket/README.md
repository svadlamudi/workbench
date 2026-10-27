# api

Acme Billing's API: the invoices of an account, for the web app.

    go run .          # serves 127.0.0.1:8080
    go test ./...

| Route | Answers |
|---|---|
| `GET /api/invoices?status=&from=&to=` | the invoices issued in the period, newest first, as JSON |
| `GET /api/invoices/export.csv?status=&from=&to=` | the same invoices as CSV, a row each, named after the period |
