package main

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// records lists the proposals in the owner's folder.
func records(t *testing.T, dir string) []string {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(dir, "..", "records", "*"))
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
		"store.sock (identity not checked)",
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
	if err := os.Remove(filepath.Join(dir, "..", "records")); err != nil {
		t.Fatal(err)
	}
	dipper(t, dir, "run", "hide").fails(t, 1, "could not save the proposal for gid://shopify/Product/2001")
}

func TestLostProposalReplyIsUnknown(t *testing.T) {
	dir := workspace(t)
	t.Chdir(dir) // Keeps the socket path short.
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
