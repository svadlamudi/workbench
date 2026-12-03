//go:build darwin || linux

package testkit

// StandInStackGH plays gh pr list: the PRs of --repo's --head are the file gh/<owner>_<repo>@<branch,
// / as _> in the env's root, none without it.
const StandInStackGH = `#!/bin/sh
dir=@DIR@ repo= head=
while [ $# -gt 0 ]; do
	case "$1" in
	--repo) repo=$2; shift ;;
	--head) head=$2; shift ;;
	esac
	shift
done
f="$dir/gh/$(printf '%s@%s' "$repo" "$head" | tr / _)"
if [ -f "$f" ]; then cat "$f"; else echo '[]'; fi
`
