package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/ask-dipper/dipper/internal/practice"
)

// The arithmetic alone wants more than the budget, so leave out the dearest and
// the one with no cost.
const affordable = `{
	"DT-12": {"quantity": 0, "why": "too dear"}, "DT-14": {"quantity": 0, "why": "no cost"},
	"DT-15": {"quantity": 0, "why": "too dear"}, "DT-20": {"quantity": 0, "why": "too dear"},
	"DT-09": {"quantity": 0, "why": "=demand has collapsed"}, "DT-03": {"quantity": 5, "why": "one bulk order"}
}`

func buying(t *testing.T, budget string) (dir string, store *practice.Store) {
	t.Helper()
	dir = workspace(t)
	allowAgents(t, dir, `{"stock-bot": {"tools": ["read sales", "run", "show"], "max_run_usd": 0.5}}`)
	writeReorder(t, dir, reorderJob)
	put(t, dir, "changes.json", affordable)
	store = practice.NewRestock(time.Now())
	serve(t, dir, open(t, store), "--order-budget", budget)
	return dir, store
}

var orderID = regexp.MustCompile(`(?:Saved proposal|same order as) ([a-z2-7]{10})`)

func order(t *testing.T, dir string) string {
	t.Helper()
	got := dipper(t, dir, "run", "reorder", "--changes", "changes.json")
	id := orderID.FindStringSubmatch(got.stdout)
	if got.code != 0 || id == nil {
		t.Fatalf("want a proposal, got %+v", got)
	}
	return id[1]
}

func TestApprovedOrder(t *testing.T) {
	dir, _ := buying(t, "2000")
	id := order(t, dir)
	if again := order(t, dir); again != id {
		t.Errorf("want the proposal that is waiting, %s, got %s", id, again)
	}
	shown := dipper(t, dir, "show", id)
	for _, want := range []string{
		"Change:     order 441 units of 7 products for 1816.00 USD\nBudget:     2000.00 USD",
		`! stock-bot chose 5 instead of 45: "one bulk order"`,
		`! stock-bot chose 0 instead of 40: "too dear"`,
		"? one order on ",
		"Dipper has not checked the reason",
	} {
		shown.succeeds(t, want)
	}
	file := filepath.Join(dir, ownerFolder, id+".order.csv")
	dipper(t, dir, "apply", id, "--records", ownerFolder).fails(t, 1, "has not been approved")
	dipper(t, dir, "approve", id).fails(t, 1, "only the store's owner")
	dipper(t, dir, "approve", id, "--records", ownerFolder).succeeds(t, "Nothing was ordered. Use 'dipper apply")
	if _, err := os.Stat(file); err == nil {
		t.Error("approving should not write the order")
	}
	got := dipper(t, dir, "apply", id, "--records", ownerFolder)
	got.succeeds(t, "Dipper sent it to nobody")
	got.succeeds(t, filepath.Join(ownerFolder, id+".order.csv"))
	raw, err := os.ReadFile(file) //nolint:gosec // Written by this test.
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(string(raw), "SKU,Product,Variant,Quantity,Unit cost,Cost,Currency\nDT-01,Harbour Mug,Default Title,68,6.00,408.00,USD\nDT-03,Lantern Tote,Default Title,5,11.00,55.00,USD\n") || strings.Contains(string(raw), "DT-12") {
		t.Errorf("unexpected order file: %s", raw)
	}
	dipper(t, dir, "apply", id, "--records", ownerFolder).succeeds(t, "already done")

	// The store doesn't know about the order, but Dipper does.
	preview := dipper(t, dir, "run", "reorder", "--preview")
	preview.succeeds(t, "20 in stock and 68 on the way (ordered through Dipper)")
	if strings.Contains(preview.stdout, `"DT-01": `) {
		t.Errorf("want what was ordered left out, got %s", preview.stdout)
	}
}

func TestTwoOrdersForTheSameStock(t *testing.T) {
	dir, _ := buying(t, "2000")
	first := order(t, dir)
	put(t, dir, "changes.json", strings.Replace(affordable, `"quantity": 5`, `"quantity": 6`, 1))
	second := order(t, dir)
	for _, id := range []string{first, second} {
		dipper(t, dir, "approve", id, "--records", ownerFolder).succeeds(t, "approved")
	}
	dipper(t, dir, "apply", first, "--records", ownerFolder).succeeds(t, "")
	dipper(t, dir, "apply", second, "--records", ownerFolder).fails(t, 1, `there are now 88 of "Harbour Mug" in stock or on the way, against 20`)
	if _, err := os.Stat(filepath.Join(dir, ownerFolder, second+".order.csv")); err == nil {
		t.Error("the second order should not be written")
	}
}

func TestInterruptedOrderIsFinished(t *testing.T) {
	dir, _ := buying(t, "2000")
	id := order(t, dir)
	dipper(t, dir, "approve", id, "--records", ownerFolder).succeeds(t, "approved")
	dipper(t, dir, "apply", id, "--records", ownerFolder).succeeds(t, "")
	want, err := os.ReadFile(filepath.Join(dir, ownerFolder, id+".order.csv")) //nolint:gosec // Written by this test.
	if err != nil {
		t.Fatal(err)
	}
	// As if it stopped after saving the attempt.
	for _, name := range []string{".order.csv", ".outcome.json"} {
		if err := os.Remove(filepath.Join(dir, ownerFolder, id+name)); err != nil {
			t.Fatal(err)
		}
	}
	dipper(t, dir, "show", id).succeeds(t, "interrupted")
	dipper(t, dir, "run", "reorder", "--preview").succeeds(t, "68 on the way (ordered through Dipper)")
	dipper(t, dir, "apply", id, "--records", ownerFolder).succeeds(t, "Order "+id)
	if got, err := os.ReadFile(filepath.Join(dir, ownerFolder, id+".order.csv")); err != nil || string(got) != string(want) { //nolint:gosec // Written by this test.
		t.Errorf("want the same file, got %s, %v", got, err)
	}
}

func TestOrderLimits(t *testing.T) {
	dir, _ := buying(t, "1000")
	run := func(changes string) result {
		put(t, dir, "changes.json", changes)
		return dipper(t, dir, "run", "reorder", "--changes", "changes.json")
	}
	run(affordable).fails(t, 1, "would cost 1816.00 USD, which is over the owner's budget of 1000.00")
	run(`{}`).fails(t, 1, `no cost for "Reef Poster" (DT-14)`)
	run(`{"DT-99": {"quantity": 1, "why": "x"}}`).fails(t, 1, `"DT-99", which is not a SKU`)
	run(`{"DT-01": {"quantity": 1, "why": " "}}`).fails(t, 1, "needs a reason")
	run(`{"DT-01": {"quantity": -1, "why": "x"}}`).fails(t, 1, "must be from 0")
	run(`{"DT-01": {"quantity": 9223372036854775807, "why": "x"}}`).fails(t, 1, "must be from 0")
	run(`{"DT-01": {"amount": 1}}`).fails(t, 1, "the changes must be JSON")
	dipper(t, dir, "run", "hide", "--changes", "changes.json").fails(t, 2, "only for a reorder job")
	if saved := records(t, dir); len(saved) != 0 {
		t.Errorf("want nothing saved, got %v", saved)
	}
}

func TestOrderNeedsABudget(t *testing.T) {
	dir := workspace(t)
	allowAgents(t, dir, `{"stock-bot": {"tools": ["read sales", "run", "show"], "max_run_usd": 0.5}}`)
	writeReorder(t, dir, reorderJob)
	serve(t, dir, open(t, practice.NewRestock(time.Now())))
	dipper(t, dir, "run", "reorder", "--preview").succeeds(t, "Would order")
	dipper(t, dir, "run", "reorder").fails(t, 1, "the owner has not set a budget")
}

func TestOvertakenOrderIsNotWritten(t *testing.T) {
	dir, store := buying(t, "2000")
	id := order(t, dir)
	dipper(t, dir, "approve", id, "--records", ownerFolder).succeeds(t, "approved")
	store.Restock(21)
	dipper(t, dir, "apply", id, "--records", ownerFolder).fails(t, 1, "there are now 21")
	store.Revoke()
	dipper(t, dir, "apply", id, "--records", ownerFolder).fails(t, 1, "refused the token")
	if _, err := os.Stat(filepath.Join(dir, ownerFolder, id+".attempt.json")); err == nil {
		t.Error("nothing should have been attempted")
	}
}

func TestRejectedOrderIsRemembered(t *testing.T) {
	dir, _ := buying(t, "2000")
	id := order(t, dir)
	dipper(t, dir, "reject", id, "--records", ownerFolder, "--because", "cash is tight").succeeds(t, "Nothing was ordered.\n")
	dipper(t, dir, "run", "reorder", "--changes", "changes.json").succeeds(t, "No new proposal: this is the same order as "+id)
	dipper(t, dir, "run", "reorder", "--changes", "changes.json").succeeds(t, `because "cash is tight"`)
	put(t, dir, "changes.json", strings.Replace(affordable, `"quantity": 5`, `"quantity": 0`, 1))
	dipper(t, dir, "run", "reorder", "--changes", "changes.json").succeeds(t, "Saved proposal")
}

func TestRepeatedOrderRequest(t *testing.T) {
	dir, _ := buying(t, "2000")
	run := func(file string) result {
		return dipper(t, dir, "run", "reorder", "--request", "monday", "--changes", file)
	}
	first := run("changes.json")
	first.succeeds(t, "Saved proposal")
	if again := run("changes.json"); again != first {
		t.Errorf("want the same answer, got %+v", again)
	}
	put(t, dir, "other.json", `{"DT-01": {"quantity": 1, "why": "x"}}`)
	run("other.json").fails(t, 1, "are not the same as in request")
}

func TestListShowsWhatIsWaiting(t *testing.T) {
	dir, _ := buying(t, "2000")
	list := func() result { return dipper(t, dir, "list", "--records", ownerFolder) }
	list().succeeds(t, "Nothing is waiting for you.")
	id := order(t, dir)
	list().succeeds(t, "To approve or reject: 1\n  "+id+"  ")
	list().succeeds(t, "order 441 units of 7 products for 1816.00 USD by stock-bot")
	dipper(t, dir, "approve", id, "--records", ownerFolder).succeeds(t, "approved")
	list().succeeds(t, "Approved, and not applied yet: 1\n  "+id)
	dipper(t, dir, "apply", id, "--records", ownerFolder).succeeds(t, "")
	list().succeeds(t, "Nothing is waiting for you.")
	dipper(t, dir, "list").fails(t, 2, "--records FOLDER")
	dipper(t, dir, "list", "--records", "../agents/stock-bot").fails(t, 1, "nothing is serving")
}
