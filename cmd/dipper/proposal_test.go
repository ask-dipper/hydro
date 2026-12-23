package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/ask-dipper/dipper/internal/practice"
)

// records lists the proposals in the owner's folder.
func records(t *testing.T, dir string) []string {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(dir, "..", "records", "??????????.json"))
	if err != nil {
		t.Fatal(err)
	}
	return files
}

func propose(t *testing.T, dir string) (id string) {
	t.Helper()
	got := dipper(t, dir, "run", "hide")
	got.succeeds(t, "The store was not changed.")
	found := regexp.MustCompile(`Saved proposals: 1\n  (\S+)  remove "Coral Tee" gid://shopify/Product/2001\n`).FindStringSubmatch(got.stdout)
	if found == nil {
		t.Fatalf("want one proposal, for Coral Tee, got %s", got.stdout)
	}
	return found[1]
}

func TestProposalSurvivesRestartAndEdits(t *testing.T) {
	dir := workspace(t)
	_, url := practiceStore(t)
	owner := serve(t, dir, url)
	id := propose(t, dir)
	before := dipper(t, dir, "show", id)
	for _, want := range []string{
		"remove \"Coral Tee\" gid://shopify/Product/2001",
		"\"Summer Shop\" gid://shopify/Collection/1001",
		"by stock-bot (used the connection given to this agent)",
		"job \"hide\" with max_available 0, keep_preorders true",
		"all 6 counts are 0 or less",
		"\"Harbour Shop\" gid://shopify/Location/4002: -1",
	} {
		before.succeeds(t, want)
	}

	_ = owner.Process.Kill()
	_ = owner.Wait()
	writeJob(t, dir, strings.Replace(hideJob, "true", "false", 1))
	serve(t, dir, url)
	if after := dipper(t, dir, "show", id); after != before {
		t.Errorf("the proposal changed:\nbefore %+v\nafter  %+v", before, after)
	}
}

func TestProposalUsesTheOwnersOwnRead(t *testing.T) {
	dir, store := connected(t)
	store.BreakAt("Variants 2")
	dipper(t, dir, "run", "hide").fails(t, 1, "stopped before it was complete")
	store.BreakAt("")
	store.Revoke()
	dipper(t, dir, "run", "hide").fails(t, 1, "refused the token")
	if got := records(t, dir); len(got) != 0 {
		t.Errorf("a failed read left proposals: %v", got)
	}
}

func TestShowRefusesOtherFiles(t *testing.T) {
	dir, _ := connected(t)
	id := propose(t, dir)
	for _, other := range []string{"abcdefghij", "../ws/dipper", "../" + id, strings.ToUpper(id)} {
		dipper(t, dir, "show", other).fails(t, 1, "no proposal")
	}
	if err := os.WriteFile(records(t, dir)[0], []byte(`{"id": "`), 0o600); err != nil {
		t.Fatal(err)
	}
	dipper(t, dir, "show", id).fails(t, 1, "damaged")
}

func TestUnsavableProposalIsReported(t *testing.T) {
	dir, _ := connected(t)
	if err := os.Chmod(filepath.Join(dir, ownerFolder), 0o500); err != nil { //nolint:gosec // A folder needs its execute bit.
		t.Fatal(err)
	}
	defer func() { _ = os.Chmod(filepath.Join(dir, ownerFolder), 0o700) }() //nolint:gosec // Lets the test clean up.
	dipper(t, dir, "run", "hide").fails(t, 1, "could not save proposal")
}

func TestLostProposalReplyIsUnknown(t *testing.T) {
	dir := workspace(t)
	t.Chdir(dir) // Keeps the socket path short.
	writeConfig(t, dir, `{"version": 1, "store": {"socket": "store.sock"}}`)
	listener, err := new(net.ListenConfig).Listen(t.Context(), "unix", "store.sock")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `[{"id": `)
	}))
	_ = server.Listener.Close()
	server.Listener = listener
	server.Start()
	defer server.Close()
	dipper(t, dir, "run", "hide").fails(t, 1, "may or may not have been saved")
}

const ownerFolder = "../records"

func TestOwnerDecides(t *testing.T) {
	for verb, outcome := range map[string]string{"approve": "approved", "reject": "rejected"} {
		t.Run(verb, func(t *testing.T) {
			dir := workspace(t)
			_, url := practiceStore(t)
			owner := serve(t, dir, url)
			id := propose(t, dir)
			dipper(t, dir, "show", id, "--records", ownerFolder).succeeds(t, "Decision:   none yet")
			dipper(t, dir, verb, id, "--records", ownerFolder).succeeds(t, "Proposal "+id+" is "+outcome+": remove \"Coral Tee\"")

			_ = owner.Process.Kill()
			_ = owner.Wait()
			serve(t, dir, url)
			for _, args := range [][]string{{"show", id}, {"show", id, "--records", ownerFolder}} {
				got := dipper(t, dir, args...)
				got.succeeds(t, "Decision:   "+outcome+" ")
				got.succeeds(t, "only this account can open")
			}
			for _, again := range []string{"approve", "reject"} {
				dipper(t, dir, again, id, "--records", ownerFolder).fails(t, 1, "already "+outcome)
			}
		})
	}
}

func TestApprovalCoversOneProposal(t *testing.T) {
	dir, _ := connected(t)
	writeJob(t, dir, strings.Replace(hideJob, "true", "false", 1))
	got := dipper(t, dir, "run", "hide")
	ids := regexp.MustCompile(`(\S+)  remove`).FindAllStringSubmatch(got.stdout, -1)
	if len(ids) != 2 {
		t.Fatalf("want two proposals, got %s", got.stdout)
	}
	dipper(t, dir, "approve", ids[0][1], "--records", ownerFolder).succeeds(t, "approved")
	dipper(t, dir, "show", ids[1][1]).succeeds(t, "Decision:   none yet")
}

func TestWorkspaceCannotDecide(t *testing.T) {
	dir, _ := connected(t)
	id := propose(t, dir)
	dipper(t, dir, "approve", id).fails(t, 1, "only the store's owner can approve", "dipper approve "+id+" --records")
	dipper(t, dir, "reject", id).fails(t, 1, "only the store's owner can reject")

	// An agent could skip the CLI and use its connection directly.
	t.Chdir(dir) // Keeps the socket path short.
	client := http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return new(net.Dialer).DialContext(ctx, "unix", agentSocket)
	}}}
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, "http://store/proposals/"+id+"/decision", strings.NewReader(`{"outcome": "approved"}`))
	if err != nil {
		t.Fatal(err)
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("want no way to decide, got status %d", resp.StatusCode)
	}
	dipper(t, dir, "show", id).succeeds(t, "Decision:   none yet")
}

func TestDamagedDecisionIsNotApproval(t *testing.T) {
	dir, _ := connected(t)
	id := propose(t, dir)
	for _, content := range []string{"", `{"outcome": "maybe"}`} {
		if err := os.WriteFile(filepath.Join(dir, ownerFolder, id+".decision.json"), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		dipper(t, dir, "show", id).fails(t, 1, "damaged")
		dipper(t, dir, "approve", id, "--records", ownerFolder).fails(t, 1, "damaged")
	}
}

func TestServeNeedsPrivateRecords(t *testing.T) {
	dir := workspace(t)
	_, url := practiceStore(t)
	if err := os.Chmod(filepath.Join(dir, ownerFolder), 0o750); err != nil { //nolint:gosec // The test needs a folder that is too open.
		t.Fatal(err)
	}
	serveOnce(t, dir, practice.Token, serveArgs(url)...).fails(t, 1, "other accounts can open", "chmod 700")
}

func TestRepeatedRequestGetsTheFirstAnswer(t *testing.T) {
	dir := workspace(t)
	_, url := practiceStore(t)
	owner := serve(t, dir, url)
	first := dipper(t, dir, "run", "hide", "--request", "monday")
	first.succeeds(t, "Saved proposals: 1")
	saved := records(t, dir)
	if len(saved) != 1 {
		t.Fatalf("want one proposal, got %v", saved)
	}
	id := strings.TrimSuffix(filepath.Base(saved[0]), ".json")
	dipper(t, dir, "show", id).succeeds(t, `Request: "monday"`)

	// As if Dipper stopped after saving the request but before its proposal.
	_ = owner.Process.Kill()
	_ = owner.Wait()
	if err := os.Remove(saved[0]); err != nil {
		t.Fatal(err)
	}
	serve(t, dir, url)
	dipper(t, dir, "run", "hide", "--request", "monday").succeeds(t, first.stdout)
	dipper(t, dir, "run", "hide", "--request", "monday").succeeds(t, first.stdout)
	if again := records(t, dir); !slices.Equal(again, saved) {
		t.Errorf("want only %v, got %v", saved, again)
	}

	// Another request gets the proposal that is still waiting, or a new one after that.
	dipper(t, dir, "run", "hide", "--request", "tuesday").succeeds(t, id)
	dipper(t, dir, "approve", id, "--records", ownerFolder).succeeds(t, "approved")
	dipper(t, dir, "run", "hide", "--request", "wednesday").succeeds(t, "Saved proposals: 1")
	dipper(t, dir, "run", "hide", "--request", "monday").succeeds(t, first.stdout)

	// The same words from someone else are another request.
	writeConfig(t, dir, `{"version": 1, "store": {"socket": "`+ownerFolder+`/owner.sock"}}`)
	dipper(t, dir, "run", "hide", "--request", "monday").succeeds(t, "Saved proposals: 1")
	if all := records(t, dir); len(all) != 2 {
		t.Errorf("want two proposals, got %v", all)
	}

	writeJob(t, dir, `{"remove_from_collection": "gid://shopify/Collection/1001", "when_sold_out": {"max_available": 5, "keep_preorders": true}}`)
	dipper(t, dir, "run", "hide", "--request", "monday").fails(t, 1, "are not the same as in request")
	dipper(t, dir, "run", "hide", "--request", strings.Repeat("x", 201)).fails(t, 1, "at most 200")
	dipper(t, dir, "run", "hide", "--request").fails(t, 2, "--request ID")
}

func TestRunsAtOnceShareAProposal(t *testing.T) {
	dir, store := connected(t)
	var group sync.WaitGroup
	for range 8 {
		group.Go(func() { propose(t, dir) })
	}
	group.Wait()
	if saved := records(t, dir); len(saved) != 1 {
		t.Errorf("want one proposal, got %v", saved)
	}
	// Something else selling out adds one proposal and keeps the first.
	store.SellOut()
	dipper(t, dir, "run", "hide").succeeds(t, "Saved proposals: 2")
	if saved := records(t, dir); len(saved) != 2 {
		t.Errorf("want two proposals, got %v", saved)
	}
}

func TestSameRequestAtOnce(t *testing.T) {
	dir, _ := connected(t)
	var group sync.WaitGroup
	for range 8 {
		group.Go(func() { dipper(t, dir, "run", "hide", "--request", "monday") })
	}
	group.Wait()
	if saved := records(t, dir); len(saved) != 1 {
		t.Errorf("want one proposal, got %v", saved)
	}
}

func TestRejectionIsRemembered(t *testing.T) {
	dir, store := connected(t)
	id := propose(t, dir)
	dipper(t, dir, "reject", id, "--records", ownerFolder, "--because", "back next week").succeeds(t, "rejected")
	got := dipper(t, dir, "run", "hide")
	got.succeeds(t, "Saved proposals: 0\n  "+id)
	got.succeeds(t, `which the owner rejected on `)
	got.succeeds(t, `because "back next week"`)
	dipper(t, dir, "show", id).succeeds(t, `because "back next week"`)
	// Another product is still proposed.
	store.SellOut()
	dipper(t, dir, "run", "hide").succeeds(t, "Saved proposals: 1")

	// A month later, the answer may have changed.
	name := filepath.Join(ownerFolder, id+".decision.json")
	raw, err := os.ReadFile(filepath.Join(dir, name)) //nolint:gosec // Written by this test.
	if err != nil {
		t.Fatal(err)
	}
	put(t, dir, name, regexp.MustCompile(`"decided": "[^"]+"`).ReplaceAllString(string(raw), `"decided": "2020-01-01T00:00:00Z"`))
	dipper(t, dir, "run", "hide").succeeds(t, "Saved proposals: 2")
}
