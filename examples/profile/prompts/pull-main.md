Bring {key}'s branches up to date with origin/main, each repo as chosen: {choices}. Leave any repo not named alone. In each named repo's worktree under {space}:
1. Check that it is on the ticket's branch with no rebase, merge or cherry-pick in progress, then run `git fetch origin main`. Stash the uncommitted changes that belong to the work, never [[{local_files} or ]]anything under {docs}, and bring them back at the end, still uncommitted.
2. rebase: `git rebase origin/main`. squash: rebase, then squash the branch's commits into one with the first one's message. merge: `git merge origin/main`. update, for a branch with no commits of its own: `git merge --ff-only origin/main`. skip: nothing.
3. At a conflict you cannot resolve with confidence, put the repo back as it was and say what decision it needs.
4. With ,push: push once done, with --force-with-lease --force-if-includes after a rebase or squash. Never push a repo without ,push, and stop at a refused push.
Then[[ record each head you rebased, squashed or merged with `{ticket_cli} repo {key} <repo> --commit <sha>`, and]] report per repo what moved, each conflict, and the push.
