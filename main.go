// Command workbench is a web workbench for Go code: an IntelliJ-flavoured editor in the browser that
// navigates with gopls and reviews changes, beside terminals, tickets and coding agents.
package main

import (
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime/debug"
	"strings"
	"syscall"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	_ "github.com/svadlamudi/workbench/internal/agent"
	"github.com/svadlamudi/workbench/internal/agentrun"
	_ "github.com/svadlamudi/workbench/internal/asks"
	_ "github.com/svadlamudi/workbench/internal/askspace"
	"github.com/svadlamudi/workbench/internal/cli"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	_ "github.com/svadlamudi/workbench/internal/envs"
	"github.com/svadlamudi/workbench/internal/hangup"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	_ "github.com/svadlamudi/workbench/internal/tickets"
	_ "github.com/svadlamudi/workbench/internal/today"
	"github.com/svadlamudi/workbench/web"
)

func main() {
	hangup.Keep() // started under nohup or a launcher that ignores SIGHUP, the terminals it opens still hang up on close
	if len(os.Args) > 1 && os.Args[1] == "tour" {
		if err := cli.RunTour(os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && agentrun.Subcommands[os.Args[1]] != nil {
		os.Exit(agentrun.Subcommands[os.Args[1]](os.Args[2:]))
	}
	cfgPath := flag.String("config", configpkg.DefaultConfigPath(os.Getenv), "config file")
	printPassword := flag.Bool("print-password", false, "print the login password and exit")
	checkConfig := flag.Bool("check-config", false, "check the config and the profile beside it, print ok or each problem, and exit")
	printConfig := flag.Bool("print-config", false, "print every setting in effect as JSON, each with where it comes from, and exit")
	printPrompt := flag.String("print-prompt", "", "print the message Workbench types for an operation (ticket, approve, review_round, pr_feedback, pull_main, review_prs or board) and exit")
	flag.Parse()
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, nil)))
	switch {
	case *checkConfig:
		os.Exit(runCheckConfig(*cfgPath, os.Stdout))
	case *printConfig:
		os.Exit(runPrintConfig(*cfgPath, os.Stdout))
	case *printPrompt != "":
		os.Exit(runPrintPrompt(*cfgPath, *printPrompt, os.Stdout))
	}
	cfg, err := configpkg.LoadConfig(*cfgPath)
	if err != nil {
		slog.Error("cannot load config", "error", err)
		os.Exit(1)
	}
	if *printPassword {
		fmt.Println(cfg.Password)
		return
	}
	logProfile(cfg)
	logTicketPluginConfig(cfg)
	cfg.SettleTmuxSocket(terminal.TmuxServerAnswers)
	serverpkg.ProbeTools(cfg, cfg.CLIEnvironment(os.Getenv), serverpkg.ProbeWait)
	goroot, modcache := goEnv()
	activity.File = filepath.Join(configpkg.DataDir(), "activity.json")
	terminal.RestartFile = filepath.Join(configpkg.DataDir(), "restart.json")
	s := &serverpkg.Server{Cfg: cfg, Projects: map[string]*serverpkg.Project{}, ReadRoots: []string{goroot, modcache}}
	info, _ := debug.ReadBuildInfo()
	if s.Build, err = serverpkg.BuildID(web.FS, info); err != nil {
		slog.Warn("cannot tell this build: open pages will not reload after a deploy", "error", err)
	}
	for _, p := range cfg.Projects {
		s.Projects[p.ID] = serverpkg.NewProject(p, s)
	}
	s.Discover()
	go s.DiscoverLoop()
	go s.Reaper()
	mux := http.NewServeMux()
	s.Routes(mux, http.FileServerFS(web.FS))
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	go func() {
		slog.Info("listening", "addr", cfg.Listen, "config", *cfgPath)
		if err := http.ListenAndServe(cfg.Listen, s.Handler(mux)); err != nil {
			slog.Error("server failed", "error", err)
			os.Exit(1)
		}
	}()
	// The agent's turns and the walkthroughs' runs have process groups of their own, which the
	// signal does not reach: they end before Workbench does. tmux and its sessions live on.
	sig := <-stop
	slog.Info("stopping", "signal", sig.String())
	s.StopFeatures(time.Now().Add(stopWait))
}

// logProfile says which profile the start read, if any.
func logProfile(c *configpkg.Config) {
	if c.ProfileFile == "" {
		slog.Info("no profile", "folder", c.ProfileAt)
		return
	}
	slog.Info("profile", "file", c.ProfileFile)
}

// logTicketPluginConfig warns once at start when the ticket plugin's `ticket config` fails: Workbench runs
// on its own settings for the keys it would have taken from it.
func logTicketPluginConfig(c *configpkg.Config) {
	if _, err := c.TicketPluginConfig(); err != nil {
		slog.Warn("the ticket plugin's config failed; Workbench keeps its own settings", "error", err)
	}
}

// runCheckConfig is -check-config: it reads the config and the profile as a start does, writing
// nothing, and prints ok, or each problem on a line of its own and exits 1; then what TicketCLIReport,
// TicketPluginConfigReport and CheckReports say of the settings.
func runCheckConfig(path string, out io.Writer) int {
	problems, err := configpkg.CheckProblems(path)
	if err != nil {
		problems = []string{err.Error()}
	}
	code := 0
	if len(problems) == 0 {
		fmt.Fprintln(out, "ok")
	} else {
		fmt.Fprintln(out, strings.Join(problems, "\n"))
		code = 1
	}
	if err != nil {
		return code
	}
	if c, cerr := configpkg.ReadConfig(path); cerr == nil {
		for _, report := range append([]func(*configpkg.Config) []string{configpkg.TicketCLIReport, configpkg.TicketPluginConfigReport}, agentrun.CheckReports...) {
			if lines := report(c); len(lines) > 0 {
				fmt.Fprintln(out, strings.Join(lines, "\n"))
			}
		}
	}
	return code
}

// runPrintConfig is -print-config: every setting in effect as JSON, after the start probe.
func runPrintConfig(path string, out io.Writer) int {
	c, err := configpkg.ReadConfig(path)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	serverpkg.ProbeTools(c, c.CLIEnvironment(os.Getenv), serverpkg.ProbeWait)
	data, err := serverpkg.PrintedConfigJSON(c)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	fmt.Fprintln(out, string(data))
	return 0
}

// runPrintPrompt is -print-prompt OP: the message Workbench types for the operation, as the config
// words it, the values of each call as tokens.
func runPrintPrompt(path, op string, out io.Writer) int {
	c, err := configpkg.ReadConfig(path)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	c.Binary, _ = os.Executable()
	serverpkg.ProbeTools(c, c.CLIEnvironment(os.Getenv), serverpkg.ProbeWait)
	text, err := c.PrintPrompt(op)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	fmt.Fprint(out, text)
	return 0
}

// stopWait is how long a stopping Workbench waits for the programs it runs to end: a little over
// the time a program cancelled has to end before it is killed.
const stopWait = 7 * time.Second

func goEnv() (goroot, modcache string) {
	out, err := exec.Command("go", "env", "GOROOT", "GOMODCACHE").Output()
	if err != nil {
		slog.Warn("go env failed, stdlib navigation disabled", "error", err)
		return "", ""
	}
	parts := strings.Split(strings.TrimSpace(string(out)), "\n")
	if len(parts) < 2 {
		return "", ""
	}
	return parts[0], parts[1]
}
