// Command workbench is a web workbench for Go code: an IntelliJ-flavoured editor in the browser that
// navigates with gopls and reviews changes, beside terminals, tickets and coding agents.
package main

import (
	"embed"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

//go:embed web
var webFS embed.FS

// subcommands are the commands a feature adds to workbench, by name, each appending its own from init
// as routeRegistrars do, so that main needs no build tags: workbench <name> args runs one in the
// server's place and exits with what it returns.
var subcommands = map[string]func(args []string) int{}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "tour" {
		if err := runTour(os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && subcommands[os.Args[1]] != nil {
		os.Exit(subcommands[os.Args[1]](os.Args[2:]))
	}
	cfgPath := flag.String("config", defaultConfigPath(os.Getenv), "config file")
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
	cfg, err := loadConfig(*cfgPath)
	if err != nil {
		slog.Error("cannot load config", "error", err)
		os.Exit(1)
	}
	if *printPassword {
		fmt.Println(cfg.Password)
		return
	}
	logProfile(cfg)
	cfg.settleTmuxSocket(tmuxServerAnswers)
	probeTools(cfg, cfg.cliEnvironment(os.Getenv), probeWait)
	goroot, modcache := goEnv()
	s := &server{cfg: cfg, projects: map[string]*project{}, readRoots: []string{goroot, modcache}}
	for _, p := range cfg.Projects {
		s.projects[p.ID] = newProject(p, s)
	}
	s.discover()
	go s.discoverLoop()
	go s.reaper()
	static, _ := fs.Sub(webFS, "web")
	mux := http.NewServeMux()
	s.routes(mux, http.FileServerFS(static))
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	go func() {
		slog.Info("listening", "addr", cfg.Listen, "config", *cfgPath)
		if err := http.ListenAndServe(cfg.Listen, s.handler(mux)); err != nil {
			slog.Error("server failed", "error", err)
			os.Exit(1)
		}
	}()
	// The agent's turns and the walkthroughs' runs have process groups of their own, which the
	// signal does not reach: they end before Workbench does. tmux and its sessions live on.
	sig := <-stop
	slog.Info("stopping", "signal", sig.String())
	s.stopFeatures(time.Now().Add(stopWait))
}

// logProfile says which profile the start read, if any.
func logProfile(c *config) {
	if c.profileFile == "" {
		slog.Info("no profile", "folder", c.profileAt)
		return
	}
	slog.Info("profile", "file", c.profileFile)
}

// checkReports are what -check-config reports of the settings besides their problems, each feature
// adding its own from init: lines that say what a setting comes to on this machine, never a problem.
var checkReports []func(c *config) []string

// runCheckConfig is -check-config: it reads the config and the profile as a start does, writing
// nothing, and prints ok, or each problem on a line of its own and exits 1; then what checkReports
// say of the settings.
func runCheckConfig(path string, out io.Writer) int {
	problems, err := checkProblems(path)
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
	if c, cerr := readConfig(path); cerr == nil {
		for _, report := range checkReports {
			if lines := report(c); len(lines) > 0 {
				fmt.Fprintln(out, strings.Join(lines, "\n"))
			}
		}
	}
	return code
}

// runPrintConfig is -print-config: every setting in effect as JSON, after the start probe.
func runPrintConfig(path string, out io.Writer) int {
	c, err := readConfig(path)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	probeTools(c, c.cliEnvironment(os.Getenv), probeWait)
	data, err := printedConfigJSON(c)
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
	c, err := readConfig(path)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	c.binary, _ = os.Executable()
	probeTools(c, c.cliEnvironment(os.Getenv), probeWait)
	text, err := c.printPrompt(op)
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

func defaultConfigPath(getenv func(string) string) string {
	return filepath.Join(getenv("HOME"), ".config", "workbench", "config.json")
}
