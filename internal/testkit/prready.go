//go:build darwin || linux

package testkit

// PRReadyWorker is the PR T-8's ledger entry records (NewReadyEnv), which its space's PRs tab lists,
// of a repo Workbench knows; the GitHub write env's stand-in plays gh pr ready (NewGitHubWriteEnv).
const PRReadyWorker = "https://github.com/example/worker/pull/8"
