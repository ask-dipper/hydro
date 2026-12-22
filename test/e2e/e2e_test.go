// Package e2e runs the scripts in testdata against the dipper command.
package e2e

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/rogpeppe/go-internal/testscript"
	"github.com/zalando/go-keyring"

	"github.com/ask-dipper/dipper/internal/cli"
)

func TestMain(m *testing.M) {
	testscript.Main(m, map[string]func(){
		"dipper": func() {
			keyring.MockInit() // never use the developer's keychain
			env := cli.Env{Version: "test", Dir: ".", Stdin: os.Stdin, Stdout: os.Stdout, Stderr: os.Stderr}
			os.Exit(env.Run(os.Args[1:]))
		},
	})
}

func TestScripts(t *testing.T) {
	testscript.Run(t, testscript.Params{
		Dir:  "testdata",
		Cmds: map[string]func(*testscript.TestScript, bool, []string){"atterminal": atTerminal},
		// Every script gets its own copy of the examples.
		Setup: func(env *testscript.Env) error {
			return os.CopyFS(filepath.Join(env.WorkDir, "examples"), os.DirFS("../../examples"))
		},
	})
}
