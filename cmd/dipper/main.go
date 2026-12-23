// Command dipper runs repeatable business jobs from plain files.
package main

import (
	"os"

	"github.com/ask-dipper/dipper/internal/cli"
)

func main() {
	os.Exit(cli.Run(os.Args[1:], os.Stdout, os.Stderr))
}
