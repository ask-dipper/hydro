// Command dipper is the Dipper CLI.
package main

import (
	"os"

	"github.com/ask-dipper/dipper/internal/cli"
)

// version is set at build time by GoReleaser.
var version = "dev"

func main() {
	env := cli.Env{Version: version, Dir: ".", Stdin: os.Stdin, Stdout: os.Stdout, Stderr: os.Stderr}
	os.Exit(env.Run(os.Args[1:]))
}
