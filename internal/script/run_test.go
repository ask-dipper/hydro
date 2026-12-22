package script

import (
	"context"
	"errors"
	"os"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Only the child holds this lock. Killing a shell without the program it is
// waiting for would leave the lock held after Dipper reports cancellation.
func TestStopForegroundGroup(t *testing.T) {
	dir := t.TempDir()
	f, err := os.CreateTemp(dir, "lock")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	cmd := Command{
		Program: "sh", Dir: dir, MaxOutput: 1024,
		Stderr: &cancelOnReady{cancel: cancel}, Env: []string{"PATH=" + os.Getenv("PATH")},
		Args: []string{"-c", `python3 -c '
import fcntl, sys, time
with open(sys.argv[1]) as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    print("locked", file=sys.stderr, flush=True)
    time.sleep(10)
' "$1"; echo unexpected`, "routine", f.Name()},
	}
	if data, err := cmd.Run(ctx, nil); !errors.Is(err, context.Canceled) || data != nil {
		t.Fatalf("cancellation: %q, %v", data, err)
	}
	released := make(chan error, 1)
	go func() { released <- syscall.Flock(int(f.Fd()), syscall.LOCK_EX) }()
	select {
	case <-time.After(3 * time.Second):
		t.Fatal("child still holding its lock")
	case err := <-released:
		if err != nil {
			t.Fatal(err)
		}
	}
}

type cancelOnReady struct {
	cancel context.CancelFunc
	stderr strings.Builder
}

func (w *cancelOnReady) Write(p []byte) (int, error) {
	w.stderr.Write(p)
	if strings.Contains(w.stderr.String(), "locked\n") {
		w.cancel()
	}
	return len(p), nil
}
