package cli

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/ask-dipper/dipper/internal/broker"
	"github.com/ask-dipper/dipper/internal/shopify"
	"github.com/ask-dipper/dipper/internal/stock"
)

// serveStore runs in the owner's terminal. The token arrives on stdin so that
// it never appears in arguments, the environment or a workspace file.
func serveStore(ctx context.Context, args []string, stdin io.Reader, stdout io.Writer) error {
	flags := flag.NewFlagSet("serve", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	shop := flags.String("shop", "", "")
	collection := flags.String("collection", "", "")
	folder := flags.String("records", "", "")
	agentsFolder := flags.String("agents", "", "")
	removals := flags.Bool("allow-removals", false, "")
	appLogin := flags.Bool("app-login", false, "")
	budget := flags.Uint("order-budget", 0, "")
	if err := flags.Parse(args); err != nil {
		return usageError("serve: " + err.Error())
	}
	if flags.NArg() > 0 || *shop == "" || *collection == "" || *folder == "" {
		return usageError("serve needs --shop, --collection and --records, then optionally --agents, --app-login, --allow-removals and --order-budget")
	}
	if *budget > maxBudget {
		return usageError(fmt.Sprintf("--order-budget can be at most %d", maxBudget))
	}
	token, err := readToken(stdin)
	if err != nil {
		return err
	}
	connect := shopify.New
	if *appLogin {
		connect = shopify.NewWithLogin
	}
	store, err := connect(*shop, *collection, token, *removals)
	if err != nil {
		return usageError(err.Error())
	}

	ctx, stop := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
	defer stop()
	connection, err := store.Connection(ctx)
	if err != nil {
		return err
	}
	records, err := broker.OpenRecords(*folder)
	if err != nil {
		return err
	}
	defer func() { _ = records.Close() }()
	records.AllowOrders(int(*budget) * 100)
	allowed, err := records.Agents()
	if err != nil {
		return err
	}
	if (len(allowed) > 0) != (*agentsFolder != "") {
		return fmt.Errorf("to let agents connect, list them in %s and give serve a folder for their connections with --agents", filepath.Join(*folder, broker.AgentsFile))
	}

	// Serve closes these. Closing one twice is harmless.
	var open []io.Closer
	defer func() {
		for _, listener := range open {
			_ = listener.Close()
		}
	}()
	owner, err := broker.Listen(ctx, broker.OwnerSocket(*folder))
	if err != nil {
		return err
	}
	open = append(open, owner)
	var agents []broker.Connection
	names := "no agents"
	for i, a := range allowed {
		socket := broker.AgentSocket(*agentsFolder, a.Name)
		// The agent may read this folder but not replace the socket in it.
		if err := os.MkdirAll(filepath.Dir(socket), 0o750); err != nil {
			return err
		}
		listener, err := broker.Listen(ctx, socket)
		if err != nil {
			return err
		}
		open = append(open, listener)
		agents = append(agents, broker.Connection{Agent: a.Name, Listener: listener})
		if i == 0 {
			names = a.Name
		} else {
			names += ", " + a.Name
		}
	}
	ability := "read-only stock"
	if *removals {
		ability = "stock and approved removals"
	}
	if *budget > 0 {
		ability += fmt.Sprintf(", and approved orders up to %d,", *budget)
	}
	if _, err := fmt.Fprintf(stdout, "Serving %s for %q to its owner and %s. Press Ctrl-C to stop.\n", ability, connection.Collection.Title, names); err != nil {
		return err
	}
	return broker.Serve(ctx, owner, agents, store, records)
}

// maxBudget keeps the total in hundredths far from overflowing.
const maxBudget = 100_000_000

func readToken(stdin io.Reader) (string, error) {
	// Typing a token at a prompt would show it on screen.
	if file, ok := stdin.(*os.File); ok {
		if info, err := file.Stat(); err == nil && info.Mode()&os.ModeCharDevice != 0 {
			return "", usageError("serve reads the store's access token from stdin; pipe it from your password manager")
		}
	}
	raw, err := io.ReadAll(io.LimitReader(stdin, 4096))
	if err != nil {
		return "", errors.New("could not read the access token from stdin")
	}
	token := string(bytes.TrimSpace(raw))
	if token == "" || strings.ContainsFunc(token, func(r rune) bool { return r <= ' ' || r > '~' }) {
		return "", errors.New("stdin must contain one access token and nothing else")
	}
	return token, nil
}

func storeClient() (*broker.Client, error) {
	c, err := loadConfig()
	if err != nil {
		return nil, err
	}
	if c.socket == "" {
		return nil, fmt.Errorf("%s has no store; add \"store\": {\"socket\": \"PATH\"} with the path to the connection its owner gave you", configFile)
	}
	return broker.NewClient(c.socket), nil
}

// inspectAgent prints JSON because the program running an agent reads it.
func inspectAgent(ctx context.Context, stdout io.Writer) error {
	client, err := storeClient()
	if err != nil {
		return err
	}
	agent, err := client.Agent(ctx)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(agent, jsontext.WithIndent("  "))
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(stdout, "%s\n", raw)
	return err
}

func inspectStore(ctx context.Context, stdout io.Writer) error {
	client, err := storeClient()
	if err != nil {
		return err
	}
	connection, err := client.Connection(ctx)
	if err != nil {
		return err
	}
	change := "nothing"
	if connection.CanRemove {
		change = "remove a product from this collection, once its owner approves and applies it"
	}
	sales := ""
	if slices.Contains(connection.Access, "read_orders") {
		sales = " and sales"
	}
	_, err = fmt.Fprintf(stdout, `Store:       %s
Collection:  %s
Can read:    products in this collection, and their stock%s by variant and location
Can change:  %s
Token scope: %s
`, connection.Source, describe(connection.Collection), sales, change, strings.Join(connection.Access, ", "))
	return err
}

func readSales(ctx context.Context, days string, stdout io.Writer) error {
	n, err := strconv.Atoi(days)
	if err != nil {
		return usageError("--days needs a whole number")
	}
	client, err := storeClient()
	if err != nil {
		return err
	}
	sales, err := client.Sales(ctx, n)
	if err != nil {
		return err
	}
	var out strings.Builder
	header(&out, sales.Snapshot)
	salesHeader(&out, sales)
	for _, p := range sales.Products {
		for _, v := range p.Variants {
			fmt.Fprintf(&out, "\n%s %s SKU %q\n", describe(p.Item), describe(v.Item), v.SKU)
			byDay := map[stock.Day]stock.Sale{}
			var order []stock.Day
			for _, sale := range sales.Sales {
				if sale.Variant != v.ID {
					continue
				}
				total, ok := byDay[sale.Day]
				if !ok {
					order = append(order, sale.Day)
				}
				total.Sold += sale.Sold
				total.Returned += sale.Returned
				byDay[sale.Day] = total
			}
			slices.SortFunc(order, func(a, b stock.Day) int { return a.Sub(b) })
			for _, day := range order {
				returned := ""
				if n := byDay[day].Returned; n > 0 {
					returned = fmt.Sprintf(", %d returned", n)
				}
				fmt.Fprintf(&out, "  %s: %d sold%s\n", day, byDay[day].Sold, returned)
			}
			if len(order) == 0 {
				out.WriteString("  nothing sold\n")
			}
		}
	}
	_, err = io.WriteString(stdout, out.String())
	return err
}

func salesHeader(out *strings.Builder, s stock.Sales) {
	fmt.Fprintf(out, "Sales:      %d whole days, %s to %s in %s (orders: %d)\n",
		s.Until.Sub(s.From), s.From, s.Until.Add(-1), s.Zone, s.Orders)
}

func readStock(ctx context.Context, stdout io.Writer) error {
	client, err := storeClient()
	if err != nil {
		return err
	}
	snapshot, err := client.Stock(ctx)
	if err != nil {
		return err
	}
	var out strings.Builder
	header(&out, snapshot)
	for _, p := range snapshot.Products {
		fmt.Fprintf(&out, "\n%s\n", describe(p.Item))
		writeCounts(&out, p.Variants)
	}
	_, err = io.WriteString(stdout, out.String())
	return err
}

func writeCounts(out *strings.Builder, variants []stock.Variant) {
	for _, v := range variants {
		preorder := ""
		if v.Preorder {
			preorder = ", accepts orders when none is available"
		}
		fmt.Fprintf(out, "  %s%s\n", describe(v.Item), preorder)
		for _, c := range v.Counts {
			available := "missing (not zero)"
			if c.Available != nil {
				available = fmt.Sprint(*c.Available)
			}
			fmt.Fprintf(out, "    %s: %s\n", describe(c.Location), available)
		}
		if len(v.Counts) == 0 {
			out.WriteString("    no counts at any location (not zero)\n")
		}
	}
}

// openJob checks the job file and finds the store connection it needs.
func openJob(name string) (job, *broker.Client, error) {
	path, err := jobPath(name)
	if err != nil {
		return job{}, nil, err
	}
	client, err := storeClient()
	if err != nil {
		return job{}, nil, err
	}
	j, err := loadJob(path)
	return j, client, err
}

func previewJob(ctx context.Context, name string, stdout io.Writer) error {
	j, client, err := openJob(name)
	if err != nil {
		return err
	}
	if j.reorder != nil {
		return previewReorder(ctx, j, client, stdout)
	}
	j, snapshot, _, err := judgeJob(ctx, name)
	if err != nil {
		return err
	}

	var remove, keep strings.Builder
	removed := 0
	for _, p := range snapshot.Products {
		soldOut, reasons := j.soldOut.Judge(p)
		out := &keep
		if soldOut {
			out = &remove
			removed++
		}
		fmt.Fprintf(out, "  %s\n", describe(p.Item))
		for _, reason := range reasons {
			fmt.Fprintf(out, "    - %s\n", reason)
		}
	}
	var out strings.Builder
	header(&out, snapshot)
	fmt.Fprintf(&out, "Rule:       %s\n", j.file)
	fmt.Fprintf(&out, "\nWould remove from the collection: %d\n%s", removed, remove.String())
	fmt.Fprintf(&out, "\nWould keep: %d\n%s", len(snapshot.Products)-removed, keep.String())
	out.WriteString("\nThis is a preview. Nothing was changed.\n")
	_, err = io.WriteString(stdout, out.String())
	return err
}

// proposeJob sends only the job. The owner's process reads the stock and applies
// the rule itself, so a workspace can't supply its own evidence.
func proposeJob(ctx context.Context, name, request, changesFile string, stdin io.Reader, stdout io.Writer) error {
	j, client, err := openJob(name)
	if err != nil {
		return err
	}
	if j.reorder != nil {
		return proposeReorder(ctx, j, client, name, request, changesFile, stdin, stdout)
	}
	if changesFile != "" {
		return usageError("--changes is only for a reorder job")
	}
	saved, err := client.Propose(ctx, broker.Request{Job: name, Collection: j.collection, Rule: j.soldOut, ID: request})
	if err != nil {
		return err
	}
	var out strings.Builder
	waiting := 0
	var list strings.Builder
	for _, p := range saved {
		if p.Decision == nil {
			waiting++
		}
		fmt.Fprintf(&list, "  %s  remove %s%s\n", p.ID, describe(p.Product.Item), alreadyDecided(p))
	}
	fmt.Fprintf(&out, "Saved proposals: %d\n%s", waiting, list.String())
	out.WriteString("\nThe store was not changed.")
	if waiting > 0 {
		out.WriteString(" Use 'dipper show ID' to see the evidence for a proposal.")
		out.WriteString("\nOnly the store's owner can approve one, with 'dipper approve ID --records FOLDER'.")
	}
	fmt.Fprintf(&out, "\nUse 'dipper run %s --preview' to see why other products stay.\n", name)
	_, err = io.WriteString(stdout, out.String())
	return err
}

// ownerClient uses the owner's folder, never the workspace, which an agent
// could have pointed somewhere else.
func ownerClient(records string) *broker.Client {
	return broker.NewClient(broker.OwnerSocket(records))
}

// decideProposal saves the owner's answer. Without the owner's folder it only
// explains who can decide, so that an agent knows what to ask for.
func decideProposal(ctx context.Context, verb, outcome, id, records, because string, stdout io.Writer) error {
	if records == "" {
		return fmt.Errorf("only the store's owner can %[1]s a proposal; ask them to run 'dipper %[1]s %[2]s --records FOLDER', using the folder they gave to 'dipper serve'", verb, id)
	}
	p, err := ownerClient(records).Decide(ctx, id, outcome, because)
	if err != nil {
		return err
	}
	next := ""
	if outcome == broker.Approved {
		next = fmt.Sprintf(" Use 'dipper apply %s --records FOLDER' to make the change.", p.ID)
	}
	if p.Order != nil {
		if next != "" {
			next = fmt.Sprintf(" Use 'dipper apply %s --records FOLDER' to write the order file.", p.ID)
		}
		_, err = fmt.Fprintf(stdout, "Proposal %s is %s: %s.\nNothing was ordered.%s\n", p.ID, outcome, orderSummary(*p.Order), next)
		return err
	}
	_, err = fmt.Fprintf(stdout, "Proposal %s is %s: remove %s from %s.\nThe store was not changed.%s\n",
		p.ID, outcome, describe(p.Product.Item), describe(p.RemoveFrom), next)
	return err
}

// applyProposal succeeds only if the change was certainly made.
func applyProposal(ctx context.Context, id, records string, stdout io.Writer) error {
	if records == "" {
		return errors.New("only the store's owner can apply a proposal, with --records and the folder they gave to 'dipper serve'")
	}
	p, err := ownerClient(records).Apply(ctx, id)
	if err != nil {
		return err
	}
	switch o := p.Outcome; {
	case p.Order != nil && o != nil:
		again := ""
		if p.Repeated {
			again = "This was already done, so nothing was written again. "
		}
		_, err = fmt.Fprintf(stdout, "%sOrder %s: %s.\nThe order is in %s. Dipper sent it to nobody, so that is yours to do.\nIt now counts as on the way, for the %d days a delivery takes.\n",
			again, p.ID, orderSummary(*p.Order), filepath.Join(records, p.ID+".order.csv"), p.Order.Settings.DeliveryDays)
		return err
	case o == nil:
		return fmt.Errorf(`the outcome is unknown: Dipper tried to remove %s at %s, but it is still in the collection or could not be checked
Dipper will not send this again. Run the same command later to check again. If the product still needs removing, run the job again for a new proposal`,
			describe(p.Product.Item), p.Attempt.Started.Format(time.RFC3339))
	case o.Result == broker.Refused:
		return fmt.Errorf("the store was not changed: %s\nThis proposal is finished. To try again, run the job again for a new one", o.Evidence)
	case p.Repeated:
		_, err = fmt.Fprintf(stdout, "Already removed %s from %s.\nConfirmed %s. This time, nothing was sent and the store was not checked again.\n",
			describe(p.Product.Item), describe(p.RemoveFrom), o.Checked.Format(time.RFC3339))
		return err
	default:
		_, err = fmt.Fprintf(stdout, "Removed %s from %s.\nChecked %s: %s.\n",
			describe(p.Product.Item), describe(p.RemoveFrom), o.Checked.Format(time.RFC3339), o.Evidence)
		return err
	}
}

func showProposal(ctx context.Context, id, records string, stdout io.Writer) error {
	client := ownerClient(records)
	if records == "" {
		var err error
		if client, err = storeClient(); err != nil {
			return err
		}
	}
	p, err := client.Proposal(ctx, id)
	if err != nil {
		return err
	}
	decision := "none yet"
	if d := p.Decision; d != nil {
		decision = fmt.Sprintf("%s %s by %s", d.Outcome, d.Decided.Format(time.RFC3339), who(d.By))
		if d.Because != "" {
			decision += fmt.Sprintf(", because %q", d.Because)
		}
	}
	if p.Order != nil {
		return showOrder(p, decision, stdout)
	}
	var out strings.Builder
	fmt.Fprintf(&out, `Proposal:   %s
Change:     remove %s
From:       %s
Store:      %s
Proposed:   %s by %s
Decision:   %s
Outcome:    %s
Read:       %s to %s, complete
Rule:       job %q with max_available %d, keep_preorders %t

Why:
`, p.ID, describe(p.Product.Item), describe(p.RemoveFrom), p.Source,
		p.Proposed.Format(time.RFC3339), who(p.Proposer), decision, outcome(p),
		p.Started.Format(time.RFC3339), p.Finished.Format(time.RFC3339),
		p.Job, p.Rule.MaxAvailable, p.Rule.KeepPreorders)
	for _, reason := range p.Reasons {
		fmt.Fprintf(&out, "  - %s\n", reason)
	}
	if p.Request != "" {
		fmt.Fprintf(&out, "\nRequest: %q\n", p.Request)
	}
	out.WriteString("\nStock when read:\n")
	writeCounts(&out, p.Product.Variants)
	out.WriteString("\nThe store was not read again to show this.\n")
	_, err = io.WriteString(stdout, out.String())
	return err
}

func outcome(p broker.Proposal) string {
	switch {
	case p.Attempt == nil:
		return "nothing has been sent to the store"
	case p.Outcome == nil:
		return "unknown, tried " + p.Attempt.Started.Format(time.RFC3339) + "; run 'dipper apply' again to check"
	}
	return fmt.Sprintf("%s, tried %s, checked %s: %s", p.Outcome.Result,
		p.Attempt.Started.Format(time.RFC3339), p.Outcome.Checked.Format(time.RFC3339), p.Outcome.Evidence)
}

func who(c broker.Caller) string { return fmt.Sprintf("%s (%s)", c.Name, c.Proof) }

// listWaiting shows what the owner still has to do, oldest first.
func listWaiting(ctx context.Context, records string, stdout io.Writer) error {
	all, err := ownerClient(records).Proposals(ctx)
	if err != nil {
		return err
	}
	slices.SortFunc(all, func(a, b broker.Proposal) int { return a.Proposed.Compare(b.Proposed) })
	groups := []struct {
		title string
		has   func(broker.Proposal) bool
	}{
		{"To approve or reject", func(p broker.Proposal) bool { return p.Decision == nil }},
		{"Approved, and not applied yet", func(p broker.Proposal) bool {
			return p.Decision != nil && p.Decision.Outcome == broker.Approved && p.Attempt == nil
		}},
		{"Tried, with an unknown outcome; apply again to check", func(p broker.Proposal) bool { return p.Attempt != nil && p.Outcome == nil }},
	}
	var out strings.Builder
	for _, group := range groups {
		var lines strings.Builder
		count := 0
		for _, p := range all {
			if !group.has(p) {
				continue
			}
			count++
			what := "remove " + describe(p.Product.Item)
			if p.Order != nil {
				what = orderSummary(*p.Order)
			}
			fmt.Fprintf(&lines, "  %s  %s, %s by %s\n", p.ID, p.Proposed.Format("2006-01-02 15:04"), what, p.Proposer.Name)
		}
		if count > 0 {
			fmt.Fprintf(&out, "%s: %d\n%s\n", group.title, count, lines.String())
		}
	}
	if out.Len() == 0 {
		out.WriteString("Nothing is waiting for you.\n")
	} else {
		out.WriteString("Use 'dipper show ID --records FOLDER' to see why. Times are in UTC.\n")
	}
	_, err = io.WriteString(stdout, out.String())
	return err
}

// alreadyDecided marks an earlier proposal that still answers for a repeat.
func alreadyDecided(p broker.Proposal) string {
	if p.Decision == nil {
		return ""
	}
	because := ""
	if p.Decision.Because != "" {
		because = fmt.Sprintf(" because %q", p.Decision.Because)
	}
	return fmt.Sprintf(", which the owner %s on %s%s", p.Decision.Outcome, p.Decision.Decided.Format(time.DateOnly), because)
}

func header(out *strings.Builder, s stock.Snapshot) {
	fmt.Fprintf(out, "Store:      %s\n", s.Source)
	fmt.Fprintf(out, "Collection: %s\n", describe(s.Collection))
	fmt.Fprintf(out, "Read:       %s to %s, complete (products: %d)\n",
		s.Started.Format(time.RFC3339), s.Finished.Format(time.RFC3339), len(s.Products))
}

// describe quotes titles because they come from the store and could contain
// terminal control characters.
func describe(i stock.Item) string { return fmt.Sprintf("%q %s", i.Title, i.ID) }
