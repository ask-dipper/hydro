package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ask-dipper/dipper/internal/practice"
)

const (
	reorderJob = `{"reorder_in_collection": "gid://shopify/Collection/1001", "sales_days": 60, "min_history_days": 14, "delivery_days": 14, "cover_days": 30}`
	salesTools = `{"stock-bot": {"tools": ["inspect store", "read sales", "run"], "max_run_usd": 0.5}}`
)

// restocking has the reorder job, and a store with 60 days of sales.
func restocking(t *testing.T) (dir string, store *practice.Store) {
	t.Helper()
	dir = workspace(t)
	allowAgents(t, dir, salesTools)
	writeReorder(t, dir, reorderJob)
	store = practice.NewRestock(time.Now())
	serve(t, dir, open(t, store))
	return dir, store
}

func writeReorder(t *testing.T, dir, content string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, "jobs", "reorder.json"), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestPreviewReorder(t *testing.T) {
	dir, _ := restocking(t)
	got := dipper(t, dir, "run", "reorder", "--preview")
	got.succeeds(t, "Nothing was ordered")
	order, skip, _ := strings.Cut(got.stdout, "Would not order: 8")
	for _, want := range []string{
		"(orders: 300)",
		"SKU \"DT-01\": 68\n    - sold 120 in 60 days, about 2.0 a day\n    - 20 in stock and 0 on the way",
		"68 at 6.00 each is 408.00 USD",
		"SKU \"DT-20\": 49\n",
		"? one order on ",
		"? the store has no cost for it",
	} {
		if !strings.Contains(order, want) {
			t.Errorf("want %q ordered, got %s", want, order)
		}
	}
	for _, want := range []string{
		"SKU \"DT-05\"\n    - sold 120 in 60 days, about 2.0 a day\n    - 10 in stock and 80 on the way",
		"only 7 days of history",
		"nothing sold in 60 days",
		"30 of 60 sold were returned",
		"Total: 9394.00 USD, plus 1 with no known cost",
	} {
		if !strings.Contains(skip, want) {
			t.Errorf("want %q, got %s", want, skip)
		}
	}
}

func TestSalesLeaveOutWhatIsNotASale(t *testing.T) {
	dir, store := restocking(t)
	before := dipper(t, dir, "read", "sales", "--days", "30").stdout
	zone, err := time.LoadLocation(practice.Zone)
	if err != nil {
		t.Fatal(err)
	}
	y, m, d := time.Now().In(zone).Date()
	midnight := time.Date(y, m, d, 0, 0, 0, 0, zone)
	store.AddOrder(midnight.AddDate(0, 0, -3), "DT-06", 5, true, false)
	store.AddOrder(midnight.AddDate(0, 0, -3), "DT-06", 5, false, true)
	store.AddOrder(midnight, "DT-06", 5, false, false)
	store.AddOrder(midnight.AddDate(0, 0, -30).Add(-time.Second), "DT-06", 5, false, false)
	store.AddOrder(midnight.AddDate(0, 0, -3), "DELETED", 5, false, false)
	after := dipper(t, dir, "read", "sales", "--days", "30").stdout
	_, before, _ = strings.Cut(before, "\n\n")
	_, after, _ = strings.Cut(after, "\n\n")
	if before != after {
		t.Errorf("want tests, cancellations and other days left out, got %s", after)
	}
	// The first and last moments of the period do count.
	store.AddOrder(midnight.AddDate(0, 0, -30), "DT-06", 2, false, false)
	store.AddOrder(midnight.Add(-time.Second), "DT-06", 3, false, false)
	got := dipper(t, dir, "read", "sales", "--days", "30")
	got.succeeds(t, midnight.AddDate(0, 0, -30).Format("2006-01-02")+": 2 sold")
	got.succeeds(t, midnight.AddDate(0, 0, -1).Format("2006-01-02")+": 3 sold")
}

func TestSalesNeedPermission(t *testing.T) {
	dir, store := restocking(t)
	store.Grant("read_products", "read_inventory", "read_locations")
	dipper(t, dir, "run", "reorder", "--preview").fails(t, 1, "the token needs read_orders")
	store.Grant("read_products", "read_inventory", "read_locations", "read_orders")
	allowAgents(t, dir, agentsList)
	dipper(t, dir, "run", "reorder", "--preview").fails(t, 1, `not allowed to use "read sales"`)
}

func TestInterruptedSalesAreNotUsed(t *testing.T) {
	dir, store := restocking(t)
	for _, page := range []string{"Products 3", "Items 1", "Orders 7", "Lines 2"} {
		store.BreakAt(page)
		dipper(t, dir, "run", "reorder", "--preview").fails(t, 1, "nothing from it can be used")
	}
}

func TestReorderProblems(t *testing.T) {
	dir, _ := restocking(t)
	for old, c := range map[string][2]string{
		`"sales_days": 60`:    {`"sales_days": 61`, `"sales_days" must be from 7 to 60`},
		`"cover_days": 30`:    {`"cover_days": 0`, `"cover_days" must be from 1 to 365`},
		`"delivery_days": 14`: {`"delivery_days": -1`, `"delivery_days" must be a whole number`},
		`"min_history_days"`:  {`"history"`, `unknown field "history"`},
		`Collection/1001`:     {`Collection/9`, "is not the collection its owner allowed"},
	} {
		writeReorder(t, dir, strings.Replace(reorderJob, old, c[0], 1))
		dipper(t, dir, "run", "reorder", "--preview").fails(t, 1, c[1])
	}
	for _, days := range []string{"0", "61"} {
		dipper(t, dir, "read", "sales", "--days", days).fails(t, 1, "1 to 60 days")
	}
	dipper(t, dir, "read", "sales", "--days", "x").fails(t, 2, "whole number")
	dipper(t, "../../examples/reorder", "validate").succeeds(t, "jobs/reorder.json is valid")
}

func TestReorderNotes(t *testing.T) {
	dir, _ := restocking(t)
	writeReorder(t, dir, strings.Replace(reorderJob, "}", `, "notes": ["DT-19 is being discontinued"]}`, 1))
	got := dipper(t, dir, "run", "reorder", "--preview")
	got.succeeds(t, "The owner's notes, which the arithmetic ignores too:\n  - DT-19 is being discontinued\n")
	got.succeeds(t, `SKU "DT-19": `)
	writeReorder(t, dir, strings.Replace(reorderJob, "}", `, "notes": "DT-19"}`, 1))
	dipper(t, dir, "validate").fails(t, 1, `field "notes" must be a list of texts`)
}
