// Command dipper runs repeatable business jobs from plain files.
package main

import (
	"context"
	"os"

	"github.com/ask-dipper/dipper/internal/cli"
)

func main() {
	os.Exit(cli.Run(context.Background(), os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}
