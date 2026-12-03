//go:build darwin || linux

package testkit

// XtermAttachReplies are the frames the page sent right after attaching to a session, as a probe
// recorded them: its terminal's answers to the queries tmux sends an attaching client (DA1, DA2,
// XTVERSION, DECRQM of mode 2026, the foreground and background colours), then four focus-outs.
var XtermAttachReplies = []string{"\x1b[?1;2c", "\x1b[>0;276;0c", "\x1bP>|xterm.js(6.0.0)\x1b\\", "\x1b[?2026;2$y",
	"\x1b]10;rgb:eeee/ffff/ffff\x1b\\", "\x1b]11;rgb:2121/2121/2121\x1b\\", "\x1b[O", "\x1b[O", "\x1b[O", "\x1b[O"}
