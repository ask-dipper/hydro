// Package cli implements the dipper commands.
package cli

import (
	"errors"
	"fmt"
	"io"
)

// Exit codes returned by Run.
const (
	exitOK     = 0
	exitFailed = 1
	exitUsage  = 2
)

const usage = `Dipper runs repeatable business jobs from plain files.

Usage:
  dipper <command>

Commands:
  init      Create ` + configFile + ` in the current directory, keeping any existing one
  validate  Check ` + configFile + ` in the current directory
  help      Show this help
`

// usageError means the command line was wrong, so nothing was attempted.
type usageError string

func (e usageError) Error() string { return string(e) }

// Run executes one command in the current directory and returns its exit code.
// Results go to stdout. Errors and usage hints go to stderr.
func Run(args []string, stdout, stderr io.Writer) int {
	err := dispatch(args, stdout)
	if err == nil {
		return exitOK
	}
	_, _ = fmt.Fprintf(stderr, "dipper: %v\n", err)
	if _, ok := errors.AsType[usageError](err); ok {
		_, _ = fmt.Fprintln(stderr, "Run 'dipper --help' for usage.")
		return exitUsage
	}
	return exitFailed
}

func dispatch(args []string, stdout io.Writer) error {
	if len(args) == 0 {
		return usageError("no command given")
	}
	var command func(io.Writer) error
	switch args[0] {
	case "help", "--help", "-h":
		command = help
	case "init":
		command = initWorkspace
	case "validate":
		command = validateWorkspace
	default:
		return usageError(fmt.Sprintf("unknown command %q", args[0]))
	}
	if len(args) == 2 && (args[1] == "--help" || args[1] == "-h") {
		return help(stdout)
	}
	if len(args) > 1 {
		return usageError(fmt.Sprintf("%s takes no arguments, got %q", args[0], args[1]))
	}
	return command(stdout)
}

func help(stdout io.Writer) error {
	_, err := io.WriteString(stdout, usage)
	return err
}
