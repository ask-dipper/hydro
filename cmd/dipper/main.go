// Command dipper is the Dipper CLI.
package main

import (
	"os"

	"github.com/ask-dipper/dipper/internal/cli"
)

// version is set at build time by GoReleaser.
var version = "dev"

func main() {
	os.Exit(cli.Run(os.Args[1:], version, ".", os.Stdout, os.Stderr))
}
