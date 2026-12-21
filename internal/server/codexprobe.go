package server

import (
	"context"
	"net/http"
	"os/exec"
	"strings"
	"syscall"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/textx"
)

// CodexInstall is the documented command that installs the Codex CLI. Workbench never runs it: the
// Settings page types it into a terminal the user sees, and the user presses Enter.
const CodexInstall = "npm install -g @openai/codex"

const codexProbeWait = 8 * time.Second

// CodexStatus is GET /api/agents/codex: whether the codex Workbench would run is on the login
// PATH, with its path and version, what config.json says of it, and the install command.
type CodexStatus struct {
	Found   bool     `json:"found"`
	Path    string   `json:"path,omitempty"`
	Version string   `json:"version,omitempty"`
	Cmd     []string `json:"cmd"`
	Model   string   `json:"model"`
	Install string   `json:"install"`
	Failed  string   `json:"failed,omitempty"`
}

const codexProbeScript = `p=$(command -v "$1" 2>/dev/null) || exit 0
printf 'path\t%s\n' "$p"
printf 'version\t%s\n' "$("$1" --version 2>/dev/null | head -n 1)"`

// ProbeCodex looks for the configured codex through the login shell with env, as ProbeSetup looks
// for the tools of first launch, waiting at most wait.
func ProbeCodex(c *configpkg.Config, env []string, wait time.Duration) CodexStatus {
	st := CodexStatus{Cmd: c.CodexCmd, Model: c.CodexModel, Install: CodexInstall}
	if st.Cmd == nil {
		st.Cmd = []string{}
	}
	ctx, cancel := context.WithTimeout(context.Background(), wait)
	defer cancel()
	cmd := exec.CommandContext(ctx, c.EffectiveLoginShell(), "-lc", codexProbeScript, c.ShellName(), c.EffectiveCodexCmd()[0])
	cmd.Env, cmd.Dir = env, textx.EnvValue(env, "HOME")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	if err == nil && ctx.Err() != nil {
		err = ctx.Err()
	}
	if err != nil {
		st.Failed = err.Error()
		return st
	}
	for line := range strings.Lines(string(out)) {
		name, detail, _ := strings.Cut(strings.TrimRight(line, "\n"), "\t")
		switch name {
		case "path":
			st.Found, st.Path = true, strings.TrimSpace(detail)
		case "version":
			st.Version = strings.TrimSpace(detail)
		}
	}
	return st
}

func (s *Server) handleCodexStatus(w http.ResponseWriter, _ *http.Request) {
	httpx.WriteJSON(w, ProbeCodex(s.Cfg, setupEnv(s.Cfg), codexProbeWait))
}

func registerCodexStatus(s *Server, mux *http.ServeMux) {
	mux.HandleFunc("GET /api/agents/codex", s.handleCodexStatus)
}

func init() { RouteRegistrars = append(RouteRegistrars, registerCodexStatus) }
