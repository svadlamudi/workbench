//go:build darwin || linux

package testkit

import (
	"slices"
)

const WalkMainBase = "package main\n\nimport \"fmt\"\n\nfunc main() {\n\tfmt.Println(\"hello, world\")\n}\n"
const WalkMainNew = "package main\n\nimport \"fmt\"\n\n// greet says hello to name.\nfunc greet(name string) string {\n\treturn \"hello, \" + name\n}\n\n" +
	"func main() {\n\tfmt.Println(greet(\"world\"))\n\tfmt.Println(shout(\"bye\"))\n}\n"
const WalkUtil = "package main\n\nimport \"strings\"\n\n// shout upper-cases s and adds an exclamation mark.\nfunc shout(s string) string {\n\treturn strings.ToUpper(s) + \"!\"\n}\n"

// ArgAfter is the argument following flag.
func ArgAfter(args []string, flag string) string {
	if i := slices.Index(args, flag); i >= 0 && i+1 < len(args) {
		return args[i+1]
	}
	return ""
}
