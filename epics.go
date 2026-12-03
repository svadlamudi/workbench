//go:build darwin || linux

package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// The board's epics, read through twg with the To Do lane (jira.go): GET /api/dashboard's epics, the
// parent of each ticket and To Do issue, and the issue type of each ticket.
//   - An issue's place in Jira is its type, summary and status and the issue above it: its parent
//     (an epic's child has the epic, a sub-task its story or task, whose own parent may be the epic)
//     or, in a company-managed project of old, its Epic Link, the field jira_fields.epic_link names.
//     The To Do lane's query reads it of the lane's issues. The ledger's Jira keys are read with twg
//     jira workitem get, a batch at a time: all of them on a refresh, those not read yet with the To Do
//     lane, and in the background a key the board shows unread, a ticket started elsewhere. The parents
//     that are no epic, the stories of sub-tasks, are read the same way for their epic.
//   - An epic's children: its open children in rank order, one JQL query per epic (parent = EPIC, or
//     "Epic Link" = EPIC where Jira refuses parent), and how many are done, for at most maxEpics
//     epics, fetched with the To Do lane.
//
// What was read stays in memory and in ~/.cache/workbench/epics.json, and a read that fails keeps
// what was read before: a refresh lists the failures among its warnings, the background fetcher
// logs them. Building GET /api/dashboard never runs twg.

const (
	maxEpics        = 12          // epics whose children are fetched
	maxEpicChildren = 50          // open children listed of an epic
	maxEpicDone     = 100         // done children counted of an epic
	epicWorkers     = 4           // epics fetched at once
	treeBatch       = 50          // keys read with one twg jira workitem get
	treeTimeout     = time.Minute // a refresh's read, leaving the rest of the refresh's time to its other steps
	// The fields read of an issue's place and of an epic's children, beside the Epic Link field of
	// company-managed projects (jira_fields.epic_link), which named an issue's epic before Jira made
	// epics parents; twg returns it only where a site still has it.
	treeFields  = "summary,status,issuetype,parent"
	childFields = "summary,status,issuetype,assignee,parent"
)

// What a read of the hierarchy reads, by what asks for it.
type treeRead int

const (
	treeRefresh treeRead = iota // a refresh: every ledger key, and every epic's children
	treeTodo                    // the To Do lane's fetch: the ledger keys not read, and every epic's children
	treeShown                   // the keys the board showed unread, and the children of the epics new to it
)

// jiraNode is an issue's place in Jira as the board last read it.
type jiraNode struct {
	Key      string `json:"key"`
	Summary  string `json:"summary"`
	Type     string `json:"type"`
	Epic     bool   `json:"epic"` // by its type's level in the hierarchy, or its name
	Status   string `json:"status"`
	Category string `json:"category"`
	URL      string `json:"url"`
	Parent   string `json:"parent"` // the issue above it, its parent or its Epic Link; "" for none
	Read     bool   `json:"read"`   // read itself, so that Parent is known; else known as another's parent
}

// jiraEpic is an epic's children as last fetched.
type jiraEpic struct {
	Children []epicChild `json:"children"` // the open ones, in rank order
	Done     int         `json:"done"`
	Fetched  string      `json:"fetched"`
	Error    string      `json:"error"` // why the last fetch failed, keeping what it fetched before
}

// jiraTree is what the board read of Jira's hierarchy. A read replaces it whole: its maps are never
// changed once it is j.tree.
type jiraTree struct {
	Checked string               `json:"checked"` // when the ledger's keys were last read; "" before
	Nodes   map[string]*jiraNode `json:"nodes"`
	Epics   map[string]*jiraEpic `json:"epics"`
}

// epicsFor sets the parents of the board's tickets and To Do issues, and the tickets' types, from what
// was read of Jira's hierarchy, and lists their epics, and the tickets and To Do issues that are
// epics, by key, with their children; null before the ledger's keys were read. A ticket not read yet
// that is a child of an epic fetched, one started from that epic, takes the epic, and its type as a
// child. Ledger keys never read nor asked for go to the background fetcher.
func (j *jiraOps) epicsFor(ledger []ledgerTicket, board []*dashTicket, todo *jiraTodo) []*dashEpic {
	if !j.enabled() {
		return nil
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	j.noteUnread(ledger)
	tr := j.tree
	if tr == nil {
		return nil
	}
	onBoard, childOf, childType := map[string]bool{}, map[string]string{}, map[string]string{}
	for _, t := range ledger {
		onBoard[t.Key] = true
	}
	for _, t := range board {
		onBoard[t.Key] = true
	}
	for key, e := range tr.Epics {
		for _, c := range e.Children {
			childOf[c.Key], childType[c.Key] = key, c.Type
		}
	}
	seen := map[string]bool{}
	place := func(key string) *issueParent {
		p := tr.parentOf(key)
		if p == nil && childOf[key] != "" {
			p = tr.epicParent(childOf[key])
		}
		if e := tr.epicKey(p); e != "" {
			seen[e] = true
		}
		if tr.isEpic(key) {
			seen[key] = true
		}
		return p
	}
	for _, t := range board {
		if !t.NoTicket && jiraKeyRe.MatchString(t.Key) {
			t.Parent, t.Type = place(t.Key), childType[t.Key]
			if n := tr.Nodes[t.Key]; n != nil && n.Type != "" {
				t.Type = n.Type
			}
		}
	}
	if todo != nil {
		for i := range todo.Issues {
			todo.Issues[i].Parent = place(todo.Issues[i].Key)
		}
	}
	if tr.Checked == "" {
		return nil
	}
	out := []*dashEpic{}
	for _, key := range slices.SortedFunc(maps.Keys(seen), compareKeys) {
		out = append(out, tr.epicView(key, onBoard, j.me))
	}
	return out
}

// noteUnread hands the ledger's Jira keys that were neither read nor asked for to the background
// fetcher, once each until the next refresh. The caller holds j.mu.
func (j *jiraOps) noteUnread(ledger []ledgerTicket) {
	kick := false
	for _, t := range ledger {
		if !jiraKeyRe.MatchString(t.Key) || j.tried[t.Key] || j.pending[t.Key] || j.tree.wasRead(t.Key) {
			continue
		}
		j.pending[t.Key] = true
		kick = true
	}
	if kick {
		select {
		case j.treeKick <- struct{}{}:
		default:
		}
	}
}

// fetchTree reads the hierarchy: the places of the ledger's Jira keys that read asks for, then the
// issues above the ledger's and the To Do lane's issues that the epics need, then the children of
// the epics (epicsOf), and your account when a child has an assignee (accountFor), so that the
// board tells your children from the others'. It returns what failed, keeping what was read before
// of it.
func (j *jiraOps) fetchTree(ctx context.Context, read treeRead) []string {
	if !j.enabled() {
		return nil
	}
	j.fetch.Lock()
	defer j.fetch.Unlock()
	var l ledger
	tickets := slices.DeleteFunc(l.read(j.o.s.cfg.ticketsDir()), func(t ledgerTicket) bool { return !jiraKeyRe.MatchString(t.Key) })
	j.mu.Lock()
	old := j.tree
	if old == nil {
		old = &jiraTree{}
	}
	if read == treeRefresh {
		j.tried = map[string]bool{}
	}
	var keys, roots []string
	for _, t := range tickets {
		roots = append(roots, t.Key)
		if read == treeRefresh || read == treeTodo && !old.wasRead(t.Key) || read == treeShown && j.pending[t.Key] {
			keys = append(keys, t.Key)
			j.tried[t.Key] = true
			delete(j.pending, t.Key)
		}
	}
	var todo []string
	if j.todo != nil {
		for _, i := range j.todo.Issues {
			todo = append(todo, i.Key)
		}
	}
	j.mu.Unlock()
	if read == treeShown && len(keys) == 0 {
		return nil
	}

	nodes := maps.Clone(old.Nodes)
	if nodes == nil {
		nodes = map[string]*jiraNode{}
	}
	var warnings []string
	if err := j.readKeys(ctx, keys, nodes); err != nil {
		warnings = append(warnings, "Jira parents: "+err.Error())
	}
	roots = append(roots, todo...)
	asked := map[string]bool{}
	for _, k := range keys {
		asked[k] = true
	}
	for pass := range 2 { // the stories of sub-tasks, then the epics of their Epic Links
		up := above(nodes, roots, read == treeRefresh && pass == 0, asked)
		if len(up) == 0 {
			break
		}
		if err := j.readKeys(ctx, up, nodes); err != nil {
			warnings = append(warnings, "Jira parents: "+err.Error())
			break
		}
	}

	tree := &jiraTree{Checked: rfc3339(j.now()), Nodes: nodes, Epics: map[string]*jiraEpic{}}
	var fetch []string
	for _, key := range tree.epicsOf(tickets, todo) {
		if e := old.Epics[key]; e != nil && read == treeShown {
			tree.Epics[key] = e
		} else {
			fetch = append(fetch, key)
		}
	}
	for i, f := range j.fetchEpics(ctx, fetch) {
		key, e := fetch[i], f.epic
		if f.err != nil {
			warnings = append(warnings, fmt.Sprintf("Jira children of %s: %v", key, f.err))
			prev := old.Epics[key]
			switch {
			case e == nil && prev != nil:
				c := *prev
				e = &c
			case e == nil:
				e = &jiraEpic{Children: []epicChild{}}
			case prev != nil:
				e.Done = prev.Done
			}
			e.Error = f.err.Error()
		}
		tree.Epics[key] = e
	}
	tree.prune(roots)
	j.mu.Lock()
	j.tree = tree
	j.mu.Unlock()
	j.saveTree(tree)
	j.accountFor(ctx, tree.assignees()...)
	seenWarning := map[string]bool{} // a twg that fails for the ledger's keys fails for their stories alike
	return slices.DeleteFunc(warnings, func(w string) bool {
		dup := seenWarning[w]
		seenWarning[w] = true
		return dup
	})
}

// readKeys reads the places of keys in Jira into nodes, treeBatch keys a call.
func (j *jiraOps) readKeys(ctx context.Context, keys []string, nodes map[string]*jiraNode) error {
	var errs []error
	link := j.o.s.cfg.jiraFields().EpicLink
	for part := range slices.Chunk(keys, treeBatch) {
		args := append(append([]string{"jira", "workitem", "get"}, part...), "--fields", withField(treeFields, link), "-o", "json")
		raw, err := j.twgJSON(ctx, args...)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		found, err := twgIssues(raw)
		if err != nil {
			errs = append(errs, fmt.Errorf("twg jira workitem get: %w", err))
			continue
		}
		for _, i := range found {
			learn(nodes, i, link)
		}
	}
	return errors.Join(errs...)
}

// above lists what to read for the epics of roots: the parents that are no epic (a sub-task's story
// or task), when not read yet or with again every time, and the epics known by their key alone (an
// Epic Link); none asked for before.
func above(nodes map[string]*jiraNode, roots []string, again bool, asked map[string]bool) []string {
	var out []string
	want := func(key string) {
		if key != "" && !asked[key] {
			asked[key] = true
			out = append(out, key)
		}
	}
	bare := func(n *jiraNode) bool { return n.Epic && !n.Read && n.Summary == "" }
	for _, r := range roots {
		n := nodes[r]
		if n == nil || n.Parent == "" {
			continue
		}
		switch p := nodes[n.Parent]; {
		case p == nil:
			want(n.Parent)
		case !p.Epic && (again || !p.Read):
			want(p.Key)
		case bare(p):
			want(p.Key)
		case !p.Epic && p.Parent != "":
			if e := nodes[p.Parent]; e == nil || bare(e) {
				want(p.Parent)
			}
		}
	}
	return out
}

// epicsOf lists the epics whose children are fetched, at most maxEpics: the epics assigned to you
// first, the To Do issues and tickets that are epics, whose sections on the board list all their
// children, then those of the tickets at work, then those of the To Do lane, then those of the parked
// and finished tickets, each by key.
func (tr *jiraTree) epicsOf(tickets []ledgerTicket, todo []string) []string {
	tier := map[string]int{}
	note := func(key string, t int) {
		if old, ok := tier[key]; key != "" && (!ok || t < old) {
			tier[key] = t
		}
	}
	mark := func(key string, t int) {
		note(tr.epicKey(tr.parentOf(key)), t)
		if tr.isEpic(key) {
			note(key, 0)
		}
	}
	for _, t := range tickets {
		switch ticketColumn(t.Status) {
		case statusTodo:
			mark(t.Key, 2)
		case "done", "parked":
			mark(t.Key, 3)
		default:
			mark(t.Key, 1)
		}
	}
	for _, key := range todo {
		mark(key, 2)
	}
	keys := slices.Collect(maps.Keys(tier))
	slices.SortFunc(keys, func(a, b string) int { return cmp.Or(cmp.Compare(tier[a], tier[b]), compareKeys(a, b)) })
	return keys[:min(len(keys), maxEpics)]
}

type epicFetch struct {
	epic *jiraEpic
	err  error
}

// fetchEpics fetches the children of epics, epicWorkers at a time.
func (j *jiraOps) fetchEpics(ctx context.Context, keys []string) []epicFetch {
	out := make([]epicFetch, len(keys))
	var byLink atomic.Bool
	slots := make(chan struct{}, epicWorkers)
	var wg sync.WaitGroup
	for i, key := range keys {
		wg.Go(func() {
			slots <- struct{}{}
			defer func() { <-slots }()
			out[i].epic, out[i].err = j.fetchEpic(ctx, key, &byLink)
		})
	}
	wg.Wait()
	return out
}

// fetchEpic fetches an epic's open children, in rank order, and counts its done ones: by parent,
// else by Epic Link, which the epics fetched once Jira refused parent go by at once. A count that
// fails keeps the children fetched, beside the error.
func (j *jiraOps) fetchEpic(ctx context.Context, key string, byLink *atomic.Bool) (*jiraEpic, error) {
	link, fields := byLink.Load(), withField(childFields, j.o.s.cfg.jiraFields().EpicLink)
	open, done := epicJQL(key, link)
	raw, err := j.query(ctx, open, fields, maxEpicChildren)
	if err != nil && !link {
		lopen, ldone := epicJQL(key, true)
		if lraw, lerr := j.query(ctx, lopen, fields, maxEpicChildren); lerr == nil {
			raw, err, done = lraw, nil, ldone
			byLink.Store(true)
		}
	}
	if err != nil {
		return nil, err
	}
	found, err := twgIssues(raw)
	if err != nil {
		return nil, fmt.Errorf("twg jira workitem query: %w", err)
	}
	e := &jiraEpic{Children: []epicChild{}, Fetched: rfc3339(j.now())}
	for _, i := range found {
		if jiraKeyRe.MatchString(i.Key) && i.Key != key && len(e.Children) < maxEpicChildren {
			e.Children = append(e.Children, epicChild{Key: i.Key, Summary: i.Summary, Status: i.Status.name(), Category: i.Status.category(),
				Type: i.IssueType.name(), Assignee: i.Assignee.name(), Account: i.Assignee.account(), URL: issueURL(i)})
		}
	}
	if raw, err = j.query(ctx, done, "status", maxEpicDone); err == nil {
		found, err = twgIssues(raw)
	}
	if err != nil {
		return e, fmt.Errorf("counting its done children: %w", err)
	}
	for _, i := range found {
		if jiraKeyRe.MatchString(i.Key) {
			e.Done++
		}
	}
	return e, nil
}

// epicJQL finds an epic's open children, in rank order, and its done ones: by parent, or by Epic
// Link.
func epicJQL(key string, byLink bool) (open, done string) {
	of := "parent = " + key
	if byLink {
		of = `"Epic Link" = ` + key
	}
	return of + " AND statusCategory != Done ORDER BY Rank", of + " AND statusCategory = Done"
}

// query runs a JQL query through twg for the fields of at most limit issues.
func (j *jiraOps) query(ctx context.Context, jql, fields string, limit int) ([]byte, error) {
	return j.twgJSON(ctx, "jira", "workitem", "query", "--jql", jql, "--fields", fields, "-n", strconv.Itoa(limit), "-o", "json")
}

// learn records what an issue read with its parent tells: its own place, its parent being its parent
// field, else its Epic Link field (link, "" for none), and its parent's summary, status and type,
// unless that one was read itself.
func learn(nodes map[string]*jiraNode, i twgIssue, link string) {
	if !jiraKeyRe.MatchString(i.Key) {
		return
	}
	n := &jiraNode{Key: i.Key, Summary: i.Summary, Type: i.IssueType.name(), Epic: i.IssueType.epic(), Status: i.Status.name(),
		Category: i.Status.category(), URL: issueURL(i), Read: true}
	if p := i.Parent; p != nil && jiraKeyRe.MatchString(p.Key) {
		n.Parent = p.Key
		if old := nodes[p.Key]; old == nil || !old.Read {
			nodes[p.Key] = p.node(siblingURL(n.URL, i.Key, p.Key))
		}
	} else if epic := epicLink(i.field(link)); epic != "" {
		n.Parent = epic
		if nodes[epic] == nil {
			nodes[epic] = &jiraNode{Key: epic, Type: "Epic", Epic: true, URL: siblingURL(n.URL, i.Key, epic)}
		}
	}
	nodes[i.Key] = n
}

// node is what an issue tells of its parent, r.
func (r *twgRef) node(url string) *jiraNode {
	n := &jiraNode{Key: r.Key, Summary: r.Summary, Type: r.IssueType.name(), Epic: r.IssueType.epic(), Status: r.Status.name(),
		Category: r.Status.category(), URL: url}
	if f := r.Fields; f != nil {
		n.Summary, n.Status, n.Category = cmp.Or(n.Summary, f.Summary), cmp.Or(n.Status, f.Status.name()), cmp.Or(n.Category, f.Status.category())
		if r.IssueType == nil {
			n.Type, n.Epic = f.IssueType.name(), f.IssueType.epic()
		}
	}
	return n
}

// epicLink is the epic an Epic Link field names: its key, or an object with it.
func epicLink(raw json.RawMessage) string {
	raw = bytes.TrimSpace(raw)
	var key string
	if json.Unmarshal(raw, &key) != nil {
		var ref struct {
			Key string `json:"key"`
		}
		if json.Unmarshal(raw, &ref) != nil {
			return ""
		}
		key = ref.Key
	}
	if !jiraKeyRe.MatchString(key) {
		return ""
	}
	return key
}

// siblingURL is the web page of key on the site of url, the page of the issue sib: an issue tells
// of its parent only by an API link, on another host.
func siblingURL(url, sib, key string) string {
	if site, ok := strings.CutSuffix(url, "/browse/"+sib); ok {
		return site + "/browse/" + key
	}
	return ""
}

func (tr *jiraTree) wasRead(key string) bool {
	if tr == nil {
		return false
	}
	n := tr.Nodes[key]
	return n != nil && n.Read
}

func (tr *jiraTree) isEpic(key string) bool {
	n := tr.Nodes[key]
	return n != nil && n.Epic
}

// learned is the tree with what the issues found, read with their parents and their Epic Link field
// (link), tell: the To Do lane's query's issues.
func (tr *jiraTree) learned(found []twgIssue, link string) *jiraTree {
	out := &jiraTree{Nodes: map[string]*jiraNode{}, Epics: map[string]*jiraEpic{}}
	if tr != nil {
		out.Checked, out.Epics = tr.Checked, tr.Epics
		maps.Copy(out.Nodes, tr.Nodes)
	}
	for _, i := range found {
		learn(out.Nodes, i, link)
	}
	return out
}

// parentOf is the issue above key as the payload names it: its parent and, when that is no epic,
// the parent's epic; nil when key has none, or was not read.
func (tr *jiraTree) parentOf(key string) *issueParent {
	n := tr.Nodes[key]
	if n == nil || n.Parent == "" {
		return nil
	}
	p := tr.Nodes[n.Parent]
	if p == nil {
		return &issueParent{Key: n.Parent}
	}
	out := &issueParent{Key: p.Key, Summary: p.Summary, Type: p.Type}
	if e := tr.Nodes[p.Parent]; !p.Epic && p.Parent != "" && e != nil && e.Epic {
		out.Epic = &epicRef{Key: e.Key, Summary: e.Summary}
	}
	return out
}

// epicParent is an epic as the parent of its children.
func (tr *jiraTree) epicParent(key string) *issueParent {
	p := &issueParent{Key: key, Type: "Epic"}
	if n := tr.Nodes[key]; n != nil {
		p.Summary, p.Type = n.Summary, cmp.Or(n.Type, p.Type)
	}
	return p
}

// epicKey is the epic of an issue whose parent is p: p, or p's epic; "" for none.
func (tr *jiraTree) epicKey(p *issueParent) string {
	switch {
	case p == nil:
		return ""
	case tr.isEpic(p.Key):
		return p.Key
	case p.Epic != nil:
		return p.Epic.Key
	}
	return ""
}

// epicView is an epic for the payload, its children marked when they are on the board, and whether
// they are yours by me, your account as read already ("" before), as building the payload reads none.
func (tr *jiraTree) epicView(key string, onBoard map[string]bool, me string) *dashEpic {
	v := &dashEpic{Key: key, Children: []epicChild{}}
	if n := tr.Nodes[key]; n != nil {
		v.Summary, v.Status, v.Category, v.URL = n.Summary, n.Status, n.Category, n.URL
	}
	if e := tr.Epics[key]; e != nil {
		parent := tr.epicParent(key)
		for _, c := range e.Children {
			c.OnBoard, c.Parent, c.Mine = onBoard[c.Key], parent, mineOf(c.Assignee, c.Account, me)
			v.Children = append(v.Children, c)
		}
		v.Total, v.Done, v.Fetched, v.Error = len(e.Children)+e.Done, e.Done, e.Fetched, e.Error
	}
	return v
}

// assignees are the accounts of the epics' children's assignees.
func (tr *jiraTree) assignees() []string {
	var out []string
	for _, e := range tr.Epics {
		for _, c := range e.Children {
			out = append(out, c.Account)
		}
	}
	return out
}

// prune keeps the places of roots, of their parents and of their parents' parents.
func (tr *jiraTree) prune(roots []string) {
	keep := map[string]bool{}
	for _, key := range roots {
		for range 3 {
			if key == "" {
				break
			}
			keep[key] = true
			n := tr.Nodes[key]
			if n == nil {
				break
			}
			key = n.Parent
		}
	}
	maps.DeleteFunc(tr.Nodes, func(key string, _ *jiraNode) bool { return !keep[key] })
}

// compareKeys orders Jira keys by project, then by number: DEMO-9 before DEMO-10.
func compareKeys(a, b string) int {
	pa, na := splitKey(a)
	pb, nb := splitKey(b)
	return cmp.Or(strings.Compare(pa, pb), cmp.Compare(na, nb), strings.Compare(a, b))
}

func splitKey(key string) (string, int) {
	i := strings.LastIndexByte(key, '-')
	if i < 0 {
		return key, 0
	}
	n, _ := strconv.Atoi(key[i+1:])
	return key[:i], n
}

// loadTree reads the cached hierarchy, if there is one and nothing was read since.
func (j *jiraOps) loadTree() {
	if j.treePath == "" {
		return
	}
	data, err := os.ReadFile(j.treePath)
	if err != nil {
		return
	}
	tr, err := decodeLoose[jiraTree](data)
	if err != nil || tr.Checked == "" {
		return
	}
	maps.DeleteFunc(tr.Nodes, func(_ string, n *jiraNode) bool { return n == nil })
	maps.DeleteFunc(tr.Epics, func(_ string, e *jiraEpic) bool { return e == nil })
	if tr.Nodes == nil {
		tr.Nodes = map[string]*jiraNode{}
	}
	if tr.Epics == nil {
		tr.Epics = map[string]*jiraEpic{}
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.tree == nil {
		j.tree = &tr
	}
}

// saveTree writes the hierarchy to the cache, as saveTodo does the To Do lane.
func (j *jiraOps) saveTree(tr *jiraTree) {
	if j.treePath == "" {
		return
	}
	data, err := json.Marshal(tr)
	if err == nil {
		err = writeFileAtomic(j.treePath, data)
	}
	if err != nil {
		slog.Warn("cannot cache the epics", "path", j.treePath, "error", err)
	}
}

// logTree logs what a background read of the hierarchy could not read, when that changed.
func (j *jiraOps) logTree(warnings []string) {
	msg := strings.Join(warnings, "; ")
	j.mu.Lock()
	changed := msg != j.treeErr
	j.treeErr = msg
	j.mu.Unlock()
	if changed && msg != "" {
		slog.Warn("cannot read the epics from Jira", "error", msg)
	}
}

// dashEpic is an epic of the board's tickets or To Do issues, or a To Do issue that is one, with its
// open children once they were fetched (only so many epics' are).
type dashEpic struct {
	Key      string      `json:"key"`
	Summary  string      `json:"summary"`
	Status   string      `json:"status"`
	Category string      `json:"category"`
	URL      string      `json:"url"`
	Children []epicChild `json:"children"` // the open ones, in rank order
	Total    int         `json:"total"`    // its children, open and done
	Done     int         `json:"done"`
	Fetched  string      `json:"fetched"`         // when its children were fetched; "" when they were not
	Error    string      `json:"error,omitempty"` // why the last fetch of them failed; what it fetched before stays
}

type epicChild struct {
	Key      string       `json:"key"`
	Summary  string       `json:"summary"`
	Status   string       `json:"status"`
	Category string       `json:"category"`
	Type     string       `json:"type"`
	Assignee string       `json:"assignee"`          // the display name; "" when unassigned
	Account  string       `json:"account,omitempty"` // the assignee's account ID
	Mine     *bool        `json:"mine,omitempty"`    // assigned to you (mineOf); left out while that cannot be told
	URL      string       `json:"url"`
	OnBoard  bool         `json:"onBoard"`
	Parent   *issueParent `json:"parent"`
}

type epicRef struct {
	Key     string `json:"key"`
	Summary string `json:"summary"`
}

// issueParent is the issue above a ticket or an issue in Jira (epics.go): its epic, or a sub-task's
// story or task, with the epic of that one.
type issueParent struct {
	Key     string   `json:"key"`
	Summary string   `json:"summary"`
	Type    string   `json:"type"` // its issue type's name
	Epic    *epicRef `json:"epic"` // the parent's own epic, when the parent is no epic; null for none
}
