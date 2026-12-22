package cli

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"os/user"
	"reflect"
	"slices"
	"strconv"
	"strings"

	"golang.org/x/term"

	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/jsonfile"
	"github.com/ask-dipper/dipper/internal/query"
	"github.com/ask-dipper/dipper/internal/routine"
	"github.com/ask-dipper/dipper/internal/state"
	"github.com/ask-dipper/dipper/internal/workspace"
)

// suggest runs a routine, records what it proposes and, at a terminal, asks
// about each proposal in turn.
func (e Env) suggest(ctx context.Context, name string, r workspace.Routine) (err error) {
	w := workspace.Workspace{Dir: e.Dir}
	plan, err := routine.Prepare(w, r)
	if err != nil {
		return err
	}
	data, input, err := e.routineInput(ctx, r)
	if err != nil {
		return err
	}
	results, skipped, err := plan.Propose(ctx, w, r, data)
	if err != nil {
		return err
	}
	if input.File {
		if err := e.verifyFile(ctx, r.Input, input); err != nil {
			return err
		}
	}
	store, err := state.Open(ctx, e.Dir)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, store.Close()) }()
	used, err := store.Usage(ctx, plan.Target, plan.Limits.Totals())
	if err != nil {
		return err
	}
	var allowed []state.Proposal
	var blocks []state.Block
	for _, p := range results {
		set, err := item.Encode(p.Set)
		if err != nil {
			return err
		}
		var before []byte
		if p.Before != nil {
			if before, err = item.Encode(p.Before); err != nil {
				return err
			}
		}
		proposal := state.Proposal{
			Connection: plan.Connection, Action: plan.ActionName, Target: plan.Target, Key: plan.Action.Key(), Name: p.Name,
			Before: string(before), Set: string(set), Summary: summary(plan.Action, p),
			Reason: p.Reason, Expected: p.Expected, Note: p.Note,
		}
		if len(p.Blocked) == 0 && len(used) > 0 {
			lines, why := used.Check(p.Before.With(p.Set))
			for _, line := range lines {
				proposal.Projection += "  At suggestion, " + clean(line) + "\n"
			}
			p.Blocked = append(p.Blocked, why...)
		}
		if len(p.Blocked) == 0 {
			allowed = append(allowed, proposal)
			continue
		}
		blocks = append(blocks, state.Block{Proposal: proposal, Because: p.Blocked})
	}
	// Don't show even a skipped or blocked result if its input expired.
	saved, err := store.Suggest(ctx, name, input, allowed, blocks...)
	if err != nil {
		return err
	}
	for _, why := range skipped {
		e.printf("Skipped: %s\n", why)
	}
	for _, block := range blocks {
		e.printf("Blocked: %s (%s)\n", block.Name, plan.ActionName)
		e.showInput(input, plan.Target)
		_, _ = fmt.Fprint(e.Stdout, block.Summary, block.Projection)
		e.showNotes(block.Note)
		e.showAdvice(block.Advice)
		for _, why := range block.Because {
			e.printf("  Because: %s.\n", why)
		}
		e.printf("\n")
	}
	if len(saved) == 0 {
		e.printf("Nothing to suggest.\n")
		return nil
	}

	terminal := e.terminal()
	if terminal != nil && terminal != e.Stdin {
		defer func() { _ = terminal.Close() }()
	}
	undecided := 0
	var failed error
	for _, p := range saved {
		if terminal != nil && input.File {
			// A previous yes at this same prompt may have changed a shared input.
			current, err := store.Get(ctx, p.ID)
			if err != nil {
				return err
			}
			p = current
		}
		e.show(p)
		answer := later
		if terminal != nil {
			// Never ask about a change the person can't see.
			if !isTerminal(e.Stdout) {
				Env{Stdout: terminal}.show(p)
			}
			answer = ask(e.Stdin, terminal)
		}
		switch answer {
		case yes:
			// One refusal doesn't stop you deciding on the rest.
			if err := e.makeChange(ctx, store, p); err != nil {
				e.result(err)
				failed = errors.New("not every approved change was confirmed")
			}
		case no:
			if err := store.Reject(ctx, p.ID, account(), ""); err != nil {
				return fmt.Errorf("#%d: %w", p.ID, err)
			}
			e.printf("Rejected. Nothing was changed.\n")
		case later:
			undecided++
		}
		e.printf("\n")
	}
	if undecided > 0 {
		e.printf("Waiting for you: %d. To decide, use dipper approve or dipper reject with the number.\n", undecided)
	}
	return failed
}

type answer int

const (
	later answer = iota
	yes
	no
)

// terminal opens the terminal to ask questions on, or returns nil if nobody is
// there to answer. Output and errors may both be going somewhere else.
func (e Env) terminal() *os.File {
	if !isTerminal(e.Stdin) {
		return nil
	}
	// An embedded caller can supply the same read/write terminal for both
	// streams. Never ask on the host process's unrelated controlling terminal.
	if e.Stderr == e.Stdin {
		return e.Stdin
	}
	tty, err := os.OpenFile("/dev/tty", os.O_WRONLY, 0)
	if err != nil {
		return nil
	}
	return tty
}

func isTerminal(stream any) bool {
	f, ok := stream.(*os.File)
	return ok && term.IsTerminal(int(f.Fd()))
}

func ask(in *os.File, out io.Writer) answer {
	for {
		// Anything typed before now wasn't an answer to this question.
		if err := discardTyped(in); err != nil {
			return later
		}
		_, _ = fmt.Fprint(out, "Approve? y, n, or Enter to decide later: ")
		line, err := bufio.NewReader(in).ReadString('\n')
		if err != nil {
			// Half an answer isn't an answer.
			_, _ = fmt.Fprintln(out)
			return later
		}
		switch strings.ToLower(strings.TrimSpace(line)) {
		case "y", "yes":
			return yes
		case "n", "no":
			return no
		case "":
			return later
		}
	}
}

// makeChange approves a proposal and makes the change, after checking it
// against the workspace and the item as they are now.
func (e Env) makeChange(ctx context.Context, store *state.Store, p state.Proposal) error {
	if err := e.attempt(ctx, store, p); err != nil {
		if errors.Is(err, errUnknown) {
			return fmt.Errorf("#%d: %w. Use dipper check %d", p.ID, err, p.ID)
		}
		return fmt.Errorf("#%d wasn't made: %w", p.ID, err)
	}
	e.printf("Done. Recorded as #%d.\n", p.ID)
	return nil
}

type checkedChange struct {
	plan    routine.Plan
	input   workspace.Input
	set     item.Item
	check   func(item.Item) error
	attempt state.Attempt
}

// inspect checks the workspace under the journal lock. It neither stages
// an edit nor makes a decision. The remaining checks need the state transaction.
func (e Env) inspect(ctx context.Context, p state.Proposal) (*checkedChange, error) {
	w := workspace.Workspace{Dir: e.Dir}
	r, err := e.verifiedRoutine(ctx, w, p)
	if err != nil {
		return nil, err
	}
	stale := fmt.Sprintf("Run dipper %s again for a fresh suggestion", p.Routine)
	if r.Proposes != p.Connection+"."+p.Action {
		return nil, fmt.Errorf("routines/%s.yaml now proposes something else. %s", p.Routine, stale)
	}
	plan, err := routine.Prepare(w, r)
	if err != nil {
		return nil, err
	}
	if plan.Action.Key() != p.Key || plan.Target != p.Target || (plan.Action.Add != "") != (p.Before == "") {
		return nil, fmt.Errorf("connections/%s.yaml now points somewhere else. %s", p.Connection, stale)
	}
	var set, before item.Item
	if err := item.Decode([]byte(p.Set), &set); err != nil {
		return nil, err
	}
	if p.Before != "" {
		if err := item.Decode([]byte(p.Before), &before); err != nil {
			return nil, err
		}
	}

	check := func(now item.Item) error {
		if problems := plan.Check(p.Name, now, set); len(problems) > 0 {
			return errors.New(strings.Join(problems, ", and "))
		}
		relevant := plan.Relevant(now)
		for _, field := range slices.Sorted(maps.Keys(relevant.With(before))) {
			was, had := before[field]
			is, has := now[field]
			if had != has || !reflect.DeepEqual(was, is) {
				return fmt.Errorf("%s has changed, or wasn't shown, since this was suggested. %s", item.Label(field), stale)
			}
		}
		return nil
	}
	now, err := plan.Items.Get(p.Name)
	if err != nil {
		return nil, err
	}
	if err := check(now); err != nil {
		return nil, err
	}
	// The same raw number can mean something different under a new unit
	// or display rule. Rebuild exactly the part the person is approving.
	if summary(plan.Action, routine.Proposal{Before: before, Set: set}) != p.Summary {
		return nil, fmt.Errorf("the displayed change is different. %s", stale)
	}

	var fileInput query.Evidence
	if p.Input.File {
		if _, fileInput, err = e.readInput(ctx, r.Input); err != nil {
			return nil, fmt.Errorf("could not recheck %s: %w", r.Reads, err)
		}
	}
	notes, err := w.Notes(plan.NoteFiles)
	if err != nil {
		return nil, err
	}
	if notes[p.Name] != p.Note {
		return nil, fmt.Errorf("the notes for this item changed. %s", stale)
	}

	return &checkedChange{
		plan: plan, input: r.Input, set: set, check: check,
		attempt: state.Attempt{Destination: plan.File, FileInput: fileInput, Follows: p.Follows},
	}, nil
}

func (e Env) checkWaiting(ctx context.Context, id int64) error {
	return e.withWaiting(ctx, id, func(store *state.Store, p state.Proposal) error {
		e.show(p)
		journal, err := jsonfile.Lock(e.Dir)
		if err != nil {
			return err
		}
		defer func() { _ = journal.Close() }()
		change, err := e.inspect(ctx, p)
		if err != nil {
			return fmt.Errorf("#%d: %w", id, err)
		}
		totals, err := store.CheckApproval(ctx, id, change.attempt, change.plan.Limits.Totals())
		if err != nil {
			return fmt.Errorf("#%d: %w", id, err)
		}
		for _, line := range totals {
			e.printf("  Now, %s\n", line)
		}
		if len(totals) == 0 && p.Projection != "" {
			e.printf("  No rolling limit applies now.\n")
		}
		e.printf("#%d passes the current checks. Nothing approved or reserved. Dipper will check again at approval.\n", id)
		return nil
	})
}

func (e Env) attempt(ctx context.Context, store *state.Store, p state.Proposal) error {
	journal, err := jsonfile.Lock(e.Dir)
	if err != nil {
		return err
	}
	defer func() { _ = journal.Close() }()
	change, err := e.inspect(ctx, p)
	if err != nil {
		return err
	}
	plan, attempt := change.plan, change.attempt
	receipt, err := journal.Stage(plan.File)
	if err != nil {
		return err
	}
	attempt.Receipt = receipt.ID
	if err := store.Start(ctx, p.ID, account(), attempt, plan.Limits.Totals()); err != nil {
		return errors.Join(err, receipt.Forget())
	}
	if p.Input.File {
		receipt.BeforePublish = func(before, after []byte) error {
			if attempt.FileInput.Account != receipt.Destination {
				return e.verifyFile(ctx, change.input, attempt.FileInput)
			}
			return store.TrackFileEdit(ctx, p.ID, receipt.ID, query.Digest(before), query.Digest(after))
		}
	}
	// Checked once more while holding the lock. Keep the receipt
	// through the outcome commit, including if the process is killed.
	if plan.Action.Add != "" {
		err = plan.Items.Add(receipt, p.Name, change.set, plan.Action.Sets, change.check)
	} else {
		err = plan.Items.Update(receipt, p.Name, change.set, change.check)
	}
	made, verifyErr := receipt.Check()
	if verifyErr != nil || made != (err == nil) {
		return errors.Join(errUnknown, verifyErr, err)
	}
	if finishErr := store.Finish(ctx, p.ID, err); finishErr != nil {
		return errors.Join(errUnknown, finishErr)
	}
	e.forgetReceipt(receipt)
	return err
}

func (e Env) approvals(ctx context.Context) error {
	return e.withState(ctx, func(store *state.Store) error {
		var waiting []state.Proposal
		if store != nil {
			var err error
			if waiting, err = store.Waiting(ctx); err != nil {
				return err
			}
		}
		if len(waiting) == 0 {
			e.printf("Nothing is waiting for you in this folder.\n")
			return nil
		}
		for _, p := range waiting {
			e.show(p)
			e.printf("\n")
		}
		e.printf("Waiting for you: %d. To decide, use dipper approve or dipper reject with the number.\n", len(waiting))
		return nil
	})
}

func (e Env) approve(ctx context.Context, id int64) error {
	return e.withWaiting(ctx, id, func(store *state.Store, p state.Proposal) error {
		e.show(p)
		return e.makeChange(ctx, store, p)
	})
}

func (e Env) reject(ctx context.Context, id int64, why string) error {
	return e.withWaiting(ctx, id, func(store *state.Store, p state.Proposal) error {
		if err := store.Reject(ctx, id, account(), why); err != nil {
			return fmt.Errorf("#%d: %w", id, err)
		}
		e.printf("Rejected #%d, %s. Nothing was changed.\n", id, p.Name)
		return nil
	})
}

func (e Env) withWaiting(ctx context.Context, id int64, do func(*state.Store, state.Proposal) error) error {
	return e.withState(ctx, func(store *state.Store) error {
		if store == nil {
			return fmt.Errorf("there is no proposal #%d in this folder", id)
		}
		p, err := store.Get(ctx, id)
		if errors.Is(err, state.ErrNotFound) {
			return fmt.Errorf("there is no proposal #%d in this folder", id)
		}
		if err != nil {
			return err
		}
		switch p.Status {
		case state.Waiting:
			return do(store, p)
		case state.Done:
			return fmt.Errorf("#%d was already approved and made", id)
		case state.Sending:
			return fmt.Errorf("#%d was approved, but Dipper stopped before learning whether it was made, so it won't be sent again. Use dipper check %d", id, id)
		case state.Failed:
			return fmt.Errorf("#%d was already approved, but the change failed", id)
		case state.Rejected:
			return fmt.Errorf("#%d was already rejected", id)
		case state.Replaced:
			r, err := store.Record(ctx, id, false)
			if err != nil {
				return err
			}
			if r.Comment != "" {
				return fmt.Errorf("#%d no longer applies. %s", id, r.Comment)
			}
			return fmt.Errorf("#%d was replaced by a later run. See dipper approvals", id)
		default:
			return fmt.Errorf("#%d is %s", id, p.Status)
		}
	})
}

// withState opens the workspace's state, or passes nil if there isn't any, so
// that looking never creates it.
func (e Env) withState(ctx context.Context, do func(*state.Store) error) (err error) {
	exists, err := state.Exists(e.Dir)
	if err != nil {
		return err
	}
	if !exists {
		return do(nil)
	}
	store, err := state.Open(ctx, e.Dir)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, store.Close()) }()
	return do(store)
}

func (e Env) show(p state.Proposal) {
	e.printf("%s %s (%s)\n", reference(p.ID, p.Status), p.Name, p.Action)
	e.showInput(p.Input, p.Target)
	if p.Follows != 0 {
		e.printf("  Input includes the approved change #%d from this routine.\n", p.Follows)
	}
	_, _ = fmt.Fprint(e.Stdout, cleanLines(p.Summary+p.Projection))
	e.printf("  Why: %s\n  Expected: %s\n", p.Reason, p.Expected)
	e.showNotes(p.Note)
	e.showAdvice(p.Advice)
}

func (e Env) showNotes(notes string) {
	if notes == "" {
		return
	}
	for note := range strings.SplitSeq(notes, "\n") {
		e.printf("  Notes: %s\n", note)
	}
}

func looksDifferent(s string) bool {
	_, number := item.ParseNumber(s)
	return number || s == "true" || s == "false" || s != strings.TrimSpace(s) || s == "" || s == "(empty)"
}

// summary describes a change, one field to a line.
func summary(a workspace.Action, p routine.Proposal) string {
	var b strings.Builder
	line := func(field, text string) {
		_, _ = fmt.Fprintf(&b, "  %s: %s\n", clean(item.Label(field)), text)
	}
	write := func(field string, value any) string {
		text, ok := item.Text(value)
		if !ok {
			if value == nil {
				return "(empty)"
			}
			list, err := item.Encode(value)
			if err != nil {
				return "(can't be shown)"
			}
			text = string(list)
		}
		// Quote text that would look like something else.
		if s, ok := value.(string); ok && looksDifferent(s) {
			text = strconv.Quote(s)
		}
		if _, ok := item.Number(value); ok && strings.Contains(text, ".") {
			text = strings.TrimSuffix(strings.TrimRight(text, "0"), ".")
		}
		if format := a.ShownAs[field]; format != "" {
			text = strings.Replace(format, "#", text, 1)
		}
		return clean(text)
	}
	for _, field := range a.Show {
		if _, changing := p.Set[field]; !changing && field != a.Key() {
			line(field, write(field, p.Before[field]))
		}
	}
	// The action's order first, then anything it doesn't allow.
	fields := slices.Clone(a.Sets)
	for _, field := range slices.Sorted(maps.Keys(p.Set)) {
		if !slices.Contains(fields, field) {
			fields = append(fields, field)
		}
	}
	for _, field := range fields {
		to, changing := p.Set[field]
		if !changing {
			continue
		}
		if a.Add != "" {
			line(field, write(field, to))
		} else {
			line(field, write(field, p.Before[field])+" → "+write(field, to))
		}
	}
	return b.String()
}

// printf writes to stdout, making any text it's given safe to show.
func (e Env) printf(format string, args ...any) {
	for i, arg := range args {
		if s, ok := arg.(string); ok {
			args[i] = clean(s)
		}
	}
	_, _ = fmt.Fprintf(e.Stdout, format, args...)
}

// account is who the computer says is running Dipper. It can't tell a person
// from an AI using their account.
func account() string {
	if u, err := user.Current(); err == nil {
		return u.Username
	}
	return "user " + strconv.Itoa(os.Getuid())
}
