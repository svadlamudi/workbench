//go:build !darwin && !linux

package main

// tmuxServerAnswers answers that no server does: the terminals, and so their tmux server, run on
// macOS and Linux alone.
func tmuxServerAnswers(string) (bool, error) { return false, nil }

// findTmux finds none, for the same reason: the board then runs a bare tmux.
func findTmux() string { return "" }
