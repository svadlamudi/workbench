//go:build darwin || linux

package github

// InboxWait waits for the fetch running, if one is.
func InboxWait(ib *InboxOps) {
	ib.Mu.Lock()
	f := ib.Running
	ib.Mu.Unlock()
	if f != nil {
		<-f.Done
	}
}
