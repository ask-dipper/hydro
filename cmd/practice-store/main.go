// Command practice-store runs an invented store on this machine for demos.
package main

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"slices"
	"time"

	"github.com/ask-dipper/dipper/internal/practice"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "practice-store:", err)
		os.Exit(1)
	}
}

func run() error {
	var config net.ListenConfig
	listener, err := config.Listen(context.Background(), "tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	fmt.Printf("http://%s\n", listener.Addr())
	store := practice.New()
	// The invented token can change the store only if asked to, like a real one.
	if slices.Contains(os.Args[1:], "--writable") {
		store.AllowWrites()
	}
	server := &http.Server{Handler: store, ReadHeaderTimeout: 5 * time.Second}
	return server.Serve(listener)
}
