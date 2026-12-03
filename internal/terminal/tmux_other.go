//go:build !darwin && !linux

package terminal

// TmuxServerAnswers answers that no server does: the terminals, and so their tmux server, run on
// macOS and Linux alone.
func TmuxServerAnswers(string) (bool, error) { return false, nil }

// FindTmux finds none, for the same reason: the board then runs a bare tmux.
func FindTmux() string { return "" }
