// Package script bounds the exchange with a trusted local program. This
// isn't isolation: the program has the caller's file and network access.
package script

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"syscall"
	"time"
)

// Command starts with an empty environment unless variables are listed.
type Command struct {
	Program   string
	Args      []string
	Dir       string
	Env       []string
	Stderr    io.Writer
	MaxOutput int
}

// ErrTooLarge means that even a valid prefix of stdout must be discarded.
var ErrTooLarge = errors.New("script output limit exceeded")

// Run waits up to 15 seconds for a complete answer from a foreground command.
// Use a private process group so cancelling a shell stops the program it is
// waiting for too. A program that detaches itself is outside this guarantee.
func (c Command) Run(parent context.Context, data []byte) ([]byte, error) {
	// Preserve signals deliberately ignored by the caller, e.g. nohup.
	var listen []os.Signal
	for _, sig := range []os.Signal{os.Interrupt, syscall.SIGTERM, syscall.SIGHUP} {
		if !signal.Ignored(sig) {
			listen = append(listen, sig)
		}
	}
	if len(listen) > 0 {
		interrupted, stop := signal.NotifyContext(parent, listen...)
		defer stop()
		parent = interrupted
	}
	ctx, cancel := context.WithTimeout(parent, 15*time.Second)
	defer cancel()
	out := output{limit: c.MaxOutput, cancel: cancel}
	cmd := exec.CommandContext(ctx, c.Program, c.Args...) //nolint:gosec // the caller explicitly chose to run workspace code
	cmd.Dir = c.Dir
	cmd.Env = append([]string{}, c.Env...)
	cmd.Stdin = bytes.NewReader(data)
	cmd.Stdout = &out
	cmd.Stderr = c.Stderr
	// The terminal belongs to Dipper for approvals, never to scripts.
	// A separate session also gives the command its own process group.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.Cancel = func() error {
		err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		if errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return err
	}
	// An inherited pipe should not hold the CLI open indefinitely.
	cmd.WaitDelay = time.Second
	err := cmd.Run()
	switch {
	case out.full:
		return nil, ErrTooLarge
	case ctx.Err() != nil:
		return nil, ctx.Err()
	case err != nil:
		return nil, err
	}
	return out.data.Bytes(), nil
}

type output struct {
	data   bytes.Buffer
	limit  int
	full   bool
	cancel context.CancelFunc
}

func (o *output) Write(p []byte) (int, error) {
	if len(p) > o.limit-o.data.Len() {
		o.full = true
		o.cancel()
		return 0, ErrTooLarge
	}
	return o.data.Write(p)
}
