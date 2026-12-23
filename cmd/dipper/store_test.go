package main

import (
	"bufio"
	"bytes"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/ask-dipper/dipper/internal/practice"
)

const hideJob = `{"remove_from_collection": "gid://shopify/Collection/1001", "when_sold_out": {"max_available": 0, "keep_preorders": true}}`

const (
	agentsList  = `{"stock-bot": {"tools": ["inspect store", "read stock", "run", "show"], "max_run_usd": 0.5}}`
	agentSocket = "../agents/stock-bot/dipper.sock"
)

// workspace has the hide job and an agent's connection, but nobody serving it.
func workspace(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	writeConfig(t, dir, `{"version": 1, "store": {"socket": "`+agentSocket+`"}}`)
	if err := os.Mkdir(filepath.Join(dir, ownerFolder), 0o700); err != nil {
		t.Fatal(err)
	}
	allowAgents(t, dir, agentsList)
	writeJob(t, dir, hideJob)
	return dir
}

func allowAgents(t *testing.T, dir, content string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, ownerFolder, "agents.json"), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func writeJob(t *testing.T, dir, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(dir, "jobs"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "jobs", "hide.json"), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func practiceStore(t *testing.T) (*practice.Store, string) {
	t.Helper()
	store := practice.New()
	return store, open(t, store)
}

// open puts an invented store on a local address.
func open(t *testing.T, store *practice.Store) string {
	t.Helper()
	server := httptest.NewServer(store)
	t.Cleanup(func() {
		server.Close()
		if writes := store.Writes(); len(writes) != 0 {
			t.Errorf("dipper tried to change the store: %v", writes)
		}
	})
	return server.URL
}

func serveArgs(url string) []string {
	return []string{"serve", "--shop", url, "--collection", practice.Collection, "--records", ownerFolder, "--agents", "../agents"}
}

// serve starts the owner's process and waits until it is ready.
func serve(t *testing.T, dir, url string, extra ...string) *exec.Cmd {
	t.Helper()
	return serveWith(t, dir, practice.Token, append(serveArgs(url), extra...)...)
}

func serveWith(t *testing.T, dir, secret string, args ...string) *exec.Cmd {
	t.Helper()
	cmd := exec.CommandContext(t.Context(), binary, args...) //nolint:gosec // Runs the binary built by these tests.
	var stderr bytes.Buffer
	cmd.Dir, cmd.Stdin, cmd.Stderr = dir, strings.NewReader(secret+"\n"), &stderr
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	line, err := bufio.NewReader(stdout).ReadString('\n')
	if err != nil || !strings.Contains(line, `" to its owner`) {
		_ = cmd.Wait()
		t.Fatalf("serve did not start: %q, %v, %s", line, err, stderr.String())
	}
	t.Cleanup(func() {
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	return cmd
}

// serveOnce runs the owner's process when it is expected to refuse to start.
func serveOnce(t *testing.T, dir, token string, args ...string) result {
	t.Helper()
	var stdout, stderr bytes.Buffer
	cmd := exec.CommandContext(t.Context(), binary, args...) //nolint:gosec // Runs the binary built by these tests.
	cmd.Dir, cmd.Stdin, cmd.Stdout, cmd.Stderr = dir, strings.NewReader(token), &stdout, &stderr
	_ = cmd.Run()
	return result{cmd.ProcessState.ExitCode(), stdout.String(), stderr.String()}
}

func connected(t *testing.T) (dir string, store *practice.Store) {
	t.Helper()
	dir = workspace(t)
	store, url := practiceStore(t)
	serve(t, dir, url)
	return dir, store
}

func TestPreviewExplainsEveryProduct(t *testing.T) {
	dir, _ := connected(t)
	got := dipper(t, dir, "run", "hide", "--preview")
	got.succeeds(t, "Nothing was changed")
	remove, keep, _ := strings.Cut(got.stdout, "Would keep: 3")
	if !strings.Contains(remove, "Would remove from the collection: 1\n  \"Coral Tee\" gid://shopify/Product/2001\n    - all 6 counts are 0 or less") {
		t.Errorf("want only Coral Tee removed, got %s", got.stdout)
	}
	for _, want := range []string{
		"\"Drift Hoodie\" gid://shopify/Product/2002\n    - variant \"One size\" still accepts orders",
		"\"Kelp Cap\" gid://shopify/Product/2003\n    - variant \"One size\" has no stock count at \"Harbour Shop\"",
		"\"Tide Shorts\" gid://shopify/Product/2004\n    - variant \"Medium\" has 3 available at \"Harbour Shop\"",
	} {
		if !strings.Contains(keep, want) {
			t.Errorf("want %q kept, got %s", want, keep)
		}
	}
}

func TestPreviewFollowsTheOwnersRule(t *testing.T) {
	dir, _ := connected(t)
	writeJob(t, dir, strings.Replace(strings.Replace(hideJob, "true", "false", 1), `"max_available": 0`, `"max_available": 3`, 1))
	got := dipper(t, dir, "run", "hide", "--preview")
	// A missing count still prevents a suggestion, whatever the rule allows.
	got.succeeds(t, "Would remove from the collection: 3")
	got.succeeds(t, "Would keep: 1\n  \"Kelp Cap\"")
}

func TestReadStock(t *testing.T) {
	dir, _ := connected(t)
	got := dipper(t, dir, "read", "stock")
	for _, want := range []string{
		"Collection: \"Summer Shop\" " + practice.Collection,
		"complete (products: 4)",
		"\"Large\" gid://shopify/ProductVariant/3003",
		"\"Harbour Shop\" gid://shopify/Location/4002: 3",
		"\"Harbour Shop\" gid://shopify/Location/4002: missing (not zero)",
		"accepts orders when none is available",
	} {
		got.succeeds(t, want)
	}
}

func TestInspectStore(t *testing.T) {
	dir, _ := connected(t)
	got := dipper(t, dir, "inspect", "store")
	got.succeeds(t, "\"Summer Shop\" "+practice.Collection)
	got.succeeds(t, "Can change:  nothing")
	got.succeeds(t, "read_inventory, read_locations, read_products")
}

func TestInterruptedReadIsNotUsed(t *testing.T) {
	for _, page := range []string{"Products 2", "Variants 2"} {
		t.Run(page, func(t *testing.T) {
			dir, store := connected(t)
			store.BreakAt(page)
			dipper(t, dir, "read", "stock").fails(t, 1, "stopped before it was complete")
			dipper(t, dir, "run", "hide", "--preview").fails(t, 1, "stopped before it was complete")
			store.BreakAt("")
			dipper(t, dir, "read", "stock").succeeds(t, "complete (products: 4)")
		})
	}
}

func TestIncompleteAnswerIsNotUsed(t *testing.T) {
	for name, test := range map[string]struct{ answer, want string }{
		"not marked complete": {`{"products": []}`, "incomplete"},
		"cut short":           {`{"complete": true, "products": [`, "cut short"},
	} {
		t.Run(name, func(t *testing.T) {
			dir := workspace(t)
			t.Chdir(dir) // Keeps the socket path short.
			writeConfig(t, dir, `{"version": 1, "store": {"socket": "store.sock"}}`)
			listener, err := new(net.ListenConfig).Listen(t.Context(), "unix", "store.sock")
			if err != nil {
				t.Fatal(err)
			}
			server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = io.WriteString(w, test.answer)
			}))
			_ = server.Listener.Close()
			server.Listener = listener
			server.Start()
			defer server.Close()
			dipper(t, dir, "read", "stock").fails(t, 1, test.want)
		})
	}
}

func TestBusyStoreIsAskedAgain(t *testing.T) {
	dir, store := connected(t)
	store.Throttle()
	dipper(t, dir, "read", "stock").succeeds(t, "complete (products: 4)")
}

func TestLosingAccessBlocksReads(t *testing.T) {
	dir, store := connected(t)
	commands := [][]string{{"inspect", "store"}, {"read", "stock"}, {"run", "hide", "--preview"}}

	store.Grant("read_products", "write_products")
	for _, args := range commands {
		dipper(t, dir, args...).fails(t, 1, "more than you allowed (write_products)")
	}
	store.Revoke()
	for _, args := range commands {
		got := dipper(t, dir, args...)
		got.fails(t, 1, "refused the token", "ask the owner")
		if strings.Contains(got.stderr, practice.Token) {
			t.Errorf("stderr reveals the token: %q", got.stderr)
		}
	}
}

func TestServeRefusesToStart(t *testing.T) {
	store, url := practiceStore(t)
	for name, test := range map[string]struct {
		token string
		args  []string
		code  int
		want  string
	}{
		"wrong token":        {"invented-wrong", serveArgs(url), 1, "refused the token"},
		"no token":           {"", serveArgs(url), 1, "one access token"},
		"two lines":          {"invented-a\ninvented-b", serveArgs(url), 1, "one access token"},
		"another collection": {practice.Token, []string{"serve", "--shop", url, "--collection", "gid://shopify/Collection/9", "--records", "r"}, 1, "no collection"},
		"not a collection":   {practice.Token, []string{"serve", "--shop", url, "--collection", "9", "--records", "r"}, 2, "--collection must be"},
		"missing flags":      {practice.Token, []string{"serve", "--shop", url}, 2, "serve needs"},
		"token as a flag":    {practice.Token, append(serveArgs(url), "--token", "x"), 2, "serve"},
		"plain http":         {practice.Token, serveArgs("http://example.myshopify.com"), 2, "--shop must be"},
		"not Shopify":        {practice.Token, serveArgs("https://example.com"), 2, "--shop must be"},
		"lookalike":          {practice.Token, serveArgs("https://example.myshopify.com.example.com"), 2, "--shop must be"},
	} {
		t.Run(name, func(t *testing.T) {
			got := serveOnce(t, t.TempDir(), test.token, test.args...)
			got.fails(t, test.code, test.want)
			if test.token != "" && strings.Contains(got.stderr, test.token) {
				t.Errorf("stderr reveals the token: %q", got.stderr)
			}
		})
	}
	store.Grant("read_products", "write_inventory")
	serveOnce(t, t.TempDir(), practice.Token, serveArgs(url)...).fails(t, 1, "write_inventory")
}

func TestServeDoesNotFollowRedirects(t *testing.T) {
	elsewhere := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("the token was sent to another address")
	}))
	defer elsewhere.Close()
	store := httptest.NewServer(http.RedirectHandler(elsewhere.URL, http.StatusTemporaryRedirect))
	defer store.Close()
	serveOnce(t, t.TempDir(), practice.Token, serveArgs(store.URL)...).fails(t, 1, "HTTP status 307")
}

func TestServeStopsAndRestarts(t *testing.T) {
	dir := workspace(t)
	_, url := practiceStore(t)
	first := serve(t, dir, url)
	serveOnce(t, dir, practice.Token, serveArgs(url)...).fails(t, 1, "already serving")
	dipper(t, dir, "inspect", "store").succeeds(t, "Summer Shop")

	// A crash leaves the socket file behind.
	_ = first.Process.Kill()
	_ = first.Wait()
	dipper(t, dir, "inspect", "store").fails(t, 1, "nothing is serving the store", "dipper serve")

	second := serve(t, dir, url)
	dipper(t, dir, "inspect", "store").succeeds(t, "Summer Shop")
	if err := second.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	if err := second.Wait(); err != nil {
		t.Errorf("stopping should succeed, got %v", err)
	}
	if _, err := os.Lstat(filepath.Join(dir, agentSocket)); !os.IsNotExist(err) {
		t.Errorf("stopping should remove the socket, got %v", err)
	}
}

func TestServeKeepsOtherFiles(t *testing.T) {
	dir := workspace(t)
	_, url := practiceStore(t)
	path := filepath.Join(dir, agentSocket)
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("notes"), 0o600); err != nil {
		t.Fatal(err)
	}
	serveOnce(t, dir, practice.Token, serveArgs(url)...).fails(t, 1, "not a socket")
	if _, err := os.Stat(path); err != nil {
		t.Error(err)
	}
}

func TestStoreCommandsNeedAConnection(t *testing.T) {
	dir := t.TempDir()
	dipper(t, dir, "read", "stock").fails(t, 1, "no dipper.json")
	dipper(t, dir, "init").succeeds(t, "Created")
	dipper(t, dir, "read", "stock").fails(t, 1, "has no store", "its owner gave you")
}

func TestStoreUsageErrors(t *testing.T) {
	dir := t.TempDir()
	dipper(t, dir, "inspect").fails(t, 2, "inspect needs")
	dipper(t, dir, "read", "orders").fails(t, 2, "read needs")
	dipper(t, dir, "run").fails(t, 2, "run needs")
	dipper(t, dir, "run", "hide", "--apply").fails(t, 2, "run needs")
	dipper(t, dir, "show").fails(t, 2, "show needs")
	dipper(t, dir, "run", "../hide", "--preview").fails(t, 2, "not a job name")
}

func TestJobProblems(t *testing.T) {
	dir := workspace(t)
	dipper(t, dir, "validate").succeeds(t, "jobs/hide.json is valid")
	dipper(t, dir, "run", "show", "--preview").fails(t, 1, "no job at jobs/show.json")

	for job, want := range map[string][]string{
		`{}`: {`missing field "remove_from_collection"`, `missing field "when_sold_out"`},
		`{"remove_from_collection": 1, "when_sold_out": {"max_available": null, "keep_preorders": null, "ignore_missing": true}}`: {
			`field "remove_from_collection" must be text`, `field "when_sold_out.max_available" must be a whole number`,
			`field "when_sold_out.keep_preorders" must be true or false`, `unknown field "when_sold_out.ignore_missing"`,
		},
		strings.Replace(hideJob, `: 0`, `: -1`, 1):             {`"when_sold_out.max_available" must be a whole number, 0 or more`},
		strings.Replace(hideJob, `: 0`, `: 0.5`, 1):            {`"when_sold_out.max_available" must be a whole number, 0 or more`},
		`{"remove_from_collection": "x", "when_sold_out": []}`: {`field "when_sold_out" must be a JSON object`},
	} {
		writeJob(t, dir, job)
		dipper(t, dir, "validate").fails(t, 1, want...)
		dipper(t, dir, "run", "hide", "--preview").fails(t, 1, want...)
	}
}

func TestJobCannotNameAnotherCollection(t *testing.T) {
	dir, _ := connected(t)
	writeJob(t, dir, strings.Replace(hideJob, "1001", "1002", 1))
	for _, args := range [][]string{{"run", "hide", "--preview"}, {"run", "hide"}} {
		dipper(t, dir, args...).fails(t, 1, "its owner allowed", practice.Collection)
	}
}

func TestExampleIsValid(t *testing.T) {
	dipper(t, filepath.Join("..", "..", "examples", "hide-sold-out"), "validate").succeeds(t, "jobs/hide.json is valid")
}

func TestValidateStore(t *testing.T) {
	for store, want := range map[string]string{
		`"invented-value"`: `field "store" must be a JSON object`,
		`{}`:               `missing field "store.socket"`,
		`{"socket": ""}`:   `field "store.socket" must be text`,
		`{"socket": "s", "token": "invented-value"}`: `unknown field "store.token"`,
	} {
		dir := t.TempDir()
		writeConfig(t, dir, fmt.Sprintf(`{"version": 1, "store": %s}`, store))
		got := dipper(t, dir, "validate")
		got.fails(t, 1, want)
		if strings.Contains(got.stderr, "invented-value") {
			t.Errorf("stderr repeats a value: %q", got.stderr)
		}
	}
}

func TestAppLoginIsRenewed(t *testing.T) {
	dir := workspace(t)
	store := practice.New()
	store.AllowWrites()
	url := open(t, store)
	args := append(serveArgs(url), "--app-login", "--allow-removals")
	serveOnce(t, dir, "practice-app:wrong", args...).fails(t, 1, "refused the app's login")
	serveOnce(t, dir, "no-colon", args...).fails(t, 2, "CLIENT_ID:CLIENT_SECRET")

	serveWith(t, dir, practice.Login, args...)
	for range 3 {
		dipper(t, dir, "read", "stock").succeeds(t, "Coral Tee")
	}
	if n := store.Logins(); n != 1 {
		t.Errorf("want one token for every read, got %d", n)
	}
	// The token stops working in the middle, and everything carries on.
	store.ExpireToken()
	id := propose(t, dir)
	store.ExpireToken()
	dipper(t, dir, "approve", id, "--records", ownerFolder).succeeds(t, "approved")
	dipper(t, dir, "apply", id, "--records", ownerFolder).succeeds(t, `Removed "Coral Tee"`)
	if n := store.Logins(); n != 5 {
		t.Errorf("want two renewals after two expiries, got %d", n)
	}
	// The app was uninstalled.
	store.Revoke()
	dipper(t, dir, "read", "stock").fails(t, 1, "refused the app's login")
}
