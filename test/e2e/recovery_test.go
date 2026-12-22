package e2e

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ask-dipper/dipper/internal/cli"
	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/jsonfile"
	"github.com/ask-dipper/dipper/internal/query"
	"github.com/ask-dipper/dipper/internal/routine"
	"github.com/ask-dipper/dipper/internal/state"
	"github.com/ask-dipper/dipper/internal/workspace"
)

// The subprocess stops at the two boundaries that a normal CLI run can't
// choose. Never add a crash switch to the shipped command for this test.
func TestInterruptedChange(t *testing.T) {
	if phase := os.Getenv("DIPPER_TEST_CRASH_PHASE"); phase != "" {
		interruptedWriter(t, phase)
		return
	}
	for _, phase := range []string{"before", "after", "replaced"} {
		t.Run(phase, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.CopyFS(dir, os.DirFS("fixtures/interrupted")); err != nil {
				t.Fatal(err)
			}
			root, err := os.OpenRoot(dir)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = root.Close() }()
			run := func(code int, want string, args ...string) {
				t.Helper()
				var buf bytes.Buffer
				got := (cli.Env{Dir: dir, Stdout: &buf, Stderr: &buf}).Run(args)
				if got != code || !strings.Contains(buf.String(), want) {
					t.Fatalf("%v: exit %d: %s", args, got, buf.String())
				}
			}
			read := func() []byte {
				t.Helper()
				b, err := root.ReadFile("things.json")
				if err != nil {
					t.Fatal(err)
				}
				return b
			}
			before := read()
			run(0, "Waiting for you: 2", "adjust")
			// A second approval must not sit behind another writer with a stale
			// copy of its limits, and checking must not interrupt a live writer.
			held, err := jsonfile.Lock(dir)
			if err != nil {
				t.Fatal(err)
			}
			run(1, "in progress", "approvals", "--check", "1")
			run(1, "in progress", "approve", "1")
			run(1, "in progress", "check", "1")
			def, err := root.ReadFile("routines/adjust.yaml")
			if err != nil {
				t.Fatal(err)
			}
			if err := root.WriteFile("routines/adjust.yaml", append(bytes.Clone(def), []byte("limits: { size: { max: 2 } }\n")...), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := held.Close(); err != nil {
				t.Fatal(err)
			}
			run(1, "most allowed is 2", "approve", "1")
			if err := root.WriteFile("routines/adjust.yaml", def, 0o600); err != nil {
				t.Fatal(err)
			}
			binary, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			cmd := exec.CommandContext(t.Context(), binary, "-test.run=^TestInterruptedChange$") //nolint:gosec // same test binary
			cmd.Dir = dir
			cmd.Env = []string{"DIPPER_TEST_CRASH_PHASE=" + phase}
			output, err := cmd.CombinedOutput()
			var exit *exec.ExitError
			if !errors.As(err, &exit) || exit.ExitCode() != 77 {
				t.Fatalf("child failed: %s: %v", output, err)
			}
			atCrash := read()
			if (phase == "before") != bytes.Equal(atCrash, before) {
				t.Fatal("incorrect setup at interruption")
			}
			run(0, "#1  Unknown", "history")
			run(0, "At approval, size over 7 days: 0 + 3 = 3 (limit 10)", "history", "1")
			run(0, "Use dipper check 1", "history", "1")
			run(1, "Use dipper check 1 first", "follow-up", "1", "--actual", "it looks fine")
			run(0, "No completed changes", "follow-up")
			run(1, "won't be sent again", "approve", "1")
			run(1, "unresolved change", "approvals", "--check", "2")
			run(1, "unresolved change", "approve", "2")
			if phase == "replaced" {
				// Same bytes, unrelated file. Never infer success just by inspecting values.
				if err := root.WriteFile("copy.json", atCrash, 0o600); err != nil {
					t.Fatal(err)
				}
				if err := root.Rename("copy.json", "things.json"); err != nil {
					t.Fatal(err)
				}
				run(1, "outcome is unknown", "check", "1")
				run(1, "unresolved change", "approve", "2")
				run(2, "--reason", "check", "1", "--confirm", "made")
				run(2, "--reason", "check", "1", "--confirm", "made", "--reason", " ")
				run(0, "was made", "check", "1", "--confirm", "made", "--reason", "verified original file before replacement")
				run(0, "Manually confirmed made: verified original file", "history", "1")
			} else {
				run(1, "has a verifiable receipt", "check", "1", "--confirm", "made", "--reason", "guess")
				// Recovery must still work with the original definitions removed.
				if err := root.Rename("connections", "saved"); err != nil {
					t.Fatal(err)
				}
				if phase == "before" {
					run(0, "was not made", "check", "1")
					run(0, "Result: Failed (checked by", "history", "1")
					run(1, "already approved, but the change failed", "approve", "1")
					run(1, "#1: Failed", "follow-up", "1", "--actual", "later")
				} else {
					run(0, "was made", "check", "1")
					run(0, "Result: Made (checked by", "history", "1")
					run(0, "Follow-up recorded", "follow-up", "1", "--actual", "later")
				}
				if err := root.Rename("saved", "connections"); err != nil {
					t.Fatal(err)
				}
			}
			run(0, "At approval, size over 7 days: 0 + 3 = 3 (limit 10)", "history", "1")
			run(0, "no interrupted change", "check", "1")
			run(1, "record cannot be changed", "check", "1", "--confirm", "not-made", "--reason", "mistake")
			run(1, "already approved", "approve", "1")
			if !bytes.Equal(read(), atCrash) {
				t.Fatal("checking or re-approving rewrote the destination")
			}
			run(0, "Recorded as #2", "approve", "2")
			entries, err := os.ReadDir(filepath.Join(dir, ".dipper"))
			if err != nil {
				t.Fatal(err)
			}
			for _, entry := range entries {
				if strings.HasSuffix(entry.Name(), ".witness") || strings.HasSuffix(entry.Name(), ".ready") {
					t.Fatal("receipt was not cleaned up")
				}
			}
		})
	}
}

func interruptedWriter(t *testing.T, phase string) {
	t.Helper()
	ctx := t.Context()
	store, err := state.Open(ctx, ".")
	if err != nil {
		t.Fatal(err)
	}
	p, err := store.Get(ctx, 1)
	if err != nil {
		t.Fatal(err)
	}
	w := workspace.Workspace{Dir: "."}
	definition, err := w.Routine(p.Routine)
	if err != nil {
		t.Fatal(err)
	}
	plan, err := routine.Prepare(w, definition)
	if err != nil {
		t.Fatal(err)
	}
	journal, err := jsonfile.Lock(".")
	if err != nil {
		t.Fatal(err)
	}
	receipt, err := journal.Stage(plan.File)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Start(ctx, p.ID, "test", state.Attempt{Destination: plan.File, Receipt: receipt.ID, FileInput: p.Input}, plan.Limits.Totals()); err != nil {
		t.Fatal(err)
	}
	if phase != "before" {
		receipt.BeforePublish = func(before, after []byte) error {
			return store.TrackFileEdit(ctx, p.ID, receipt.ID, query.Digest(before), query.Digest(after))
		}
		var set item.Item
		if err := item.Decode([]byte(p.Set), &set); err != nil {
			t.Fatal(err)
		}
		if err := plan.Items.Update(receipt, p.Name, set, func(item.Item) error { return nil }); err != nil {
			t.Fatal(err)
		}
	}
	os.Exit(77) // no completion record or cleanup
}
