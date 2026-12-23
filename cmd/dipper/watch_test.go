package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/ask-dipper/dipper/internal/practice"
)

const hideTrigger = `{"job": "hide", "check_every_minutes": 1, "request": "What is sold out?"}`

// The stand-in for an agent writes down how it was called, then does what the
// file ../mode says.
const fakeAgent = `echo "$1 $2" >>../woken; case $(cat ../mode 2>/dev/null) in fail) exit 1 ;; hang) echo hanging; exec sleep 60 ;; esac`

func watched(t *testing.T) (dir string, store *practice.Store) {
	t.Helper()
	dir, store = connected(t)
	writeTrigger(t, dir, hideTrigger)
	return dir, store
}

func writeTrigger(t *testing.T, dir, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(dir, "triggers"), 0o750); err != nil {
		t.Fatal(err)
	}
	put(t, dir, "triggers/hide.json", content)
}

func put(t *testing.T, dir, name, content string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o600); err != nil { //nolint:gosec // The tests choose the name.
		t.Fatal(err)
	}
}

func check(t *testing.T, dir string) result {
	t.Helper()
	return dipper(t, dir, "watch", "hide", "--state", "../state.json", "--once", "--", "sh", "-c", fakeAgent, "agent")
}

// woken returns the run ID the agent was given each time.
func woken(t *testing.T, dir string, want int) []string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(dir, "../woken")) //nolint:gosec // Written by these tests.
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	var ids []string
	for _, call := range regexp.MustCompile(`(?m)^((?:hide|reorder)-\d{8}-\d{6}) (?:What is sold out\?|Reorder\.)$`).FindAllStringSubmatch(string(raw), -1) {
		ids = append(ids, call[1])
	}
	if len(ids) != want || strings.Count(string(raw), "\n") != want {
		t.Fatalf("want the agent woken %d times, got %q", want, raw)
	}
	return ids
}

func TestWatchWakesOnlyForSomethingNew(t *testing.T) {
	dir, store := watched(t)
	check(t, dir).succeeds(t, `: "Coral Tee" gid://shopify/Product/2001`)
	for range 2 {
		if got := check(t, dir); got.code != 0 || got.stdout != "" {
			t.Errorf("want nothing to happen, got %+v", got)
		}
	}
	woken(t, dir, 1)

	// Something else sells out.
	store.SellOut()
	got := check(t, dir)
	got.succeeds(t, `"Tide Shorts"`)
	if strings.Contains(got.stdout, "Coral Tee") {
		t.Errorf("Coral Tee is not new: %s", got.stdout)
	}
	check(t, dir)
	woken(t, dir, 2)

	// Coming back into stock wakes nobody, but selling out again does.
	store.Restock(5)
	check(t, dir)
	woken(t, dir, 2)
	store.Restock(0)
	check(t, dir).succeeds(t, `"Coral Tee"`)
	woken(t, dir, 3)
}

func TestWatchIgnoresAFailedRead(t *testing.T) {
	dir, store := watched(t)
	check(t, dir)
	store.BreakAt("Products 2")
	check(t, dir).fails(t, 1, "the read stopped")
	store.BreakAt("")
	// A failed read must not look like everything came back into stock.
	check(t, dir).succeeds(t, "")
	woken(t, dir, 1)
}

func TestWatchContinuesAFailedRunThenGivesUp(t *testing.T) {
	dir, store := watched(t)
	put(t, dir, "../mode", "fail")
	if got := check(t, dir); got.code != 1 || !strings.Contains(got.stderr, "try 1 of 3") {
		t.Errorf("want the failed run reported, got %+v", got)
	}
	check(t, dir).fails(t, 1, "try 2 of 3")
	check(t, dir).fails(t, 1, "try 3 of 3", "given up")
	check(t, dir).succeeds(t, "")
	ids := woken(t, dir, 3)
	if ids[0] != ids[1] || ids[1] != ids[2] {
		t.Errorf("want one run, got %v", ids)
	}
	// Giving up on one run doesn't stop the next.
	put(t, dir, "../mode", "")
	store.SellOut()
	check(t, dir).succeeds(t, `"Tide Shorts"`)
	woken(t, dir, 4)
}

func TestWatchContinuesAfterBeingStopped(t *testing.T) {
	for name, signal := range map[string]syscall.Signal{"stopped": syscall.SIGTERM, "killed": syscall.SIGKILL} {
		t.Run(name, func(t *testing.T) {
			dir, _ := watched(t)
			put(t, dir, "../mode", "hang")
			cmd := exec.CommandContext(t.Context(), binary, "watch", "hide", "--state", "../state.json", "--", "sh", "-c", fakeAgent, "agent")
			var out bytes.Buffer
			reader, writer, err := os.Pipe()
			if err != nil {
				t.Fatal(err)
			}
			cmd.Dir, cmd.Stdout, cmd.Stderr = dir, writer, writer
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			_ = writer.Close()
			for deadline := time.Now().Add(10 * time.Second); !strings.Contains(out.String(), "hanging"); {
				if time.Now().After(deadline) {
					t.Fatalf("the agent did not start: %s", out.String())
				}
				part := make([]byte, 1024)
				n, _ := reader.Read(part)
				out.Write(part[:n])
			}
			check(t, dir).fails(t, 1, "another 'dipper watch'")
			_ = cmd.Process.Signal(signal)
			_ = cmd.Wait()
			if signal == syscall.SIGTERM && cmd.ProcessState.ExitCode() != 0 {
				t.Errorf("want a clean stop, got %v", cmd.ProcessState)
			}
			if !strings.Contains(out.String(), "every 1 min") {
				t.Errorf("want the schedule shown, got %s", out.String())
			}

			put(t, dir, "../mode", "")
			check(t, dir).succeeds(t, "")
			if ids := woken(t, dir, 2); ids[0] != ids[1] {
				t.Errorf("want the same run continued, got %v", ids)
			}
			check(t, dir)
			woken(t, dir, 2)
		})
	}
}

func TestWatchRefusesBadInput(t *testing.T) {
	dir, _ := watched(t)
	for content, want := range map[string]string{
		`{"job": "hide", "check_every_minutes": 0, "request": "x"}`:                 "from 1 to 10080",
		`{"job": "hide", "check_every_minutes": 99999999999999999, "request": "x"}`: "from 1 to 10080",
		`{"job": "hide", "check_every_minutes": 5}`:                                 `missing field "request"`,
		`{"job": "hide", "check_every_minutes": 5, "request": "x", "approve": 1}`:   `unknown field "approve"`,
		`{"job": "nope", "check_every_minutes": 5, "request": "x"}`:                 "no job at jobs/nope.json",
	} {
		writeTrigger(t, dir, content)
		check(t, dir).fails(t, 1, want)
	}
	writeTrigger(t, dir, `{"job": "hide"}`)
	dipper(t, dir, "validate").fails(t, 1, "triggers/hide.json: missing field")
	writeTrigger(t, dir, hideTrigger)
	dipper(t, dir, "validate").succeeds(t, "triggers/hide.json is valid")

	put(t, dir, "../state.json", "{")
	check(t, dir).fails(t, 1, "is damaged")
	for _, args := range [][]string{
		{"hide"},
		{"hide", "--state", "s"},
		{"hide", "--state", "s", "--"},
		{"hide", "--state", "s", "--twice", "--", "true"},
		{"hide", "--", "true"},
		{"../x", "--state", "../s", "--", "true"},
	} {
		if got := dipper(t, dir, append([]string{"watch"}, args...)...); got.code == 0 {
			t.Errorf("%v should fail, got %+v", args, got)
		}
	}
	woken(t, dir, 0)
}

func TestWatchAtSetTimes(t *testing.T) {
	dir, store := buying(t, "2000")
	put(t, dir, "../mode", "")
	if err := os.MkdirAll(filepath.Join(dir, "triggers"), 0o750); err != nil {
		t.Fatal(err)
	}
	put(t, dir, "triggers/reorder.json", `{"job": "reorder", "request": "Reorder.", "at": {"time": "07:30", "time_zone": "America/Denver", "days": ["monday", "thursday"]}}`)
	dipper(t, dir, "validate").succeeds(t, "triggers/reorder.json is valid")
	run := func() result {
		return dipper(t, dir, "watch", "reorder", "--state", "../state.json", "--once", "--", "sh", "-c", fakeAgent, "agent")
	}
	// Starting to watch doesn't run for a time that has passed.
	if got := run(); got.code != 0 || got.stdout != "" {
		t.Fatalf("want nothing to happen, got %+v", got)
	}

	// As if the computer was off for two weeks.
	put(t, dir, "../state.json", `{"seen": null, "times": "07:30 America/Denver monday thursday", "last": "`+time.Now().AddDate(0, 0, -14).UTC().Format(time.RFC3339)+`"}`)
	// The store being down doesn't use up a try.
	store.BreakAt("Orders 1")
	for range 4 {
		if got := run(); got.code != 1 || strings.Contains(got.stderr, "try") {
			t.Errorf("want no agent while the store is down, got %+v", got)
		}
	}
	store.BreakAt("")
	put(t, dir, "../mode", "fail")
	if got := run(); got.code != 1 || !strings.Contains(got.stderr, "try 1 of 3") {
		t.Errorf("want the failed run reported, got %+v", got)
	}
	put(t, dir, "../mode", "")
	run().succeeds(t, "")
	ids := woken(t, dir, 2)
	if ids[0] != ids[1] || !regexp.MustCompile(`^reorder-[0-9]{8}-1[34]3000$`).MatchString(ids[0]) {
		t.Errorf("want one run, named after 07:30 in Denver, got %v", ids)
	}
	run().succeeds(t, "")
	woken(t, dir, 2)

	// New times start afresh, and don't make up for the past either.
	put(t, dir, "triggers/reorder.json", `{"job": "reorder", "request": "Reorder.", "at": {"time": "00:00", "time_zone": "America/Denver", "days": ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]}}`)
	run().succeeds(t, "")
	woken(t, dir, 2)
}

func TestBadSchedules(t *testing.T) {
	dir := workspace(t)
	if err := os.MkdirAll(filepath.Join(dir, "triggers"), 0o750); err != nil {
		t.Fatal(err)
	}
	for at, want := range map[string]string{
		`{"time": "7am", "time_zone": "America/Denver", "days": ["monday"]}`:   "a time of day such as 07:30",
		`{"time": "07:30", "time_zone": "Denver", "days": ["monday"]}`:         "a name such as America/Denver",
		`{"time": "07:30", "time_zone": "America/Denver", "days": ["mon"]}`:    `must list days such as "monday"`,
		`{"time": "07:30", "time_zone": "America/Denver", "days": []}`:         "at least one day",
		`{"time": "07:30", "time_zone": "America/Denver", "day": ["monday"]}`:  `unknown field "at.day"`,
		`{"time": "07:30", "time_zone": "America/Denver", "days": "everyday"}`: "must be a list of texts",
	} {
		put(t, dir, "triggers/hide.json", `{"job": "hide", "request": "x", "at": `+at+`}`)
		dipper(t, dir, "validate").fails(t, 1, want)
	}
}
