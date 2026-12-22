// Package cli defines Dipper's commands.
package cli

import (
	"fmt"
	"io"
)

const usage = `Usage: dipper <command>

Commands:
  version  Print the version
`

// Run executes one command and returns the process exit code.
func Run(args []string, version string, stdout, stderr io.Writer) int {
	if len(args) == 1 && args[0] == "version" {
		_, _ = fmt.Fprintln(stdout, "dipper "+version)
		return 0
	}
	_, _ = fmt.Fprint(stderr, usage)
	return 2
}
