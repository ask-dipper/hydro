// Package broker keeps a store's credentials in the owner's process. Other
// commands reach it through local sockets, one for each agent and one for the
// owner. Only the owner's can decide on a proposal or carry one out.
package broker

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"syscall"
	"time"

	"github.com/ask-dipper/dipper/internal/stock"
)

// Source is a store connection.
type Source interface {
	Connection(ctx context.Context) (stock.Connection, error)
	Stock(ctx context.Context) (stock.Snapshot, error)
	// Sales reads the stock too, so that both come from one read.
	Sales(ctx context.Context, days int) (stock.Sales, error)
	// Has reports whether the product is in the collection now.
	Has(ctx context.Context, product string) (bool, error)
	// Removal checks that the product can be removed, and returns the one request
	// that does it. That request's error is stock.NotDone only if the change
	// certainly didn't happen.
	Removal(ctx context.Context, product string) (func(context.Context) error, error)
}

const maxRequest = 1 << 16

// maxSalesDays is as far back as Shopify shows orders without more permission.
const maxSalesDays = 60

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

// Connection is where one agent connects.
type Connection struct {
	Agent    string
	Listener net.Listener
}

// Serve answers requests until ctx ends. Each agent can use the tools its owner
// allows. Only the owner's connection can use everything, and decide.
func Serve(ctx context.Context, owner net.Listener, agents []Connection, source Source, records *Records) error {
	// If any connection fails, stop them all.
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	stopped := make(chan error, 1+len(agents))
	start := func(listener net.Listener, handler http.Handler) {
		go func() {
			defer stop()
			stopped <- serve(ctx, listener, handler)
		}()
	}

	anything := func(string) error { return nil }
	owners := routes(source, records, records.owner, anything)
	owners.HandleFunc("GET /proposals", answer(func(*http.Request) ([]Proposal, error) {
		return records.proposals()
	}))
	owners.HandleFunc("POST /proposals/{id}/decision", answer(func(r *http.Request) (Proposal, error) {
		var req decisionRequest
		if err := readBody(r, &req); err != nil {
			return Proposal{}, err
		}
		return records.decide(r.PathValue("id"), req)
	}))
	owners.HandleFunc("POST /proposals/{id}/apply", answer(func(r *http.Request) (Proposal, error) {
		// Finish even if the owner's command stops waiting.
		return records.apply(context.WithoutCancel(r.Context()), source, r.PathValue("id"))
	}))
	start(owner, owners)

	for _, c := range agents {
		caller := Caller{c.Agent, "used the connection given to this agent"}
		mux := routes(source, records, caller, func(tool string) error { return records.allow(c.Agent, tool) })
		mux.HandleFunc("GET /agent", answer(func(*http.Request) (Agent, error) { return records.agent(c.Agent) }))
		start(c.Listener, mux)
	}

	var problems []error
	for range cap(stopped) {
		problems = append(problems, <-stopped)
	}
	return errors.Join(problems...)
}

// routes is what every caller can ask for, if allow lets them use the tool.
func routes(source Source, records *Records, caller Caller, allow func(tool string) error) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /connection", answer(func(r *http.Request) (stock.Connection, error) {
		if err := allow(toolInspect); err != nil {
			return stock.Connection{}, err
		}
		return source.Connection(r.Context())
	}))
	mux.HandleFunc("GET /stock", answer(func(r *http.Request) (stock.Snapshot, error) {
		if err := allow(toolRead); err != nil {
			return stock.Snapshot{}, err
		}
		return source.Stock(r.Context())
	}))
	mux.HandleFunc("GET /sales/{days}", answer(func(r *http.Request) (stock.Sales, error) {
		if err := allow(toolSales); err != nil {
			return stock.Sales{}, err
		}
		days, err := strconv.Atoi(r.PathValue("days"))
		if err != nil || days < 1 || days > maxSalesDays {
			return stock.Sales{}, fmt.Errorf("sales can be read for 1 to %d days", maxSalesDays)
		}
		return records.sales(r.Context(), source, days)
	}))
	mux.HandleFunc("POST /proposals", answer(func(r *http.Request) ([]Proposal, error) {
		if err := allow(toolRun); err != nil {
			return nil, err
		}
		var req Request
		if err := readBody(r, &req); err != nil {
			return nil, err
		}
		return records.propose(r.Context(), source, caller, req)
	}))
	mux.HandleFunc("GET /proposals/{id}", answer(func(r *http.Request) (Proposal, error) {
		if err := allow(toolShow); err != nil {
			return Proposal{}, err
		}
		return records.load(r.PathValue("id"))
	}))
	return mux
}

func serve(ctx context.Context, listener net.Listener, handler http.Handler) error {
	server := &http.Server{
		Handler: handler, ReadHeaderTimeout: 5 * time.Second,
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

type decisionRequest struct {
	Outcome string `json:"outcome"`
	Because string `json:"because,omitzero"`
}

func readBody(r *http.Request, into any) error {
	if err := json.UnmarshalRead(http.MaxBytesReader(nil, r.Body, maxRequest), into, json.RejectUnknownMembers(true)); err != nil {
		return errors.New("the request was not in the expected form")
	}
	return nil
}

func answer[T any](handle func(*http.Request) (T, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var body any
		body, err := handle(r)
		w.Header().Set("Content-Type", "application/json")
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			body = failure{err.Error()}
		}
		// A reader that has gone away has nobody to tell.
		_ = json.MarshalWrite(w, body)
	}
}

// Client asks the owner's process for reads and proposals.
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

// Agent returns what the owner allows the agent using this connection.
func (c *Client) Agent(ctx context.Context) (Agent, error) {
	var got Agent
	return got, c.do(ctx, http.MethodGet, "/agent", nil, &got)
}

// Connection returns what the owner has allowed.
func (c *Client) Connection(ctx context.Context) (stock.Connection, error) {
	var got stock.Connection
	return got, c.do(ctx, http.MethodGet, "/connection", nil, &got)
}

// Stock returns a complete snapshot or an error.
func (c *Client) Stock(ctx context.Context) (stock.Snapshot, error) {
	var got stock.Snapshot
	if err := c.do(ctx, http.MethodGet, "/stock", nil, &got); err != nil {
		return stock.Snapshot{}, err
	}
	if !got.Complete {
		return stock.Snapshot{}, errors.New("the stock read is incomplete, so nothing from it can be used")
	}
	return got, nil
}

// Sales returns a complete read of stock and sales, or an error.
func (c *Client) Sales(ctx context.Context, days int) (stock.Sales, error) {
	var got stock.Sales
	if err := c.do(ctx, http.MethodGet, "/sales/"+strconv.Itoa(days), nil, &got); err != nil {
		return stock.Sales{}, err
	}
	if !got.Complete {
		return stock.Sales{}, errors.New("the sales read is incomplete, so nothing from it can be used")
	}
	return got, nil
}

// Propose saves a proposal for every removal, or one for the whole order.
func (c *Client) Propose(ctx context.Context, job Request) ([]Proposal, error) {
	body, err := json.Marshal(job)
	if err != nil {
		return nil, err
	}
	var got []Proposal
	err = c.do(ctx, http.MethodPost, "/proposals", body, &got)
	if errors.Is(err, errNoAnswer) {
		return nil, fmt.Errorf("%w, so proposals may or may not have been saved; the store was not changed", err)
	}
	return got, err
}

// Decide saves the owner's answer to one proposal. It only works through the
// owner's connection.
func (c *Client) Decide(ctx context.Context, id, outcome, because string) (Proposal, error) {
	body, err := json.Marshal(decisionRequest{outcome, because})
	if err != nil {
		return Proposal{}, err
	}
	var got Proposal
	err = c.do(ctx, http.MethodPost, "/proposals/"+url.PathEscape(id)+"/decision", body, &got)
	if errors.Is(err, errNoAnswer) {
		return Proposal{}, fmt.Errorf("%w, so the decision may or may not have been saved; check with 'dipper show'", err)
	}
	return got, err
}

// Proposal returns one saved proposal.
func (c *Client) Proposal(ctx context.Context, id string) (Proposal, error) {
	var got Proposal
	return got, c.do(ctx, http.MethodGet, "/proposals/"+url.PathEscape(id), nil, &got)
}

// Proposals returns every saved proposal. It only works through the owner's
// connection.
func (c *Client) Proposals(ctx context.Context) ([]Proposal, error) {
	var got []Proposal
	return got, c.do(ctx, http.MethodGet, "/proposals", nil, &got)
}

var errNoAnswer = errors.New("the store connection stopped or its answer was cut short")

// Apply carries out an approved proposal once. If the answer has no outcome, it
// is unknown.
func (c *Client) Apply(ctx context.Context, id string) (Proposal, error) {
	var got Proposal
	err := c.do(ctx, http.MethodPost, "/proposals/"+url.PathEscape(id)+"/apply", nil, &got)
	if errors.Is(err, errNoAnswer) {
		return Proposal{}, fmt.Errorf("%w, so the change may or may not have been made; run the same command again to check, which never sends it twice", err)
	}
	return got, err
}

func (c *Client) do(ctx context.Context, method, path string, body []byte, into any) error {
	req, err := http.NewRequestWithContext(ctx, method, "http://store"+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	resp, err := c.http.Do(req)
	if op, ok := errors.AsType[*net.OpError](err); ok && op.Op == "dial" {
		if errors.Is(err, fs.ErrPermission) {
			return fmt.Errorf("this account is not allowed to use %s", c.socket)
		}
		return fmt.Errorf("nothing is serving the store on %s; ask its owner to start 'dipper serve'", c.socket)
	}
	if err != nil {
		return errNoAnswer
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
		return errNoAnswer
	}
	return nil
}
