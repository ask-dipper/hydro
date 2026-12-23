// Package broker keeps a store's credentials in the owner's process. Other
// commands reach it through a local socket and can only ask for fixed reads.
package broker

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"syscall"
	"time"

	"github.com/ask-dipper/dipper/internal/stock"
)

// Source is a store connection that can only read.
type Source interface {
	Connection(ctx context.Context) (stock.Connection, error)
	Stock(ctx context.Context) (stock.Snapshot, error)
}

type failure struct {
	Error string `json:"error"`
}

// Listen opens the socket, replacing one left behind by a crashed process.
func Listen(ctx context.Context, socket string) (net.Listener, error) {
	var config net.ListenConfig
	listener, err := config.Listen(ctx, "unix", socket)
	if !errors.Is(err, syscall.EADDRINUSE) {
		return listener, err
	}
	info, statErr := os.Lstat(socket)
	if statErr != nil || info.Mode().Type() != fs.ModeSocket {
		return nil, fmt.Errorf("%s exists and is not a socket", socket)
	}
	var dialer net.Dialer
	conn, dialErr := dialer.DialContext(ctx, "unix", socket)
	if dialErr == nil {
		return nil, errors.Join(fmt.Errorf("another process is already serving on %s", socket), conn.Close())
	}
	if !errors.Is(dialErr, syscall.ECONNREFUSED) {
		return nil, err
	}
	if err := os.Remove(socket); err != nil {
		return nil, err
	}
	return config.Listen(ctx, "unix", socket)
}

// Serve answers reads until ctx ends.
func Serve(ctx context.Context, listener net.Listener, source Source) error {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /connection", answer(source.Connection))
	mux.HandleFunc("GET /stock", answer(source.Stock))
	server := &http.Server{
		Handler: mux, ReadHeaderTimeout: 5 * time.Second,
		// Stop reads in progress when the owner stops the process.
		BaseContext: func(net.Listener) context.Context { return ctx },
	}
	stopped := context.AfterFunc(ctx, func() { _ = server.Close() })
	defer stopped()
	if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func answer[T any](read func(context.Context) (T, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var body any
		body, err := read(r.Context())
		w.Header().Set("Content-Type", "application/json")
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			body = failure{err.Error()}
		}
		// A reader that has gone away has nobody to tell.
		_ = json.MarshalWrite(w, body)
	}
}

// Client asks the owner's process for reads.
type Client struct {
	socket string
	http   *http.Client
}

// NewClient does not connect until the first read.
func NewClient(socket string) *Client {
	return &Client{socket, &http.Client{
		Timeout: 10 * time.Minute,
		Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var dialer net.Dialer
			return dialer.DialContext(ctx, "unix", socket)
		}},
	}}
}

// Connection returns what the owner has allowed.
func (c *Client) Connection(ctx context.Context) (stock.Connection, error) {
	var got stock.Connection
	return got, c.get(ctx, "/connection", &got)
}

// Stock returns a complete snapshot or an error.
func (c *Client) Stock(ctx context.Context) (stock.Snapshot, error) {
	var got stock.Snapshot
	if err := c.get(ctx, "/stock", &got); err != nil {
		return stock.Snapshot{}, err
	}
	if !got.Complete {
		return stock.Snapshot{}, errors.New("the stock read is incomplete, so nothing from it can be used")
	}
	return got, nil
}

func (c *Client) get(ctx context.Context, path string, into any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://store"+path, nil)
	if err != nil {
		return err
	}
	resp, err := c.http.Do(req)
	if op, ok := errors.AsType[*net.OpError](err); ok && op.Op == "dial" {
		return fmt.Errorf("nothing is serving the store on %s; ask its owner to start 'dipper serve'", c.socket)
	}
	if err != nil {
		return errors.New("the store connection stopped before it answered")
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		var failed failure
		if err := json.UnmarshalRead(resp.Body, &failed); err != nil || failed.Error == "" {
			return fmt.Errorf("the store connection answered with status %d", resp.StatusCode)
		}
		return errors.New(failed.Error)
	}
	if err := json.UnmarshalRead(resp.Body, into); err != nil {
		return errors.New("the store connection's answer was cut short or not in the expected form")
	}
	return nil
}
