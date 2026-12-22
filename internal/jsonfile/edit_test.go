package jsonfile

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ask-dipper/dipper/internal/item"
)

// Reproduce a different program making an edit in the interval between
// validation and delivery. It doesn't participate in Dipper's lock.
func TestOutsideChangeDuringCheck(t *testing.T) {
	for _, kind := range []string{"edit", "replace", "add", "link"} {
		t.Run(kind, func(t *testing.T) {
			dir := t.TempDir()
			root, err := os.OpenRoot(dir)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = root.Close() }()
			if err := root.Mkdir(".dipper", 0o700); err != nil {
				t.Fatal(err)
			}
			original := []byte(`{"things":[{"name":"One","state":"new"}]}`)
			changed := []byte(`{"things":[{"name":"One","state":"out"}]}`)
			if err := root.WriteFile("data.json", original, 0o600); err != nil {
				t.Fatal(err)
			}
			j, err := Lock(dir)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = j.Close() }()
			receipt, err := j.Stage("data.json")
			if err != nil {
				t.Fatal(err)
			}
			c := Collection{Path: filepath.Join(dir, "data.json"), Name: "things", Key: "name", Adding: kind == "add"}
			want := changed
			check := func(item.Item) error {
				switch kind {
				case "link", "replace":
					want = original
					if err := root.WriteFile("other.json", original, 0o600); err != nil {
						t.Fatal(err)
					}
					if kind == "link" {
						if err := root.Remove("data.json"); err != nil {
							t.Fatal(err)
						}
						return root.Symlink("other.json", "data.json")
					}
					return root.Rename("other.json", "data.json")
				default:
					return root.WriteFile("data.json", changed, 0o600)
				}
			}
			set := item.Item{"state": "done"}
			if c.Adding {
				err = c.Add(receipt, "Two", set, []string{"state"}, check)
			} else {
				err = c.Update(receipt, "One", set, check)
			}
			if err == nil || !strings.Contains(err.Error(), "destination changed") {
				t.Fatalf("outside %s not detected: %v", kind, err)
			}
			if delivered, err := receipt.Check(); err != nil || delivered {
				t.Fatalf("receipt: %t, %v", delivered, err)
			}
			if got, err := root.ReadFile("data.json"); err != nil || !bytes.Equal(got, want) {
				t.Fatalf("overwrote the concurrent change: %v", err)
			}
		})
	}
}
