//go:build darwin || linux

package testkit

// StandInEndCases are the ticket tool's lock commands for standInEnd, which say what they did.
const StandInEndCases = `lock|queue) echo "dev: $*" ;;
*) echo "ticket: unknown command $1" >&2; exit 1 ;;`
