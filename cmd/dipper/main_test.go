package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

var binary string

// TestMain builds the real binary once, so every test goes through the CLI.
func TestMain(m *testing.M) {
	os.Exit(buildAndRun(m))
}

func buildAndRun(m *testing.M) int {
	dir, err := os.MkdirTemp("", "dipper-test-")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	defer func() { _ = os.RemoveAll(dir) }()
	binary = filepath.Join(dir, "dipper")
	build := exec.CommandContext(context.Background(), "go", "build", "-o", binary, ".") //nolint:gosec // The only variable is a temporary path made above.
	if out, err := build.CombinedOutput(); err != nil {
		fmt.Fprintf(os.Stderr, "build dipper: %v\n%s", err, out)
		return 1
	}
	return m.Run()
}

type result struct {
	code           int
	stdout, stderr string
}

func dipper(t *testing.T, dir string, args ...string) result {
	t.Helper()
	var stdout, stderr bytes.Buffer
	cmd := exec.CommandContext(t.Context(), binary, args...) //nolint:gosec // Runs the binary built above with arguments from these tests.
	cmd.Dir, cmd.Stdout, cmd.Stderr = dir, &stdout, &stderr
	if err := cmd.Run(); err != nil {
		if _, ok := errors.AsType[*exec.ExitError](err); !ok {
			t.Fatal(err)
		}
	}
	return result{cmd.ProcessState.ExitCode(), stdout.String(), stderr.String()}
}

func (r result) succeeds(t *testing.T, stdout string) {
	t.Helper()
	if r.code != 0 || !strings.Contains(r.stdout, stdout) || r.stderr != "" {
		t.Errorf("want success with stdout containing %q, got %+v", stdout, r)
	}
}

func (r result) fails(t *testing.T, code int, stderr ...string) {
	t.Helper()
	if r.code != code || r.stdout != "" {
		t.Errorf("want exit %d and empty stdout, got %+v", code, r)
	}
	for _, want := range stderr {
		if !strings.Contains(r.stderr, want) {
			t.Errorf("stderr should contain %q, got %q", want, r.stderr)
		}
	}
}

func writeConfig(t *testing.T, dir, content string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, "dipper.json"), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func readConfig(t *testing.T, dir string) string {
	t.Helper()
	raw, err := fs.ReadFile(os.DirFS(dir), "dipper.json")
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func TestHelp(t *testing.T) {
	for _, args := range [][]string{{"--help"}, {"-h"}, {"help"}, {"init", "--help"}} {
		dir := t.TempDir()
		dipper(t, dir, args...).succeeds(t, "Usage:")
		if entries, err := os.ReadDir(dir); err != nil || len(entries) != 0 {
			t.Errorf("%q should not create files, got %v, %v", args, entries, err)
		}
	}
}

func TestUsageErrors(t *testing.T) {
	dir := t.TempDir()
	dipper(t, dir).fails(t, 2, "no command given", "dipper --help")
	dipper(t, dir, "hied").fails(t, 2, `unknown command "hied"`, "dipper --help")
	dipper(t, dir, "init", "shop").fails(t, 2, `init takes no arguments, got "shop"`)
}

func TestInitThenValidate(t *testing.T) {
	dir := t.TempDir()
	dipper(t, dir, "init").succeeds(t, "Created dipper.json")
	dipper(t, dir, "validate").succeeds(t, "dipper.json is valid")

	// Everything init writes may be committed, so it must be only the config.
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Errorf("init should create one file, got %v", entries)
	}
	if got, want := readConfig(t, dir), "{\n  \"version\": 1\n}\n"; got != want {
		t.Errorf("config = %q, want %q", got, want)
	}
}

func TestInitKeepsEdits(t *testing.T) {
	// An unfinished edit is still the owner's work.
	for _, edited := range []string{"{ \"version\": 1 }\n", "{ \"version\": ", ""} {
		dir := t.TempDir()
		dipper(t, dir, "init").succeeds(t, "Created")
		writeConfig(t, dir, edited)
		dipper(t, dir, "init").succeeds(t, "left unchanged")
		if got := readConfig(t, dir); got != edited {
			t.Errorf("init changed %q to %q", edited, got)
		}
	}
}

func TestValidateRejects(t *testing.T) {
	for name, test := range map[string]struct {
		config string
		want   []string
	}{
		"unknown field":     {`{"version": 1, "colour": "blue"}`, []string{`unknown field "colour"`}},
		"every problem":     {`{"Version": 1, "colour": "blue"}`, []string{`missing field "version"`, `unknown field "Version"`, `unknown field "colour"`}},
		"newer version":     {`{"version": 2}`, []string{`field "version" must be the number 1`}},
		"version as text":   {`{"version": "1"}`, []string{`field "version" must be the number 1`}},
		"null version":      {`{"version": null}`, []string{`field "version" must be the number 1`}},
		"repeated field":    {"{\"version\": 1,\n\"version\": 1}", []string{`dipper.json:2: field "version" appears more than once`}},
		"syntax":            {"{\n  \"version\": oops\n}", []string{"dipper.json:2: not valid JSON"}},
		"trailing text":     {`{"version": 1} extra`, []string{"not valid JSON"}},
		"empty":             {"", []string{"not valid JSON"}},
		"array":             {`[1]`, []string{"must contain a JSON object"}},
		"null":              {`null`, []string{"must contain a JSON object"}},
		"control in a name": {`{"version": 1, "\u001b[2J": 1}`, []string{`unknown field "\x1b[2J"`}},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			writeConfig(t, dir, test.config)
			dipper(t, dir, "validate").fails(t, 1, test.want...)
		})
	}
}

func TestValidateNeverRepeatsValues(t *testing.T) {
	const pasted = "invented-value"
	for _, config := range []string{
		`{"version": 1, "token": "` + pasted + `"}`,
		`{"version": "` + pasted + `"}`,
		`{"version": 1, "token": ` + pasted + `}`,
		`"` + pasted + `"`,
	} {
		dir := t.TempDir()
		writeConfig(t, dir, config)
		got := dipper(t, dir, "validate")
		got.fails(t, 1, "dipper.json")
		if strings.Contains(got.stderr, pasted) {
			t.Errorf("stderr repeats a value: %q", got.stderr)
		}
	}
}

func TestValidateWithoutConfig(t *testing.T) {
	dipper(t, t.TempDir(), "validate").fails(t, 1, "no dipper.json", "workspace folder", "dipper init")
}

func TestInitRejectsUnusableConfig(t *testing.T) {
	for name, create := range map[string]func(path string) error{
		"directory":   func(path string) error { return os.Mkdir(path, 0o700) },
		"broken link": func(path string) error { return os.Symlink("missing", path) },
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "dipper.json")
			if err := create(path); err != nil {
				t.Fatal(err)
			}
			dipper(t, dir, "init").fails(t, 1, "dipper.json exists but is not a usable file")
			if _, err := os.Lstat(path); err != nil {
				t.Errorf("init should leave the existing path alone: %v", err)
			}
		})
	}
}

func TestInitKeepsLinkedConfig(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "shared.json"), []byte("{\"version\": 1}"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("shared.json", filepath.Join(dir, "dipper.json")); err != nil {
		t.Fatal(err)
	}
	dipper(t, dir, "init").succeeds(t, "left unchanged")
	dipper(t, dir, "validate").succeeds(t, "dipper.json is valid")
}

func TestInitReportsWriteFailure(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores directory permissions")
	}
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o500); err != nil { //nolint:gosec // A directory needs its execute bit.
		t.Fatal(err)
	}
	dipper(t, dir, "init").fails(t, 1, "dipper.json", "permission denied")
}

func TestInitRemovesPartialConfig(t *testing.T) {
	dir := t.TempDir()
	// A zero file-size limit lets init create the file but not write to it.
	cmd := exec.CommandContext(t.Context(), "sh", "-c", `trap '' XFSZ; ulimit -f 0; exec "$0" init`, binary) //nolint:gosec // Runs the binary built above.
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != 1 || !strings.Contains(string(out), "write dipper.json") {
		t.Fatalf("want exit 1 from a failed write, got %v: %s", err, out)
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 0 {
		t.Errorf("init should remove its partial file, got %v, %v", entries, err)
	}
	dipper(t, dir, "init").succeeds(t, "Created")
}

func TestInspectJobs(t *testing.T) {
	dir := t.TempDir()
	dipper(t, dir, "inspect", "jobs").fails(t, 1, "no dipper.json")
	dipper(t, dir, "init").succeeds(t, "Created")
	dipper(t, dir, "inspect", "jobs").succeeds(t, "There are no jobs in jobs/.")
	dipper(t, dir, "inspect", "nothing").fails(t, 2, "jobs, store or agent")

	dir = workspace(t)
	dipper(t, dir, "inspect", "jobs").succeeds(t, "hide: remove sold-out products from gid://shopify/Collection/1001 (max_available 0, keep_preorders true)\n")
	dipper(t, dir, "run", "remove", "--preview").fails(t, 1, "no job at jobs/remove.json", "dipper inspect jobs")
	writeJob(t, dir, `{}`)
	dipper(t, dir, "inspect", "jobs").fails(t, 1, "jobs/hide.json")
}
