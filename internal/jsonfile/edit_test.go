package jsonfile

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ask-dipper/dipper/internal/item"
)

func staged(t *testing.T) (*os.Root, []byte, Collection, Receipt) {
	t.Helper()
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = root.Close() })
	if err := root.Mkdir(".dipper", 0o700); err != nil {
		t.Fatal(err)
	}
	original := []byte(`{"things":[{"name":"One","state":"new"}]}`)
	if err := root.WriteFile("data.json", original, 0o600); err != nil {
		t.Fatal(err)
	}
	j, err := Lock(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = j.Close() })
	receipt, err := j.Stage("data.json")
	if err != nil {
		t.Fatal(err)
	}
	c := Collection{Path: filepath.Join(dir, "data.json"), Name: "things", Key: "name"}
	return root, original, c, receipt
}

// Independently protect the last step even if a caller bypasses the
// connection's field-list check. Decoding a duplicate alone would hide it.
func TestRefuseRepeatedOutputField(t *testing.T) {
	root, original, c, receipt := staged(t)
	c.Adding = true
	err := c.Add(receipt, "Two", item.Item{"state": "done"}, []string{"state", "state"}, func(item.Item) error { return nil })
	if err == nil || !strings.Contains(err.Error(), "safely edit") {
		t.Fatalf("repeated field accepted: %v", err)
	}
	if got, err := root.ReadFile("data.json"); err != nil || !bytes.Equal(got, original) {
		t.Fatalf("destination changed: %v", err)
	}
	if made, err := receipt.Check(); err != nil || made {
		t.Fatalf("delivered: %v, %v", made, err)
	}
}

// Reproduce a different program making an edit in the interval between
// validation and delivery. It doesn't participate in Dipper's lock.
func TestOutsideChangeDuringCheck(t *testing.T) {
	for _, kind := range []string{"edit", "replace", "add", "link"} {
		t.Run(kind, func(t *testing.T) {
			root, original, c, receipt := staged(t)
			c.Adding = kind == "add"
			changed := []byte(`{"things":[{"name":"One","state":"out"}]}`)
			var err error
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
