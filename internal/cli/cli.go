// Package cli implements the dipper commands.
package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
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

In a workspace folder:
  init                 Create ` + configFile + `, keeping any existing one
  validate             Check ` + configFile + ` and every file in ` + jobsDir + `/
  inspect store        Show what the store connection allows
  read stock           Show stock by variant and location
  run JOB --preview    Show what ` + jobsDir + `/JOB.json would change, and why

For the store's owner:
  serve --shop URL --collection ID --socket PATH
                       Read an access token from stdin, then answer read-only
                       requests from workspaces until stopped

  help                 Show this help
`

// usageError means the command line was wrong, so nothing was attempted.
type usageError string

func (e usageError) Error() string { return string(e) }

// Run executes one command in the current directory and returns its exit code.
// Results go to stdout. Errors and usage hints go to stderr.
func Run(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	err := dispatch(ctx, args, stdin, stdout)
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

func dispatch(ctx context.Context, args []string, stdin io.Reader, stdout io.Writer) error {
	if len(args) == 0 {
		return usageError("no command given")
	}
	name, rest := args[0], args[1:]
	switch name {
	case "help", "--help", "-h", "init", "validate", "inspect", "read", "run", "serve":
	default:
		return usageError(fmt.Sprintf("unknown command %q", name))
	}
	if len(rest) > 0 && (rest[len(rest)-1] == "--help" || rest[len(rest)-1] == "-h") {
		return help(stdout)
	}
	switch name {
	case "serve":
		return serveStore(ctx, rest, stdin, stdout)
	case "inspect":
		if !slices.Equal(rest, []string{"store"}) {
			return usageError("inspect needs one thing to inspect: store")
		}
		return inspectStore(ctx, stdout)
	case "read":
		if !slices.Equal(rest, []string{"stock"}) {
			return usageError("read needs one thing to read: stock")
		}
		return readStock(ctx, stdout)
	case "run":
		if len(rest) != 2 || rest[1] != "--preview" {
			return usageError("run needs a job name followed by --preview; making changes is not supported yet")
		}
		return previewJob(ctx, rest[0], stdout)
	}
	if len(rest) > 0 {
		return usageError(fmt.Sprintf("%s takes no arguments, got %q", name, rest[0]))
	}
	switch name {
	case "init":
		return initWorkspace(stdout)
	case "validate":
		return validateWorkspace(stdout)
	default:
		return help(stdout)
	}
}

func help(stdout io.Writer) error {
	_, err := io.WriteString(stdout, usage)
	return err
}
