package cli

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/ask-dipper/dipper/internal/broker"
	"github.com/ask-dipper/dipper/internal/shopify"
	"github.com/ask-dipper/dipper/internal/stock"
)

// serveStore runs in the owner's terminal. The token arrives on stdin so that
// it never appears in arguments, the environment or a workspace file.
func serveStore(ctx context.Context, args []string, stdin io.Reader, stdout io.Writer) error {
	flags := flag.NewFlagSet("serve", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	shop := flags.String("shop", "", "")
	collection := flags.String("collection", "", "")
	socket := flags.String("socket", "", "")
	if err := flags.Parse(args); err != nil {
		return usageError("serve: " + err.Error())
	}
	if flags.NArg() > 0 || *shop == "" || *collection == "" || *socket == "" {
		return usageError("serve needs --shop, --collection and --socket, and nothing else")
	}
	token, err := readToken(stdin)
	if err != nil {
		return err
	}
	store, err := shopify.New(*shop, *collection, token)
	if err != nil {
		return usageError(err.Error())
	}

	ctx, stop := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
	defer stop()
	connection, err := store.Connection(ctx)
	if err != nil {
		return err
	}
	listener, err := broker.Listen(ctx, *socket)
	if err != nil {
		return err
	}
	if _, err := fmt.Fprintf(stdout, "Serving read-only stock for %q on %s. Press Ctrl-C to stop.\n", connection.Collection.Title, *socket); err != nil {
		return errors.Join(err, listener.Close())
	}
	return broker.Serve(ctx, listener, store)
}

func readToken(stdin io.Reader) (string, error) {
	// Typing a token at a prompt would show it on screen.
	if file, ok := stdin.(*os.File); ok {
		if info, err := file.Stat(); err == nil && info.Mode()&os.ModeCharDevice != 0 {
			return "", usageError("serve reads the store's access token from stdin; pipe it from your password manager")
		}
	}
	raw, err := io.ReadAll(io.LimitReader(stdin, 4096))
	if err != nil {
		return "", errors.New("could not read the access token from stdin")
	}
	token := string(bytes.TrimSpace(raw))
	if token == "" || strings.ContainsFunc(token, func(r rune) bool { return r <= ' ' || r > '~' }) {
		return "", errors.New("stdin must contain one access token and nothing else")
	}
	return token, nil
}

func storeClient() (*broker.Client, error) {
	c, err := loadConfig()
	if err != nil {
		return nil, err
	}
	if c.socket == "" {
		return nil, fmt.Errorf("%s has no store; add \"store\": {\"socket\": \"PATH\"} with the path its owner gave to 'dipper serve'", configFile)
	}
	return broker.NewClient(c.socket), nil
}

func inspectStore(ctx context.Context, stdout io.Writer) error {
	client, err := storeClient()
	if err != nil {
		return err
	}
	connection, err := client.Connection(ctx)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(stdout, `Store:       %s
Collection:  %s
Can read:    products in this collection, and their stock by variant and location
Can change:  nothing
Token scope: %s
`, connection.Source, describe(connection.Collection), strings.Join(connection.Access, ", "))
	return err
}

func readStock(ctx context.Context, stdout io.Writer) error {
	client, err := storeClient()
	if err != nil {
		return err
	}
	snapshot, err := client.Stock(ctx)
	if err != nil {
		return err
	}
	var out strings.Builder
	header(&out, snapshot)
	for _, p := range snapshot.Products {
		fmt.Fprintf(&out, "\n%s\n", describe(p.Item))
		for _, v := range p.Variants {
			preorder := ""
			if v.Preorder {
				preorder = ", accepts orders when none is available"
			}
			fmt.Fprintf(&out, "  %s%s\n", describe(v.Item), preorder)
			for _, c := range v.Counts {
				available := "missing (not zero)"
				if c.Available != nil {
					available = fmt.Sprint(*c.Available)
				}
				fmt.Fprintf(&out, "    %s: %s\n", describe(c.Location), available)
			}
			if len(v.Counts) == 0 {
				out.WriteString("    no counts at any location (not zero)\n")
			}
		}
	}
	_, err = io.WriteString(stdout, out.String())
	return err
}

func previewJob(ctx context.Context, name string, stdout io.Writer) error {
	path, err := jobPath(name)
	if err != nil {
		return err
	}
	client, err := storeClient()
	if err != nil {
		return err
	}
	j, err := loadJob(path)
	if err != nil {
		return err
	}
	snapshot, err := client.Stock(ctx)
	if err != nil {
		return err
	}
	if snapshot.Collection.ID != j.collection {
		return fmt.Errorf("%s: field \"remove_from_collection\" is not the collection its owner allowed, %s", path, snapshot.Collection.ID)
	}

	var remove, keep strings.Builder
	removed := 0
	for _, p := range snapshot.Products {
		soldOut, reasons := j.soldOut.Judge(p)
		out := &keep
		if soldOut {
			out = &remove
			removed++
		}
		fmt.Fprintf(out, "  %s\n", describe(p.Item))
		for _, reason := range reasons {
			fmt.Fprintf(out, "    - %s\n", reason)
		}
	}
	var out strings.Builder
	header(&out, snapshot)
	fmt.Fprintf(&out, "Rule:       %s\n", j.file)
	fmt.Fprintf(&out, "\nWould remove from the collection: %d\n%s", removed, remove.String())
	fmt.Fprintf(&out, "\nWould keep: %d\n%s", len(snapshot.Products)-removed, keep.String())
	out.WriteString("\nThis is a preview. Nothing was changed.\n")
	_, err = io.WriteString(stdout, out.String())
	return err
}

func header(out *strings.Builder, s stock.Snapshot) {
	fmt.Fprintf(out, "Store:      %s\n", s.Source)
	fmt.Fprintf(out, "Collection: %s\n", describe(s.Collection))
	fmt.Fprintf(out, "Read:       %s to %s, complete (products: %d)\n",
		s.Started.Format(time.RFC3339), s.Finished.Format(time.RFC3339), len(s.Products))
}

// describe quotes titles because they come from the store and could contain
// terminal control characters.
func describe(i stock.Item) string { return fmt.Sprintf("%q %s", i.Title, i.ID) }
