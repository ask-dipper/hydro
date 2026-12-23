// Package cli implements the dipper commands.
package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"

	"github.com/ask-dipper/dipper/internal/broker"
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
  validate             Check ` + configFile + ` and every file in ` + jobsDir + `/ and ` + triggersDir + `/
  inspect jobs         List the jobs you can run, and what each one does
  inspect store        Show what the store connection allows
  inspect agent        Show which tools this agent may use, and its spending limit
  read stock           Show stock by variant and location
  read sales --days N  Show what sold on each of the last N whole days
  run JOB --preview    Show what ` + jobsDir + `/JOB.json would change, and why
  run JOB              Save each change it suggests as a proposal, without making it
  run JOB --request ID  Do the same, but answer a repeat of this request with the first answer
  run JOB --changes FILE
                       Propose an order with some quantities of your own. FILE, or - for
                       stdin, is JSON: {"SKU": {"quantity": 5, "why": "reason"}}
  show ID              Show a saved proposal and its evidence
  watch TRIGGER --state FILE [--once] -- COMMAND
                       Run COMMAND with a run ID and the trigger's request, either at
                       the times in ` + triggersDir + `/TRIGGER.json or when a check finds that
                       the job would change something new. FILE remembers what it has
                       woken for

For the store's owner:
  serve --shop URL --collection ID --records FOLDER [--agents FOLDER] [--allow-removals]
        [--order-budget AMOUNT] [--app-login]
                       Read an access token from stdin, then read the store and
                       save proposals until stopped. Agents and their tools are
                       listed in ` + broker.AgentsFile + ` in the records folder. Each gets
                       a connection at NAME/dipper.sock in the agents folder.
                       Without --allow-removals, nothing can change the store.
                       With --order-budget, orders up to that cost can be proposed.
                       With --app-login, stdin is a Shopify app's CLIENT_ID:SECRET, and
                       serve renews the token by itself
  list --records FOLDER
                       List what is waiting for the owner
  show ID --records FOLDER
  approve ID --records FOLDER
  reject ID --records FOLDER [--because REASON]
                       Review a proposal. The answer is final. Only the account
                       running serve can do this
  apply ID --records FOLDER
                       Make an approved change, or write an approved order to a file,
                       if the stock still justifies it.
                       It is sent once, so repeating this only checks the outcome

  help                 Show this help
`

// usageError means the command line was wrong, so nothing was attempted.
type usageError string

func (e usageError) Error() string { return string(e) }

// Run executes one command in the current directory and returns its exit code.
// Results go to stdout. Errors and usage hints go to stderr.
func Run(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	err := dispatch(ctx, args, stdin, stdout, stderr)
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

func dispatch(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer) error {
	if len(args) == 0 {
		return usageError("no command given")
	}
	name, rest := args[0], args[1:]
	switch name {
	case "help", "--help", "-h", "init", "validate", "inspect", "read", "run", "show", "approve", "reject", "apply", "serve", "watch", "list":
	default:
		return usageError(fmt.Sprintf("unknown command %q", name))
	}
	if len(rest) > 0 && (rest[len(rest)-1] == "--help" || rest[len(rest)-1] == "-h") {
		return help(stdout)
	}
	switch name {
	case "serve":
		return serveStore(ctx, rest, stdin, stdout)
	case "list":
		if len(rest) != 2 || rest[0] != "--records" || rest[1] == "" {
			return usageError("list needs --records FOLDER")
		}
		return listWaiting(ctx, rest[1], stdout)
	case "watch":
		return watch(ctx, rest, stdout, stderr)
	case "inspect":
		switch {
		case slices.Equal(rest, []string{"jobs"}):
			return inspectJobs(stdout)
		case slices.Equal(rest, []string{"store"}):
			return inspectStore(ctx, stdout)
		case slices.Equal(rest, []string{"agent"}):
			return inspectAgent(ctx, stdout)
		}
		return usageError("inspect needs one thing to inspect: jobs, store or agent")
	case "read":
		switch {
		case slices.Equal(rest, []string{"stock"}):
			return readStock(ctx, stdout)
		case len(rest) == 3 && rest[0] == "sales" && rest[1] == "--days":
			return readSales(ctx, rest[2], stdout)
		}
		return usageError("read needs one thing to read: stock, or sales --days N")
	case "run":
		preview := false
		values, ok := options(rest, "--request", "--changes")
		if len(rest) == 2 && rest[1] == "--preview" {
			preview, ok = true, true
		}
		switch {
		case !ok:
			return usageError("run needs a job name, then --preview, or optionally --request ID and --changes FILE")
		case preview:
			return previewJob(ctx, rest[0], stdout)
		}
		return proposeJob(ctx, rest[0], values["--request"], values["--changes"], stdin, stdout)
	case "show", "approve", "reject", "apply":
		allowed := []string{"--records"}
		if name == "reject" {
			allowed = append(allowed, "--because")
		}
		values, ok := options(rest, allowed...)
		if !ok {
			return usageError(name + " needs one proposal ID, then optionally " + strings.Join(allowed, " and "))
		}
		records := values["--records"]
		switch name {
		case "approve":
			return decideProposal(ctx, name, broker.Approved, rest[0], records, "", stdout)
		case "reject":
			return decideProposal(ctx, name, broker.Rejected, rest[0], records, values["--because"], stdout)
		case "apply":
			return applyProposal(ctx, rest[0], records, stdout)
		}
		return showProposal(ctx, rest[0], records, stdout)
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

// options reads what follows a command's one argument, as pairs of a name and a
// value. Each can be given once, in any order.
func options(args []string, allowed ...string) (map[string]string, bool) {
	values := map[string]string{}
	if len(args) == 0 || args[0] == "" || len(args)%2 == 0 {
		return nil, false
	}
	for pair := range slices.Chunk(args[1:], 2) {
		if _, repeated := values[pair[0]]; repeated || !slices.Contains(allowed, pair[0]) || pair[1] == "" {
			return nil, false
		}
		values[pair[0]] = pair[1]
	}
	return values, true
}

func help(stdout io.Writer) error {
	_, err := io.WriteString(stdout, usage)
	return err
}
