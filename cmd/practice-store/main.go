// Command practice-store runs an invented store on this machine for demos.
package main

import (
	"context"
	"encoding/json/v2"
	"fmt"
	"net"
	"net/http"
	"os"
	"slices"
	"strconv"
	"time"

	"github.com/ask-dipper/hydro/internal/practice"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "practice-store:", err)
		os.Exit(1)
	}
}

func run() error {
	// For scripts/test-store, which gives the same orders to a real store.
	if len(os.Args) == 3 && os.Args[1] == "--orders" {
		day, err := time.Parse(time.DateOnly, os.Args[2])
		if err != nil {
			return err
		}
		// By noon in London, it is the same date in the invented shop.
		for _, order := range practice.NewRestock(day.Add(12 * time.Hour)).Orders() {
			raw, err := json.Marshal(order)
			if err != nil {
				return err
			}
			fmt.Printf("%s\n", raw)
		}
		return nil
	}
	port := "0" // Any free one.
	if i := slices.Index(os.Args, "--port"); i > 0 && i+1 < len(os.Args) {
		port = os.Args[i+1]
	}
	var config net.ListenConfig
	listener, err := config.Listen(context.Background(), "tcp", net.JoinHostPort("127.0.0.1", port))
	if err != nil {
		return err
	}
	fmt.Printf("http://%s\n", listener.Addr())
	store := practice.New()
	if slices.Contains(os.Args[1:], "--restock") {
		store = practice.NewRestock(time.Now())
	}
	// For scripts/reorder-trial.sh. The number chooses the store.
	if i := slices.Index(os.Args, "--trial"); i > 0 && i+1 < len(os.Args) {
		seed, err := strconv.ParseUint(os.Args[i+1], 10, 64)
		if err != nil {
			return err
		}
		store = practice.NewTrial(time.Now(), seed).Store
	}
	// The invented token can change the store only if asked to, like a real one.
	if slices.Contains(os.Args[1:], "--writable") {
		store.AllowWrites()
	}
	server := &http.Server{Handler: store, ReadHeaderTimeout: 5 * time.Second}
	return server.Serve(listener)
}
