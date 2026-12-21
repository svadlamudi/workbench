package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"testing"
)

// main calls hangup.Keep before anything else, so nothing Workbench starts inherits an ignored
// SIGHUP: started under nohup, its terminals would otherwise be SIGKILLed on close, not hung up.
func TestMainKeepsHangupsFirst(t *testing.T) {
	f, err := parser.ParseFile(token.NewFileSet(), "main.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	first := ""
	for _, d := range f.Decls {
		fn, ok := d.(*ast.FuncDecl)
		if !ok || fn.Name.Name != "main" || fn.Recv != nil || len(fn.Body.List) == 0 {
			continue
		}
		if call, ok := fn.Body.List[0].(*ast.ExprStmt); ok {
			if c, ok := call.X.(*ast.CallExpr); ok {
				if sel, ok := c.Fun.(*ast.SelectorExpr); ok {
					if pkg, ok := sel.X.(*ast.Ident); ok {
						first = pkg.Name + "." + sel.Sel.Name
					}
				}
			}
		}
	}
	if first != "hangup.Keep" {
		t.Errorf("main's first statement calls %q, want hangup.Keep", first)
	}
}
