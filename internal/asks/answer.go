package asks

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// Answer statuses.
const (
	Delivered = "delivered"
	Queued    = "queued"
	Failed    = "failed"
)

const answerMax = 64 << 10

// AnswerIn is POST /api/asks/answer's body: the asks answered (id, or ids answered together in one
// message), the option picked per ask or per question (0-based; -1 for none), or text in the user's
// own words. Session and Key say where an ask the server does not list (the client's own, derived
// from the dashboard) goes.
type AnswerIn struct {
	ID      string   `json:"id"`
	IDs     []string `json:"ids"`
	Choices []int    `json:"choices"`
	Text    string   `json:"text"`
	Session string   `json:"session"`
	Key     string   `json:"key"`
	Title   string   `json:"title"`
}

// AnswerOut is how the answer went: delivered, queued or failed, through which session and how.
type AnswerOut struct {
	Status string `json:"status"`
	Name   string `json:"name,omitempty"`
	Mode   string `json:"mode,omitempty"`
	Error  string `json:"error,omitempty"`
}

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerAnswer) }

func registerAnswer(s *serverpkg.Server, mux *http.ServeMux) {
	mux.HandleFunc("POST /api/asks/answer", func(w http.ResponseWriter, r *http.Request) {
		var in AnswerIn
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, answerMax)).Decode(&in); err != nil {
			httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad JSON body: %w", err))
			return
		}
		httpx.WriteJSON(w, answer(context.WithoutCancel(r.Context()), s, in))
	})
	mux.HandleFunc("POST /api/asks/dismiss", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			ID  string `json:"id"`
			Why string `json:"why"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&in); err != nil {
			httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad JSON body: %w", err))
			return
		}
		st := StoreOf(s)
		cur := slices.IndexFunc(st.List(), func(a Ask) bool { return a.ID == in.ID })
		if cur < 0 {
			httpx.HTTPErr(w, http.StatusNotFound, fmt.Errorf("no stored ask %q", in.ID))
			return
		}
		was := st.List()[cur]
		a, err := st.Mark(in.ID, StateObsolete, cmpOr(in.Why, "dismissed by you"), was.State == StateObsolete)
		if err != nil {
			httpx.HTTPErr(w, http.StatusInternalServerError, err)
			return
		}
		httpx.WriteJSON(w, map[string]any{"ask": a, "removed": was.State == StateObsolete})
	})
}

func cmpOr(a, b string) string {
	if strings.TrimSpace(a) != "" {
		return a
	}
	return b
}

// answer finds the asks answered and delivers the answer to their session.
func answer(ctx context.Context, s *serverpkg.Server, in AnswerIn) AnswerOut {
	ids := in.IDs
	if in.ID != "" {
		ids = append([]string{in.ID}, ids...)
	}
	if len(ids) == 0 {
		return AnswerOut{Status: Failed, Error: "no ask named"}
	}
	known := All(s)
	var asks []Ask
	for _, id := range ids {
		if i := slices.IndexFunc(known, func(a Ask) bool { return a.ID == id }); i >= 0 {
			asks = append(asks, known[i])
		} else {
			asks = append(asks, Ask{ID: id, Title: in.Title, Session: in.Session, Key: in.Key, Delivery: "message"})
		}
	}
	first := asks[0]
	session, key := cmpOr(first.Session, in.Session), cmpOr(first.Key, in.Key)
	text := strings.TrimSpace(in.Text)
	o := tickettool.TicketToolOf(s)
	if o == nil || o.Term == nil {
		return AnswerOut{Status: Failed, Error: "the terminals are off"}
	}
	if len(asks) == 1 && first.Delivery == "picker" && text == "" && session != "" {
		screen, _ := o.Term.Tmux.Run([]string{"capture-pane", "-p", "-J", "-t", terminal.TargetPane(session)})
		if ShowsPicker(screen) {
			keys := PickerKeys(first, in.Choices)
			for _, k := range keys {
				if _, err := o.Term.Tmux.Run([]string{"send-keys", "-t", terminal.TargetPane(session), k}); err != nil {
					return AnswerOut{Status: Failed, Name: session, Mode: "picker", Error: err.Error()}
				}
			}
			return finish(s, asks, AnswerOut{Status: Delivered, Name: session, Mode: "picker"})
		}
	}
	msg := MessageOf(asks, in.Choices, text)
	if msg == "" {
		return AnswerOut{Status: Failed, Error: "nothing to send"}
	}
	if key != "" {
		if t, _, err := o.LedgerEntry(key); err == nil {
			if held, free := o.ClaimSubmit(t.Key, "an answer to "+t.Key+"'s session is being sent"); !free {
				return AnswerOut{Status: Queued, Error: held}
			}
			defer o.ReleaseSubmit(t.Key)
			name, mode, _, conflict, err := o.DeliverPrompt(ctx, t, msg, false, tickettool.PassBusy, 0, 0)
			switch {
			case err != nil:
				return AnswerOut{Status: Failed, Name: name, Mode: mode, Error: err.Error()}
			case conflict != nil:
				return AnswerOut{Status: Failed, Name: name, Mode: mode, Error: cmpOr(conflict.Detail, conflict.Reason)}
			}
			return finish(s, asks, AnswerOut{Status: Delivered, Name: name, Mode: "message"})
		}
	}
	if session == "" {
		return AnswerOut{Status: Failed, Error: "no session to send it to"}
	}
	if err := o.TypePrompt(session, msg); err != nil {
		return AnswerOut{Status: Failed, Name: session, Mode: "message", Error: err.Error()}
	}
	return finish(s, asks, AnswerOut{Status: Delivered, Name: session, Mode: "message"})
}

// finish marks the stored asks answered.
func finish(s *serverpkg.Server, asks []Ask, out AnswerOut) AnswerOut {
	for _, a := range asks {
		if strings.HasPrefix(a.ID, "s-") {
			_, _ = StoreOf(s).Mark(a.ID, StateAnswered, "", false)
		}
	}
	return out
}

var pickerOption = regexp.MustCompile(`(?m)^\s*❯\s*\d+\.`)

// ShowsPicker reports a screen with Claude Code's question picker open: a numbered option under the
// pointer, or a dialog's "Esc to cancel".
func ShowsPicker(screen string) bool {
	lines := terminal.LastLines(screen, 40)
	joined := strings.Join(lines, "\n")
	return pickerOption.MatchString(joined) || strings.Contains(strings.ToLower(joined), "esc to cancel")
}

// PickerKeys are the keys answering a picker: the option's number per question, Enter to submit
// several; Escape to turn a plan down.
func PickerKeys(a Ask, choices []int) []string {
	pick := func(i int) int {
		if i < len(choices) && choices[i] >= 0 {
			return choices[i]
		}
		return 0
	}
	if a.Kind == "gate" {
		if pick(0) == 0 {
			return []string{"1"}
		}
		return []string{"Escape"}
	}
	if len(a.Questions) == 0 {
		return []string{strconv.Itoa(pick(0) + 1)}
	}
	keys := []string{}
	for i := range a.Questions {
		keys = append(keys, strconv.Itoa(pick(i)+1))
	}
	return append(keys, "Enter")
}

// MessageOf is the one message answering asks: the user's own words, or the options picked, several
// decisions as "Decisions: 1) … 2) …".
func MessageOf(asks []Ask, choices []int, text string) string {
	if text != "" {
		if len(asks) == 1 && asks[0].Title != "" {
			return "Re: " + asks[0].Title + "\n" + text
		}
		return text
	}
	type pickT struct{ q, label string }
	var picks []pickT
	at := 0
	label := func(opts []Option) string {
		i := 0
		if at < len(choices) {
			i = choices[at]
		}
		at++
		if i < 0 || i >= len(opts) {
			return ""
		}
		return opts[i].Label
	}
	for _, a := range asks {
		if len(a.Questions) > 0 {
			for _, q := range a.Questions {
				if l := label(q.Options); l != "" {
					picks = append(picks, pickT{q.Text, l})
				}
			}
			continue
		}
		if l := label(a.Options); l != "" {
			picks = append(picks, pickT{a.Title, l})
		}
	}
	switch len(picks) {
	case 0:
		return ""
	case 1:
		return "Answer to “" + picks[0].q + "”: " + picks[0].label
	}
	parts := make([]string, len(picks))
	for i, p := range picks {
		parts[i] = fmt.Sprintf("%d) %s: %s", i+1, p.q, p.label)
	}
	return "Decisions: " + strings.Join(parts, " ")
}
