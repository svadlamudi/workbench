package config

import (
	"path/filepath"
	"testing"
	"time"
)

// LookUpTicketPlugin has ticket_cli fall back to the installed ticket plugin until the test ends, as
// it does outside tests; such a test points claude_config_dir at a folder of its own. HOME is a folder
// of the test's, where the plugin's tool, run in Workbench's environment, finds its user config. The
// tools' configs read before are not the test's: a run of the test again in the same binary (-count)
// would get the config the last run left, as a server gets the one it read last while it reads again.
func LookUpTicketPlugin(t *testing.T) {
	t.Helper()
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	was := ticketPluginLookup
	ticketPluginLookup = true
	ticketConfigs.Lock()
	read := ticketConfigs.byTool
	ticketConfigs.byTool = map[string]*ticketConfigState{}
	ticketConfigs.Unlock()
	t.Cleanup(func() {
		ticketPluginLookup = was
		ticketConfigs.Lock()
		ticketConfigs.byTool = read
		ticketConfigs.Unlock()
	})
}

// SettleTicketPluginConfig waits for the runs of `ticket config` in the background to end.
func SettleTicketPluginConfig(t *testing.T) {
	t.Helper()
	ticketConfigs.Lock()
	var running []chan struct{}
	for _, st := range ticketConfigs.byTool {
		if st.running != nil {
			running = append(running, st.running)
		}
	}
	ticketConfigs.Unlock()
	for _, done := range running {
		select {
		case <-done:
		case <-time.After(time.Minute):
			t.Fatal("a run of ticket config did not end")
		}
	}
}
