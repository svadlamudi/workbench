package hangup

import (
	"os"
	"os/signal"
	"syscall"
)

// Keep gives the programs this process starts SIGHUP's default action when the process itself
// started with SIGHUP ignored, as under nohup or a launcher that ignores it: exec(2) keeps an ignored
// signal ignored, so a closed terminal could not hang them up and its bridge would SIGKILL them after
// termExitWait, but exec resets a caught one. The process itself still ignores SIGHUP: the signal
// lands in a channel nobody reads. Call it before starting any program.
func Keep() {
	if signal.Ignored(syscall.SIGHUP) {
		signal.Notify(make(chan os.Signal, 1), syscall.SIGHUP)
	}
}
