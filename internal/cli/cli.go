// Package cli defines Dipper's commands.
package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"

	"github.com/ask-dipper/dipper/internal/routine"
	"github.com/ask-dipper/dipper/internal/workspace"
)

const usage = `Usage: dipper <command>

Commands:
  help     Show this help
  version  Print the version
`

// builtin commands always win, so routines can't use their names.
var builtin = map[string]bool{"help": true, "version": true}

// Run executes one command in the workspace at dir and returns the process
// exit code: 0 for success, 1 for failure and 2 for a command used wrongly.
func Run(args []string, version, dir string, stdout, stderr io.Writer) int {
	w := workspace.Workspace{Dir: dir}
	if len(args) == 0 {
		return help(w, stdout, stderr)
	}
	if len(args) > 1 {
		_, _ = fmt.Fprintf(stderr, "dipper %s takes nothing after it.\n", args[0])
		return 2
	}
	switch args[0] {
	case "help", "-h", "--help":
		return help(w, stdout, stderr)
	case "version", "--version":
		_, _ = fmt.Fprintln(stdout, "dipper "+version)
		return 0
	}

	r, err := w.Routine(args[0])
	if errors.Is(err, fs.ErrNotExist) {
		_, _ = fmt.Fprintf(stderr, "There is no command or routine called %q here. Run dipper help to see what there is.\n", args[0])
		return 2
	}
	if err == nil {
		err = suggest(w, r, stdout, stderr)
	}
	if err != nil {
		_, _ = fmt.Fprintln(stderr, "Error:", err)
		return 1
	}
	return 0
}

func help(w workspace.Workspace, stdout, stderr io.Writer) int {
	_, _ = fmt.Fprint(stdout, usage)
	names, err := w.RoutineNames()
	if err != nil {
		_, _ = fmt.Fprintln(stderr, "Error:", err)
		return 1
	}
	if len(names) == 0 {
		_, _ = fmt.Fprint(stdout, "\nThere are no routines in this folder.\n")
		return 0
	}
	_, _ = fmt.Fprint(stdout, "\nRoutines:\n")
	code := 0
	for _, name := range names {
		r, err := w.Routine(name)
		if builtin[name] {
			err = fmt.Errorf("routines/%s.yaml: %q is already a dipper command, so rename the file", name, name)
		}
		if err != nil {
			_, _ = fmt.Fprintln(stderr, "Error:", err)
			code = 1
			continue
		}
		_, _ = fmt.Fprintf(stdout, "  %s  %s\n", name, r.Description)
	}
	return code
}

func suggest(w workspace.Workspace, r workspace.Routine, stdout, stderr io.Writer) error {
	proposals, err := routine.Propose(context.Background(), w, r, stderr)
	if err != nil {
		return err
	}
	if len(proposals) == 0 {
		_, _ = fmt.Fprintln(stdout, "Nothing to suggest.")
		return nil
	}
	for _, p := range proposals {
		if p.Blocked != "" {
			_, _ = fmt.Fprintf(stdout, "Blocked: %s, %s to %s a day: %s.\n\n", p.Campaign, p.Current, p.Budget, p.Blocked)
		}
	}
	for _, p := range proposals {
		if p.Blocked != "" {
			continue
		}
		verb := "raise"
		if p.Budget < p.Current {
			verb = "lower"
		}
		_, _ = fmt.Fprintf(stdout, "%s: %s from %s to %s a day\n", p.Campaign, verb, p.Current, p.Budget)
		_, _ = fmt.Fprintf(stdout, "  Why:      %s\n  Expected: %s\n", p.Reason, p.Expected)
		if p.Note != "" {
			_, _ = fmt.Fprintf(stdout, "  Notes:    %s\n", p.Note)
		}
		_, _ = fmt.Fprintln(stdout)
	}
	_, _ = fmt.Fprintln(stdout, "Nothing was changed. Dipper can only suggest for now.")
	return nil
}
