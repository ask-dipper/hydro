// Package cli defines Dipper's commands.
package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"strconv"
	"strings"

	"github.com/ask-dipper/dipper/internal/workspace"
)

const usage = `Usage: dipper <command>

Commands:
  validate                           Check workspace definitions offline
  validate --uses <path>             List definitions that depend on a file
  connect <type> [--name <name>]     Set up read-only access (simulation)
                                     Add --live [--reads <list>] for a real account
  connections                        List connections offline
  query <name> [--file <path>]       Run a saved query or query a connection
  query <name> --view <view>         Read a published view
                                     Optional period: --from <date> --to <date>
  sync <name>                        Save a complete local version
                                     Dated sync: --from <date> --to <date>
  syncs [name]                       Show refreshes and retained versions
  data <name> [--version <number>]   Read a stored version
  data <name> --compare <old> <new>  Compare two stored versions
                                     Add --values for keys and changed fields
  model <name> [--allow-python]      Calculate a shared result
                                     Only allow Python code you trust
  models                             List models without reading data
  check <number>                     Check an interrupted change without repeating it
  history [number]                   See what happened and why
  follow-up [number]                 Compare expectations with later reports
                                     Add --actual <text> [--source <text>]
  lesson <number>                    Review advice from a follow-up
                                     --accept <report> [--text <text>] or --retire <report>
  lessons                            List active lessons
  approvals                          List the changes waiting for you
  approvals --check <number>         Recheck one suggestion without approving
  approve <number>                   Approve a change and make it
  reject <number> [--reason <text>]  Say no to a change
  help                               Show this help
  version                            Print the version
`

// builtin commands always win, so routines can't use their names.
var builtin = map[string]bool{
	"validate": true, "connect": true, "connections": true, "query": true,
	"sync": true, "syncs": true, "data": true, "model": true, "models": true,
	"check": true, "history": true, "follow-up": true, "lesson": true, "lessons": true,
	"approvals": true, "approve": true, "reject": true, "help": true, "version": true,
}

// Env is what a command runs with.
type Env struct {
	Version string
	Dir     string // the workspace
	Stdin   *os.File
	Stdout  io.Writer
	Stderr  io.Writer
}

// Run executes one command and returns the process exit code: 0 for success,
// 1 for failure and 2 for a command used wrongly.
func (e Env) Run(args []string) int {
	ctx := context.Background()
	name := "help"
	if len(args) > 0 {
		name, args = args[0], args[1:]
	}
	switch name {
	case "validate":
		if len(args) == 0 {
			return e.result(e.validate(ctx, ""))
		}
		if len(args) == 2 && args[0] == "--uses" && args[1] != "" {
			return e.result(e.validate(ctx, args[1]))
		}
		return e.misused("Use dipper validate or dipper validate --uses models/example.yaml")
	case "model":
		return e.model(ctx, args)
	case "sync":
		return e.sync(ctx, args)
	case "syncs":
		return e.syncs(ctx, args)
	case "data":
		return e.data(ctx, args)
	case "check":
		return e.check(ctx, args)
	case "history":
		return e.history(ctx, args)
	case "follow-up":
		return e.followUp(ctx, args)
	case "lesson":
		return e.lesson(ctx, args)
	case "query":
		return e.query(ctx, args)
	case "connect":
		if len(args) == 0 {
			return e.misused(connectUsage)
		}
		connection, live, named := args[0], false, false
		var reads []string
		for i := 1; i < len(args); i++ {
			switch {
			case args[i] == "--live" && !live:
				live = true
			case args[i] == "--reads" && reads == nil && i+1 < len(args):
				i++
				reads = strings.Split(args[i], ",")
			case args[i] == "--name" && !named && i+1 < len(args):
				i++
				connection, named = args[i], true
			default:
				return e.misused(connectUsage)
			}
		}
		if reads != nil && !live {
			return e.misused(connectUsage)
		}
		return e.result(e.connect(ctx, args[0], connection, live, reads))
	case "approvals":
		if len(args) == 0 {
			return e.result(e.approvals(ctx))
		}
		if len(args) == 2 && args[0] == "--check" {
			if id, ok := number(args[1:]); ok {
				return e.result(e.checkWaiting(ctx, id))
			}
		}
		return e.misused("Use dipper approvals or dipper approvals --check 2")
	case "approve":
		id, ok := number(args)
		if !ok || len(args) != 1 {
			return e.misused("Use it like this: dipper approve 2")
		}
		return e.result(e.approve(ctx, id))
	case "reject":
		id, ok := number(args)
		why := ""
		if len(args) == 3 && args[1] == "--reason" {
			why = args[2]
		} else if len(args) != 1 {
			ok = false
		}
		if !ok {
			return e.misused(`Use it like this: dipper reject 2 --reason "too soon"`)
		}
		return e.result(e.reject(ctx, id, why))
	}

	if len(args) > 0 {
		return e.misused(fmt.Sprintf("dipper %s takes nothing after it.", name))
	}
	switch name {
	case "help", "-h", "--help":
		return e.help()
	case "version", "--version":
		e.printf("dipper %s\n", e.Version)
		return 0
	case "connections":
		return e.result(e.connections())
	case "models":
		return e.result(e.models(ctx))
	case "lessons":
		return e.result(e.lessons(ctx))
	}

	r, err := workspace.Workspace{Dir: e.Dir}.Routine(name)
	if errors.Is(err, fs.ErrNotExist) {
		return e.misused(fmt.Sprintf("There is no command or routine called %q here. Run dipper help to see what there is.", name))
	}
	if err != nil {
		return e.result(err)
	}
	return e.result(e.suggest(ctx, name, r))
}

func number(args []string) (int64, bool) {
	if len(args) == 0 {
		return 0, false
	}
	id, err := strconv.ParseInt(args[0], 10, 64)
	return id, err == nil && id > 0
}

func (e Env) misused(message string) int {
	_, _ = fmt.Fprintln(e.Stderr, message)
	return 2
}

func (e Env) result(err error) int {
	if err != nil {
		_, _ = fmt.Fprintln(e.Stderr, "Error:", cleanLines(err.Error()))
		return 1
	}
	return 0
}

func (e Env) help() int {
	_, _ = fmt.Fprint(e.Stdout, usage)
	w := workspace.Workspace{Dir: e.Dir}
	names, err := w.RoutineNames()
	if err != nil {
		return e.result(err)
	}
	if len(names) == 0 {
		e.printf("\nThere are no routines in this folder.\n")
		return 0
	}
	e.printf("\nRoutines:\n")
	code := 0
	for _, name := range names {
		r, err := w.Routine(name)
		if builtin[name] {
			err = fmt.Errorf("routines/%s.yaml: %q is already a dipper command, so rename the file", name, name)
		}
		if err != nil {
			code = e.result(err)
			continue
		}
		e.printf("  %s  %s\n", name, r.Description)
	}
	return code
}
