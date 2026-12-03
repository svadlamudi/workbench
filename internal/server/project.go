package server

import (
	"bufio"
	"bytes"
	"io/fs"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	gitpkg "github.com/svadlamudi/workbench/internal/git"
	lsppkg "github.com/svadlamudi/workbench/internal/lsp"
)

const (
	reindexInterval  = 60 * time.Second
	projectIdleLimit = 30 * time.Minute
)

var generatedRe = regexp.MustCompile(`(?m)^// Code generated .* DO NOT EDIT\.$`)

type entry struct {
	Name    string `json:"name"`
	Dir     bool   `json:"dir,omitempty"`
	Ignored bool   `json:"ignored,omitempty"`
	Reason  string `json:"reason,omitempty"`
	Branch  string `json:"branch,omitempty"`
	Dirty   bool   `json:"dirty,omitempty"`
}

type gitInfo struct {
	Branch string
	Dirty  bool
}

type genCache struct {
	stat lsppkg.FileStat
	gen  bool
}

type Project struct {
	Cfg *config.ProjectConfig `json:"-"`
	Srv *Server               `json:"-"`

	Mu       sync.RWMutex       `json:"-"`
	dirs     map[string][]entry // rel dir ("" = root) -> children
	files    []string           // non-ignored rel file paths
	stats    map[string]lsppkg.FileStat
	gen      map[string]genCache
	state    string // "indexing" | "ready" | "error: ..."
	version  int
	indexing bool
	kick     chan struct{}
	lsp      *lsppkg.LSPClient
	lspMu    sync.Mutex
	stopped  chan struct{}
	started  sync.Once
	usedMu   sync.Mutex
	used     time.Time
	Git      map[string]gitInfo `json:"-"` // rel dir of each repo root ("" = project root)
}

func NewProject(cfg *config.ProjectConfig, srv *Server) *Project {
	p := &Project{Cfg: cfg, Srv: srv, dirs: map[string][]entry{}, stats: map[string]lsppkg.FileStat{}, gen: map[string]genCache{}, state: "not indexed", kick: make(chan struct{}, 1), stopped: make(chan struct{})}
	return p
}

// StartIndexing starts background indexing the first time the project is used, so
// discovered projects cost nothing until opened.
func (p *Project) StartIndexing() {
	p.touch()
	p.started.Do(func() { go p.indexLoop() })
}

func (p *Project) rootGit() gitInfo {
	p.Mu.RLock()
	defer p.Mu.RUnlock()
	return p.Git[""]
}

func (p *Project) Stop() {
	close(p.stopped)
	p.lspMu.Lock()
	if p.lsp != nil {
		p.lsp.Shutdown()
		p.lsp = nil
	}
	p.lspMu.Unlock()
}

func (p *Project) reindex() {
	select {
	case p.kick <- struct{}{}:
	default:
	}
}

// indexLoop re-indexes periodically while the project is in use. The interval grows
// with index cost (a 30k-file tree takes seconds), and unused projects stop until touched again.
func (p *Project) indexLoop() {
	for {
		start := time.Now()
		p.Index()
		wait := max(reindexInterval, 10*time.Since(start))
		for {
			select {
			case <-p.stopped:
				return
			case <-p.kick:
			case <-time.After(wait):
				if time.Since(p.LastUsed()) > projectIdleLimit {
					wait = time.Minute
					continue
				}
			}
			break
		}
	}
}

func (p *Project) touch() {
	p.usedMu.Lock()
	p.used = time.Now()
	p.usedMu.Unlock()
}

func (p *Project) LastUsed() time.Time {
	p.usedMu.Lock()
	defer p.usedMu.Unlock()
	return p.used
}

func (p *Project) Index() {
	start := time.Now()
	root := p.Cfg.Path
	if fi, err := os.Stat(root); err != nil || !fi.IsDir() {
		p.Mu.Lock()
		p.state = "error: not a directory"
		p.Mu.Unlock()
		return
	}
	p.Mu.Lock()
	if p.version == 0 {
		p.state = "indexing"
	}
	oldGen, oldStats := p.gen, p.stats
	p.Mu.Unlock()
	p.Mu.RLock()
	p.Mu.RUnlock()
	dirs := map[string][]entry{}
	stats := map[string]lsppkg.FileStat{}
	gen := map[string]genCache{}
	var files []string
	gitIgnored := map[string]bool{} // rel path (dirs without trailing slash) -> ignored
	gits := map[string]gitInfo{}
	_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(root, path)
		if rel == "." {
			rel = ""
		}
		if !d.IsDir() {
			return nil
		}
		if rel != "" && (gitpkg.AlwaysSkip[d.Name()] || gitIgnored[rel]) {
			return filepath.SkipDir
		}
		if _, err := os.Lstat(filepath.Join(path, ".git")); err == nil {
			if _, ok := gits[rel]; !ok {
				gits[rel] = gitStatus(path)
			}
			for _, ig := range gitIgnoredPaths(path) {
				gitIgnored[filepath.Join(rel, ig)] = true
			}
		}
		ents, err := os.ReadDir(path)
		if err != nil {
			return nil
		}
		var children []entry
		for _, e := range ents {
			crel := filepath.Join(rel, e.Name())
			isDir := e.IsDir()
			if e.Type()&fs.ModeSymlink != 0 {
				if fi, err := os.Stat(filepath.Join(path, e.Name())); err == nil {
					isDir = fi.IsDir()
				}
			}
			en := entry{Name: e.Name(), Dir: isDir}
			if isDir && !gitpkg.AlwaysSkip[e.Name()] && !gitIgnored[crel] {
				if _, err := os.Lstat(filepath.Join(path, e.Name(), ".git")); err == nil {
					g := gitStatus(filepath.Join(path, e.Name()))
					gits[crel] = g
					en.Branch, en.Dirty = g.Branch, g.Dirty
				}
			}
			switch {
			case gitpkg.AlwaysSkip[e.Name()]:
				en.Ignored, en.Reason = true, "excluded"
			case gitIgnored[crel]:
				en.Ignored, en.Reason = true, "gitignored"
			case !isDir && strings.HasSuffix(e.Name(), ".go"):
				fi, err := e.Info()
				if err == nil {
					st := lsppkg.FileStat{Mtime: fi.ModTime(), Size: fi.Size()}
					stats[crel] = st
					g, ok := oldGen[crel]
					if !ok || g.stat != st {
						g = genCache{stat: st, gen: isGenerated(filepath.Join(path, e.Name()))}
					}
					gen[crel] = g
					if g.gen {
						en.Ignored, en.Reason = true, "generated"
					}
				}
			case !isDir && (e.Name() == "go.mod" || e.Name() == "go.work" || e.Name() == "go.sum"):
				if fi, err := e.Info(); err == nil {
					stats[crel] = lsppkg.FileStat{Mtime: fi.ModTime(), Size: fi.Size()}
				}
			}
			if !isDir && !en.Ignored {
				files = append(files, crel)
			}
			children = append(children, en)
		}
		sort.Slice(children, func(i, j int) bool {
			if children[i].Dir != children[j].Dir {
				return children[i].Dir
			}
			return strings.ToLower(children[i].Name) < strings.ToLower(children[j].Name)
		})
		dirs[rel] = children
		return nil
	})
	sort.Strings(files)

	p.Mu.Lock()
	first := len(p.dirs) == 0
	p.dirs, p.files, p.stats, p.gen, p.Git = dirs, files, stats, gen, gits
	p.state = "ready"
	p.version++
	p.Mu.Unlock()
	if first {
		slog.Info("indexed project", "project", p.Cfg.ID, "files", len(files), "took", time.Since(start).Round(time.Millisecond))
	}
	if !first {
		p.notifyChanges(oldStats, stats)
	}
}

// notifyChanges tells gopls about Go files that changed on disk since the last index.
func (p *Project) notifyChanges(old, cur map[string]lsppkg.FileStat) {
	p.lspMu.Lock()
	l := p.lsp
	p.lspMu.Unlock()
	if l == nil {
		return
	}
	var changes []lsppkg.FileEvent
	for rel, st := range cur {
		o, ok := old[rel]
		if !ok {
			changes = append(changes, lsppkg.FileEvent{URI: lsppkg.PathToURI(filepath.Join(p.Cfg.Path, rel)), Type: 1})
		} else if o != st {
			changes = append(changes, lsppkg.FileEvent{URI: lsppkg.PathToURI(filepath.Join(p.Cfg.Path, rel)), Type: 2})
		}
	}
	for rel := range old {
		if _, ok := cur[rel]; !ok {
			changes = append(changes, lsppkg.FileEvent{URI: lsppkg.PathToURI(filepath.Join(p.Cfg.Path, rel)), Type: 3})
		}
	}
	if len(changes) > 0 {
		l.Notify("workspace/didChangeWatchedFiles", map[string]any{"changes": changes})
	}
}

// gitStatus returns the checked-out branch and whether tracked files have changes, git's hooks off
// (GitNoHooks): a status that refreshes the index runs post-index-change.
func gitStatus(dir string) gitInfo {
	out, err := exec.Command("git", "-c", gitpkg.GitNoHooks, "-C", dir, "status", "--porcelain=v2", "--branch", "--untracked-files=no").Output()
	if err != nil {
		return gitInfo{Branch: GitBranch(dir)}
	}
	var g gitInfo
	oid := ""
	for _, line := range strings.Split(string(out), "\n") {
		switch {
		case strings.HasPrefix(line, "# branch.head "):
			g.Branch = strings.TrimPrefix(line, "# branch.head ")
		case strings.HasPrefix(line, "# branch.oid "):
			oid = strings.TrimPrefix(line, "# branch.oid ")
		case line != "" && !strings.HasPrefix(line, "#"):
			g.Dirty = true
		}
	}
	if g.Branch == "(detached)" && len(oid) >= 8 {
		g.Branch = oid[:8]
	}
	return g
}

func gitIgnoredPaths(dir string) []string {
	out, err := exec.Command("git", "-c", gitpkg.GitNoHooks, "-C", dir, "ls-files", "-o", "-i", "--exclude-standard", "--directory", "-z").Output()
	if err != nil {
		return nil
	}
	var res []string
	for _, s := range bytes.Split(out, []byte{0}) {
		if len(s) > 0 {
			res = append(res, strings.TrimSuffix(string(s), "/"))
		}
	}
	return res
}

func isGenerated(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 64*1024)
	for i := 0; i < 40 && sc.Scan(); i++ {
		line := sc.Text()
		if generatedRe.MatchString(line) {
			return true
		}
		if strings.HasPrefix(line, "package ") {
			return false
		}
	}
	return false
}

func (p *Project) children(rel string, showIgnored bool) ([]entry, bool) {
	p.Mu.RLock()
	ents, ok := p.dirs[rel]
	p.Mu.RUnlock()
	if !ok {
		// Not indexed (ignored directory or symlink): read from disk.
		des, err := os.ReadDir(filepath.Join(p.Cfg.Path, rel))
		if err != nil {
			return nil, false
		}
		for _, d := range des {
			ents = append(ents, entry{Name: d.Name(), Dir: d.IsDir()})
		}
		sort.Slice(ents, func(i, j int) bool {
			if ents[i].Dir != ents[j].Dir {
				return ents[i].Dir
			}
			return strings.ToLower(ents[i].Name) < strings.ToLower(ents[j].Name)
		})
		return ents, true
	}
	if showIgnored {
		return ents, true
	}
	res := make([]entry, 0, len(ents))
	for _, e := range ents {
		if !e.Ignored {
			res = append(res, e)
		}
	}
	return res, true
}

type findResult struct {
	Rel   string `json:"rel"`
	Score int    `json:"score"`
}

// find does an IntelliJ-ish fuzzy match of query against all indexed file paths.
func (p *Project) find(query string, limit int) []findResult {
	q := strings.ToLower(strings.TrimSpace(query))
	if q == "" {
		return nil
	}
	p.Mu.RLock()
	files := p.files
	p.Mu.RUnlock()
	var res []findResult
	for _, f := range files {
		target := strings.ToLower(f)
		if !strings.Contains(q, "/") {
			target = strings.ToLower(filepath.Base(f))
		}
		if s, ok := fuzzyScore(target, q); ok {
			if !strings.Contains(q, "/") {
				s += 1000
			}
			res = append(res, findResult{Rel: f, Score: s - len(f)})
		}
	}
	if len(res) == 0 && !strings.Contains(q, "/") {
		for _, f := range files {
			if s, ok := fuzzyScore(strings.ToLower(f), q); ok {
				res = append(res, findResult{Rel: f, Score: s - len(f)})
			}
		}
	}
	sort.Slice(res, func(i, j int) bool {
		if res[i].Score != res[j].Score {
			return res[i].Score > res[j].Score
		}
		return res[i].Rel < res[j].Rel
	})
	if len(res) > limit {
		res = res[:limit]
	}
	return res
}

func fuzzyScore(target, q string) (int, bool) {
	score, ti, prev := 0, 0, -2
	for _, qc := range q {
		idx := strings.IndexRune(target[ti:], qc)
		if idx < 0 {
			return 0, false
		}
		pos := ti + idx
		switch {
		case pos == prev+1:
			score += 15
		case pos == 0 || strings.ContainsRune("/_-. ", rune(target[pos-1])):
			score += 10
		default:
			score++
		}
		prev, ti = pos, pos+len(string(qc))
	}
	if strings.HasPrefix(target, q) {
		score += 50
	}
	return score, true
}

func (p *Project) Status() (state string, version, files int) {
	p.Mu.RLock()
	defer p.Mu.RUnlock()
	return p.state, p.version, len(p.files)
}

// gopls returns the running gopls for this project, starting it if needed.
func (p *Project) gopls() (*lsppkg.LSPClient, error) {
	p.lspMu.Lock()
	defer p.lspMu.Unlock()
	if p.lsp != nil && !p.lsp.IsDead() {
		p.lsp.Touch()
		return p.lsp, nil
	}
	var env []string
	if gw := gitpkg.SyntheticGoWork(p.Cfg.ID, p.Cfg.Path); gw != "" {
		env = append(env, "GOWORK="+gw)
		slog.Info("using generated go.work", "project", p.Cfg.ID, "gowork", gw)
	}
	l, err := lsppkg.StartGopls(p.Cfg.Path, env...)
	if err != nil {
		return nil, err
	}
	p.lsp = l
	go p.Srv.limitGopls(p)
	return l, nil
}

func (p *Project) goplsIfRunning() *lsppkg.LSPClient {
	p.lspMu.Lock()
	defer p.lspMu.Unlock()
	if p.lsp != nil && !p.lsp.IsDead() {
		return p.lsp
	}
	return nil
}

func (p *Project) stopGopls() {
	p.lspMu.Lock()
	defer p.lspMu.Unlock()
	if p.lsp != nil {
		slog.Info("stopping gopls", "project", p.Cfg.ID)
		p.lsp.Shutdown()
		p.lsp = nil
	}
}

// branches lists the branches of all repos in the project, the root repo's first.
func (p *Project) branches() []string {
	p.Mu.RLock()
	repos := make([]string, 0, len(p.Git))
	for rel := range p.Git {
		repos = append(repos, rel)
	}
	p.Mu.RUnlock()
	sort.Strings(repos)
	seen := map[string]bool{}
	res := []string{}
	for _, rel := range repos {
		for _, b := range gitpkg.GitBranches(filepath.Join(p.Cfg.Path, rel)) {
			if !seen[b] && len(res) < gitpkg.MaxBranches {
				seen[b] = true
				res = append(res, b)
			}
		}
	}
	return res
}

// Changes collects the changes of every repo in the project against base; "" compares with the base
// a feature names for the repo (server.WorkspaceRepoBases: a review space's PR's fork) or for the
// workspace (server.WorkspaceBase: a PR space's fork from its PR's base), answered under that base's
// label, else with the default bases. Each repo also says how many commits its HEAD has since it
// forked from the default base.
func (p *Project) Changes(base string) *gitpkg.ProjectChanges {
	label := ""
	var named map[string]NamedBase
	if base == "" {
		base, label = p.Srv.WorkspaceBase(p.Cfg.Path)
		named = p.Srv.WorkspaceRepoBases(p.Cfg.Path)
	}
	p.Mu.RLock()
	repos := make([]gitpkg.RepoInfo, 0, len(p.Git))
	for rel, g := range p.Git {
		repos = append(repos, gitpkg.RepoInfo{Path: rel, Dirty: g.Dirty})
	}
	p.Mu.RUnlock()
	sort.Slice(repos, func(i, j int) bool { return repos[i].Path < repos[j].Path }) // the root repo ("") first, so it names the base
	pc := &gitpkg.ProjectChanges{Files: []*gitpkg.FileDiff{}, Repos: repos, Deleted: []gitpkg.DeletedFile{}}
	for i := range repos {
		repo := &repos[i]
		dir := filepath.Join(p.Cfg.Path, repo.Path)
		repo.Branch = GitBranch(dir)
		rbase, rlabel := base, label
		if nb, ok := named[repo.Path]; ok {
			rbase, rlabel = nb.Base, nb.Label
		}
		rc := gitpkg.GitRepoChanges(dir, rbase)
		if rc == nil {
			continue
		}
		repo.Base, repo.Commit = rc.Base, rc.Commit
		if rlabel != "" && rc.Base == rbase {
			repo.Base = rlabel
		}
		fork := rc.Commit
		if rbase != "" {
			fork, _ = gitpkg.GitBase(dir, "")
		}
		repo.Ahead = gitpkg.CommitsSince(dir, fork)
		if pc.Base == "" {
			pc.Base = repo.Base
		}
		for frel, d := range rc.Files {
			d.Repo = repo.Path
			d.Rel = filepath.Join(repo.Path, frel)
			d.Path = filepath.Join(p.Cfg.Path, d.Rel)
			pc.Files = append(pc.Files, d)
		}
		for _, frel := range rc.Deleted {
			rel := filepath.Join(repo.Path, frel)
			pc.Deleted = append(pc.Deleted, gitpkg.DeletedFile{Repo: repo.Path, Rel: rel, Path: filepath.Join(p.Cfg.Path, rel)})
		}
	}
	sort.Slice(pc.Files, func(i, j int) bool { return pc.Files[i].Rel < pc.Files[j].Rel })
	sort.Slice(pc.Deleted, func(i, j int) bool { return pc.Deleted[i].Rel < pc.Deleted[j].Rel })
	return pc
}
