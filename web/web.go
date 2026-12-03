// Package web holds Workbench's front end, which the server serves and whose tables the Go side
// reads too (translit.json).
package web

import "embed"

// FS is the front end's files, at their paths under web/.
//
//go:embed *.css *.js *.html *.json *.svg vendor
var FS embed.FS
