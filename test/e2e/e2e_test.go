// Package e2e runs the scripts in testdata against the dipper command.
package e2e

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/rogpeppe/go-internal/testscript"

	"github.com/ask-dipper/dipper/internal/cli"
)

func TestMain(m *testing.M) {
	testscript.Main(m, map[string]func(){
		"dipper": func() { os.Exit(cli.Run(os.Args[1:], "test", ".", os.Stdout, os.Stderr)) },
	})
}

func TestScripts(t *testing.T) {
	testscript.Run(t, testscript.Params{
		Dir:   "testdata",
		Setup: copyExamples,
	})
}

// copyExamples gives each script its own copy of the examples. It takes only
// files Git tracks, so trying things out in examples/ doesn't break the tests.
func copyExamples(env *testscript.Env) error {
	cmd := exec.CommandContext(context.Background(), "git", "ls-files", "-z", "examples")
	cmd.Dir = "../.."
	out, err := cmd.Output()
	if err != nil {
		return fmt.Errorf("listing examples: %w", err)
	}
	for path := range strings.SplitSeq(strings.TrimSuffix(string(out), "\x00"), "\x00") {
		b, err := os.ReadFile(filepath.Join("../..", path))
		if err != nil {
			return err
		}
		to := filepath.Join(env.WorkDir, path)
		if err := os.MkdirAll(filepath.Dir(to), 0o750); err != nil {
			return err
		}
		if err := os.WriteFile(to, b, 0o600); err != nil { //nolint:gosec // the paths come from Git
			return err
		}
	}
	return nil
}
