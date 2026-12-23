package cli

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/ask-dipper/dipper/internal/stock"
)

const triggersDir = "triggers"

// trigger is the owner's definition of when to wake an agent: as soon as a check
// finds that the job would change something new.
type trigger struct {
	name, job, request string
	every              time.Duration
}

func loadTrigger(path string) (trigger, error) {
	name := strings.TrimSuffix(filepath.Base(path), ".json")
	if !jobName.MatchString(name) {
		return trigger{}, usageError(fmt.Sprintf("%q is not a trigger name; use lower-case letters, digits, - and _", name))
	}
	raw, err := os.ReadFile(path) //nolint:gosec // The caller builds the path from a name in triggers/.
	if errors.Is(err, fs.ErrNotExist) {
		return trigger{}, fmt.Errorf("no trigger at %s", path)
	}
	if err != nil {
		return trigger{}, err
	}
	top, err := parseFields(path, raw)
	if err != nil {
		return trigger{}, err
	}
	t := trigger{name: name, job: top.text("job"), request: top.text("request")}
	minutes := top.count("check_every_minutes")
	if len(*top.problems) == 0 && (minutes < 1 || minutes > maxMinutes) {
		top.problem("field \"check_every_minutes\" must be from 1 to %d", maxMinutes)
	}
	t.every = time.Duration(minutes) * time.Minute
	top.finish()
	return t, errors.Join(*top.problems...)
}

const (
	maxMinutes = 7 * 24 * 60
	// A failed run is continued this many times in all before giving up on it.
	maxTries = 3
)

// watched is what a trigger remembers between checks.
type watched struct {
	// Seen are the products it has already woken an agent about. One that comes
	// back into stock is forgotten, so selling out again wakes an agent again.
	Seen []string `json:"seen"`
	// Run is saved before the agent starts, so an interruption continues the same
	// run and doesn't pay for another.
	Run *wake `json:"run,omitempty"`
}

type wake struct {
	ID       string   `json:"id"`
	Products []string `json:"products"`
	Tries    int      `json:"tries"`
}

type watcher struct {
	trigger
	state          string
	command        []string
	stdout, stderr io.Writer
}

// watch checks a trigger until stopped, or once. No model runs during a check.
func watch(ctx context.Context, args []string, stdout, stderr io.Writer) error {
	split := slices.Index(args, "--")
	if split < 0 || split == len(args)-1 {
		return usageError("watch needs a trigger name, --state FILE, then -- and the command that starts the agent")
	}
	args, command := args[:split], args[split+1:]
	once := len(args) == 4 && args[3] == "--once"
	if (len(args) != 3 && !once) || args[1] != "--state" || args[2] == "" {
		return usageError("watch needs a trigger name and --state FILE, then optionally --once, before the --")
	}
	t, err := loadTrigger(filepath.Join(triggersDir, args[0]+".json"))
	if err != nil {
		return err
	}
	if _, _, err := openJob(t.job); err != nil {
		return err
	}
	w := watcher{t, args[2], command, stdout, stderr}
	unlock, err := lock(w.state + ".lock")
	if err != nil {
		return err
	}
	defer unlock()
	if _, err := w.load(); err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
	defer stop()
	if once {
		return w.check(ctx)
	}
	if _, err := fmt.Fprintf(stdout, "Checking job %q now, then every %d min. Press Ctrl-C to stop.\n", t.job, int(t.every.Minutes())); err != nil {
		return err
	}
	for {
		// A store that can't be reached now may answer the next check.
		if err := w.check(ctx); err != nil && ctx.Err() == nil {
			_, _ = fmt.Fprintf(stderr, "%s dipper: %v\n", time.Now().UTC().Format(time.RFC3339), err)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(t.every):
		}
	}
}

func (w watcher) check(ctx context.Context) error {
	state, err := w.load()
	if err != nil {
		return err
	}
	if state.Run == nil {
		_, snapshot, soldOut, err := judgeJob(ctx, w.job)
		if err != nil {
			return err
		}
		now := []string{}
		var fresh []string
		for _, p := range snapshot.Products {
			if !soldOut[p.ID] {
				continue
			}
			now = append(now, p.ID)
			if !slices.Contains(state.Seen, p.ID) {
				fresh = append(fresh, describe(p.Item))
			}
		}
		state.Seen = slices.DeleteFunc(state.Seen, func(id string) bool { return !slices.Contains(now, id) })
		if len(fresh) == 0 {
			return w.save(state)
		}
		at := time.Now().UTC()
		state.Run = &wake{ID: w.name + "-" + at.Format("20060102-150405"), Products: now}
		if _, err := fmt.Fprintf(w.stdout, "%s Waking the agent, run %s: %s\n", at.Format(time.RFC3339), state.Run.ID, strings.Join(fresh, ", ")); err != nil {
			return err
		}
	}
	return w.wake(ctx, state)
}

// wake runs the agent. Its command must treat a repeated run ID as the same run.
func (w watcher) wake(ctx context.Context, state watched) error {
	run := state.Run
	run.Tries++
	if err := w.save(state); err != nil {
		return err
	}
	args := append(slices.Clone(w.command[1:]), run.ID, w.request)
	agent := exec.CommandContext(ctx, w.command[0], args...) //nolint:gosec // Whoever starts the watch chooses the command.
	agent.Stdout, agent.Stderr = w.stdout, w.stderr
	agent.Cancel = func() error { return agent.Process.Signal(syscall.SIGTERM) }
	agent.WaitDelay = 10 * time.Second
	err := agent.Run()
	if ctx.Err() != nil {
		run.Tries-- // Stopped by a person, so it doesn't count.
		return errors.Join(ctx.Err(), w.save(state))
	}
	if err != nil {
		err = fmt.Errorf("the agent failed on run %s, try %d of %d: %w", run.ID, run.Tries, maxTries, err)
		if run.Tries < maxTries {
			return err // The next check continues it.
		}
		err = fmt.Errorf("%w\nDipper has given up on this run. Ask the agent yourself, or look at 'dipper run %s --preview'", err, w.job)
	}
	state.Seen, state.Run = run.Products, nil
	return errors.Join(err, w.save(state))
}

func (w watcher) load() (watched, error) {
	raw, err := os.ReadFile(w.state)
	if errors.Is(err, fs.ErrNotExist) {
		return watched{}, nil
	}
	if err != nil {
		return watched{}, err
	}
	var state watched
	if json.Unmarshal(raw, &state, json.RejectUnknownMembers(true)) != nil {
		return watched{}, fmt.Errorf("%s is damaged; if you delete it, the agent is woken again for everything the job would change", w.state)
	}
	return state, nil
}

// save replaces the whole file or none of it.
func (w watcher) save(state watched) error {
	raw, err := json.Marshal(state)
	if err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(w.state), ".watch-*")
	if err != nil {
		return err
	}
	_, err = file.Write(raw)
	if err = errors.Join(err, file.Sync(), file.Close()); err == nil {
		err = os.Rename(file.Name(), w.state)
	}
	if err != nil {
		_ = os.Remove(file.Name())
	}
	return err
}

// lock stops two watches from sharing one state. The system releases it if this
// process dies.
func lock(path string) (func(), error) {
	file, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o600) //nolint:gosec // Whoever starts the watch chooses the path.
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = file.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, errors.New("another 'dipper watch' is already using this state file")
		}
		return nil, err
	}
	return func() { _ = file.Close() }, nil
}

// judgeJob reads the store and says which products the job would remove.
func judgeJob(ctx context.Context, name string) (job, stock.Snapshot, map[string]bool, error) {
	j, client, err := openJob(name)
	if err != nil {
		return job{}, stock.Snapshot{}, nil, err
	}
	if j.reorder != nil {
		return job{}, stock.Snapshot{}, nil, fmt.Errorf("%s: a reorder can only be previewed so far", j.file)
	}
	snapshot, err := client.Stock(ctx)
	if err != nil {
		return job{}, stock.Snapshot{}, nil, err
	}
	if snapshot.Collection.ID != j.collection {
		return job{}, stock.Snapshot{}, nil, fmt.Errorf("%s: field \"remove_from_collection\" is not the collection its owner allowed, %s", j.file, snapshot.Collection.ID)
	}
	soldOut := map[string]bool{}
	for _, p := range snapshot.Products {
		soldOut[p.ID], _ = j.soldOut.Judge(p)
	}
	return j, snapshot, soldOut, nil
}
