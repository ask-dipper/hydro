package e2e

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/creack/pty"
	"github.com/zalando/go-keyring"

	"github.com/ask-dipper/dipper/internal/cli"
)

// Keep a single memory-only keychain across commands without touching the
// developer's login keychain. Each command gets a fresh terminal and Env.
func TestConnect(t *testing.T) {
	keyring.MockInit()
	t.Cleanup(keyring.MockRestore)
	dir := t.TempDir()
	run := func(want int, match, command string, answers ...string) {
		t.Helper()
		master, tty, err := pty.Open()
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = master.Close() }()
		var out, diagnostics bytes.Buffer
		env := cli.Env{Dir: dir, Stdin: tty, Stdout: &out, Stderr: tty}
		if len(answers) == 0 && strings.HasPrefix(command, "query ") {
			env.Stderr = &diagnostics
		}
		done := make(chan int, 1)
		defer func() { _ = tty.Close() }()
		go func() {
			code := env.Run(strings.Fields(command))
			// Closing the PTY immediately can discard unread diagnostics on macOS.
			_, _ = tty.Write([]byte{0x04})
			done <- code
		}()
		timer := time.AfterFunc(5*time.Second, func() { _ = master.Close(); _ = tty.Close() })
		defer timer.Stop()
		var screen strings.Builder
		buf := make([]byte, 1024)
		for {
			n, err := master.Read(buf)
			screen.Write(buf[:n])
			if err != nil || strings.HasSuffix(screen.String(), "\x04") {
				break
			}
			if len(answers) > 0 && strings.HasSuffix(screen.String(), ": ") {
				if _, err := io.WriteString(master, answers[0]+"\r"); err != nil {
					t.Fatal(err)
				}
				answers = answers[1:]
			}
		}
		select {
		case code := <-done:
			result := screen.String() + out.String() + diagnostics.String()
			if code != want || !strings.Contains(result, match) || len(answers) != 0 || strings.Contains(result, "unique-secret") {
				t.Fatalf("%s: exit %d, output %q", command, code, result)
			}
		case <-time.After(time.Second):
			t.Fatal("command did not exit")
		}
	}
	const cmd = "connect shopify"
	const domain = "example-shop.myshopify.com"
	file := func() string { return filepath.Join(dir, "connections", "shopify.yaml") }
	read := func() string {
		b, err := os.ReadFile(file())
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	run(1, "not a real store", cmd, "wrong.example")
	run(1, "write access refused", cmd, domain, "demo-write")
	run(1, "missing inventory", cmd, domain, "demo-limited")
	run(1, "could not verify", cmd, domain, "demo-unknown")
	run(1, "invalid demo token", cmd, domain, "unique-secret")
	if _, err := os.Stat(file()); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("failed setup saved a file")
	}
	run(0, "Saved connections/shopify.yaml", cmd, domain, "demo-shop")
	original := read()
	if strings.Contains(original, "demo-shop") || !strings.Contains(original, "simulation: true") {
		t.Fatal(original)
	}
	run(0, "Example Shop  Read-only", "connections")
	run(1, "invalid demo token", cmd, "r", "unique-secret")
	run(0, "Verified (simulation): Example Shop", cmd, "v")
	run(0, "Example Outlet", cmd+" --name outlet", "outlet.myshopify.com", "demo-outlet")
	run(0, "Example Outlet  Read-only", "connections")
	testQueries(t, dir)
	testReorder(t, dir)
	if err := os.CopyFS(filepath.Join(dir, "syncs"), os.DirFS("../../examples/online-shop/syncs")); err != nil {
		t.Fatal(err)
	}
	run(0, "version 1: 4 records", "sync sales")
	run(0, `"timeZone": "America/Denver"`, "data sales")
	run(0, `"from": "2026-05-01"`, "data sales --version 1")
	run(0, `"toExclusive": "2026-05-31"`, "data sales")
	for _, name := range []string{".dipper/state.db", ".dipper/data/shopify/sales/versions.db"} {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || bytes.Contains(b, []byte("demo-shop")) || bytes.Contains(b, []byte("Tea towel")) || bytes.Contains(b, []byte("locationId")) {
			t.Fatalf("missing file, credential or unrelated fields in %s: %v", name, err)
		}
	}
	testBackfill(t, dir)
	if err := os.CopyFS(filepath.Join(dir, "models"), os.DirFS("../../examples/online-shop/models")); err != nil {
		t.Fatal(err)
	}
	run(0, `"net_units": 30`, "model net-units")
	run(0, `"net_units": 7`, "model net-units")
	run(0, `"title": "Blue mug, 12 oz"`, "model sales-report")
	run(0, `"net_units": 30`, "model sales-report")
	run(0, `"from": "2026-05-01"`, "model net-units")
	demoDir := dir
	dir = t.TempDir()
	testLive(t, dir, run)
	dir = demoDir
	if read() != original {
		t.Fatal("settings overwritten")
	}
	first := dir
	dir = t.TempDir()
	if err := os.CopyFS(dir, os.DirFS(first)); err != nil {
		t.Fatal(err)
	}
	run(0, "Not verified", "connections")
	run(1, "no verified access", "data sales --version 1")
	run(1, "no verified access", "model net-units")
	run(1, "no verified access", "query reorder-inputs --from 2026-05-01 --to 2026-05-08")
	run(0, "Example Shop", cmd, "demo-shop")
	dir = first
	if err := os.WriteFile(file(), []byte(strings.ReplaceAll(original, domain, "outlet.myshopify.com")), 0o600); err != nil {
		t.Fatal(err)
	}
	run(1, "bound to another account", cmd)
	run(1, "no verified access", "data sales")
	run(1, "no verified access", "query reorder-inputs --from 2026-05-01 --to 2026-05-08")
	run(0, "Example Outlet", cmd+" --name outlet", "v")
	keyring.MockInitWithError(errors.New("locked"))
	run(1, "protected storage unavailable", cmd+" --name locked", domain)
}
