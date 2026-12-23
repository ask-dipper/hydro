package main

import (
	"bytes"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/ask-dipper/dipper/internal/practice"
)

type shop struct {
	*practice.Store
	dir, url string
	owner    *exec.Cmd
}

// approved is a store that allows removals, with one approved proposal.
func approved(t *testing.T) (s *shop, id string) {
	t.Helper()
	s = &shop{dir: workspace(t)}
	s.Store, s.url = practiceStore(t)
	s.AllowWrites()
	s.owner = serve(t, s.dir, s.url, "--allow-removals")
	id = propose(t, s.dir)
	dipper(t, s.dir, "approve", id, "--records", ownerFolder).succeeds(t, "dipper apply "+id)
	return s, id
}

func (s *shop) restart(t *testing.T, args ...string) {
	t.Helper()
	_ = s.owner.Process.Kill()
	_ = s.owner.Wait()
	s.owner = serve(t, s.dir, s.url, args...)
}

func (s *shop) apply(t *testing.T, id string) result {
	t.Helper()
	return dipper(t, s.dir, "apply", id, "--records", ownerFolder)
}

func (s *shop) asked(t *testing.T, want int) {
	t.Helper()
	got := s.Removals()
	if len(got) != want {
		t.Errorf("want the store asked %d times, got %v", want, got)
	}
	for _, product := range got {
		if product != "gid://shopify/Product/2001" {
			t.Errorf("the wrong product was removed: %s", product)
		}
	}
}

func TestApplyRemovesOnce(t *testing.T) {
	s, id := approved(t)
	first := s.apply(t, id)
	first.succeeds(t, `Removed "Coral Tee" gid://shopify/Product/2001 from "Summer Shop"`)
	first.succeeds(t, "the store accepted the change, and the product is no longer in the collection")
	s.restart(t, "--allow-removals")
	again := s.apply(t, id)
	if saved, err := fs.ReadFile(os.DirFS(filepath.Join(s.dir, ownerFolder)), id+".json"); err != nil || strings.Contains(string(saved), "repeated") {
		t.Errorf("whether an answer is a repeat should not be saved: %s %v", saved, err)
	}
	again.succeeds(t, `Already removed "Coral Tee"`)
	again.succeeds(t, "nothing was sent and the store was not checked again")
	s.asked(t, 1)
	dipper(t, s.dir, "show", id).succeeds(t, "Outcome:    removed, tried ")
	dipper(t, s.dir, "read", "stock").succeeds(t, "complete (products: 3)")
	dipper(t, s.dir, "run", "hide").succeeds(t, "Saved proposals: 0")
}

func TestApplyAtOnceRemovesOnce(t *testing.T) {
	s, id := approved(t)
	var group sync.WaitGroup
	var removed, already atomic.Int32
	for range 8 {
		group.Go(func() {
			got := s.apply(t, id)
			got.succeeds(t, "")
			if strings.HasPrefix(got.stdout, "Removed ") {
				removed.Add(1)
			}
			if strings.HasPrefix(got.stdout, "Already removed ") {
				already.Add(1)
			}
		})
	}
	group.Wait()
	if removed.Load() != 1 || already.Load() != 7 {
		t.Errorf("want 1 removed and 7 already removed, got %d and %d", removed.Load(), already.Load())
	}
	s.asked(t, 1)
}

func TestApplyNeedsTheOwnersApproval(t *testing.T) {
	s, _ := approved(t)
	id := propose(t, s.dir)
	s.apply(t, id).fails(t, 1, "has not been approved")
	dipper(t, s.dir, "apply", id).fails(t, 1, "only the store's owner")
	dipper(t, s.dir, "reject", id, "--records", ownerFolder).succeeds(t, "The store was not changed.\n")
	s.apply(t, id).fails(t, 1, "was rejected")
	s.apply(t, "abcdefghij").fails(t, 1, "no proposal")
	s.asked(t, 0)
}

func TestApplyRechecksFirst(t *testing.T) {
	for name, test := range map[string]struct {
		change func(t *testing.T, s *shop)
		want   string
	}{
		"restocked":         {func(_ *testing.T, s *shop) { s.Restock(5) }, `no longer sold out: variant "Small" has 5 available`},
		"token revoked":     {func(_ *testing.T, s *shop) { s.Revoke() }, "refused the token"},
		"permission gone":   {func(_ *testing.T, s *shop) { s.Grant("read_products") }, "needs write_products"},
		"removals disabled": {func(t *testing.T, s *shop) { s.Grant("read_products"); s.restart(t) }, "--allow-removals"},
		"store launched":    {func(_ *testing.T, s *shop) { s.Launch() }, "only with a Shopify development store"},
		"shared list":       {func(_ *testing.T, s *shop) { s.ShareSource() }, "picked by hand"},
		"read interrupted":  {func(_ *testing.T, s *shop) { s.BreakAt("Products 2") }, "nothing was sent"},
		"another store": {func(t *testing.T, s *shop) {
			other := practice.New()
			other.AllowWrites()
			server := httptest.NewServer(other)
			t.Cleanup(func() {
				server.Close()
				if got := other.Removals(); len(got) > 0 {
					t.Errorf("another store was changed: %v", got)
				}
			})
			s.url = server.URL
			s.restart(t, "--allow-removals")
		}, "not what 'dipper serve' is connected to"},
	} {
		t.Run(name, func(t *testing.T) {
			s, id := approved(t)
			test.change(t, s)
			s.apply(t, id).fails(t, 1, test.want)
			s.asked(t, 0)
			dipper(t, s.dir, "show", id, "--records", ownerFolder).succeeds(t, "nothing has been sent to the store")
		})
	}
}

func TestApplyAfterALostReply(t *testing.T) {
	s, id := approved(t)
	s.OnRemoval(practice.LosesReply)
	s.apply(t, id).succeeds(t, "the store's answer was lost, but the product is no longer in the collection")
	s.asked(t, 1)
}

func TestUnknownOutcomeIsNeverSentAgain(t *testing.T) {
	for name, how := range map[string]practice.Removal{"request lost": practice.LosesRequest, "store never acts": practice.Stalls} {
		t.Run(name, func(t *testing.T) {
			s, id := approved(t)
			s.OnRemoval(how)
			s.apply(t, id).fails(t, 1, "the outcome is unknown", "will not send this again")
			s.OnRemoval(practice.Works)
			s.restart(t, "--allow-removals")
			s.apply(t, id).fails(t, 1, "the outcome is unknown")
			s.asked(t, 1)
			dipper(t, s.dir, "show", id).succeeds(t, "Outcome:    unknown")

			// A new proposal, with its own approval, is the way to try again.
			again := propose(t, s.dir)
			dipper(t, s.dir, "approve", again, "--records", ownerFolder).succeeds(t, "approved")
			s.apply(t, again).succeeds(t, "Removed")
			s.asked(t, 2)
			s.apply(t, id).succeeds(t, "a later check found")
			s.asked(t, 2)
		})
	}
}

func TestRefusedRemovalIsFinal(t *testing.T) {
	s, id := approved(t)
	s.OnRemoval(practice.Refuses)
	s.apply(t, id).fails(t, 1, "the store refused the change", "run the job again")
	s.OnRemoval(practice.Works)
	s.apply(t, id).fails(t, 1, "the store refused the change")
	s.asked(t, 1)
}

// The owner's process dies after saving the attempt: once before the store
// hears of it, and once after the store has acted.
func TestCrashDuringApply(t *testing.T) {
	for name, acts := range map[string]bool{"before the store acts": false, "after the store acts": true} {
		t.Run(name, func(t *testing.T) {
			s := &shop{dir: workspace(t), Store: practice.New()}
			s.AllowWrites()
			var victim atomic.Pointer[os.Process]
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if owner := victim.Load(); owner != nil && isRemoval(t, r) {
					if acts {
						s.ServeHTTP(httptest.NewRecorder(), r)
					}
					_ = owner.Kill()
					panic(http.ErrAbortHandler)
				}
				s.ServeHTTP(w, r)
			}))
			defer server.Close()
			s.url = server.URL
			s.owner = serve(t, s.dir, s.url, "--allow-removals")
			id := propose(t, s.dir)
			dipper(t, s.dir, "approve", id, "--records", ownerFolder).succeeds(t, "approved")
			victim.Store(s.owner.Process)
			s.apply(t, id).fails(t, 1, "may or may not have been made")

			victim.Store(nil)
			s.restart(t, "--allow-removals")
			if acts {
				s.apply(t, id).succeeds(t, "a later check found that the product is not in the collection")
				s.asked(t, 1)
			} else {
				s.apply(t, id).fails(t, 1, "the outcome is unknown")
				s.asked(t, 0)
			}
		})
	}
}

func TestDamagedAttemptIsNotIgnored(t *testing.T) {
	s, id := approved(t)
	if err := os.WriteFile(filepath.Join(s.dir, ownerFolder, id+".attempt.json"), []byte(`{`), 0o600); err != nil {
		t.Fatal(err)
	}
	s.apply(t, id).fails(t, 1, "damaged")
	s.asked(t, 0)
}

func TestRemovalsNeedTheRightToken(t *testing.T) {
	dir := workspace(t)
	store, url := practiceStore(t)
	args := append(serveArgs(url), "--allow-removals")
	serveOnce(t, dir, practice.Token, args...).fails(t, 1, "needs write_products")
	store.AllowWrites()
	serveOnce(t, dir, practice.Token, serveArgs(url)...).fails(t, 1, "more than you allowed (write_products)")
	store.Grant("read_products", "write_products", "write_orders")
	serveOnce(t, dir, practice.Token, args...).fails(t, 1, "more than you allowed (write_orders)")
	store.Grant("read_products", "write_products")
	store.Launch()
	serveOnce(t, dir, practice.Token, args...).fails(t, 1, "only with a Shopify development store")
}

func TestInspectShowsRemovals(t *testing.T) {
	s, _ := approved(t)
	dipper(t, s.dir, "inspect", "store").succeeds(t, "Can change:  remove a product from this collection, once its owner approves")
}

// isRemoval reads the request and puts its body back.
func isRemoval(t *testing.T, r *http.Request) bool {
	t.Helper()
	body, err := io.ReadAll(r.Body)
	if err != nil {
		t.Error(err)
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	return bytes.Contains(body, []byte(`"operationName":"Remove"`))
}
