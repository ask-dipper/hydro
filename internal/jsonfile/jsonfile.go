// Package jsonfile treats a JSON file as an outside system. It stands in for
// real ones while Dipper is being built.
package jsonfile

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"

	"github.com/ask-dipper/dipper/internal/item"
)

// Collection is a named list of items in a file. Key is the field that tells
// them apart.
type Collection struct {
	Path, Name, Key string
	Adding          bool
}

// Get returns one item, or nil if there isn't one with that name.
func (c Collection) Get(name string) (item.Item, error) {
	items, err := c.Items()
	return items[item.Identity(name)], err
}

// Items returns every item by name.
func (c Collection) Items() (map[string]item.Item, error) {
	raw, err := os.ReadFile(c.Path)
	if err != nil {
		return nil, err
	}
	list, err := c.list(raw)
	if err != nil {
		return nil, err
	}
	return c.index(list)
}

func (c Collection) index(list []item.Item) (map[string]item.Item, error) {
	items := map[string]item.Item{}
	numeric := map[string]bool{}
	for _, i := range list {
		if _, text := i[c.Key].(string); c.Adding && !text {
			return nil, fmt.Errorf("can't add to %q: %s must be text for new items", c.Name, c.Key)
		}
		if number, ok := i[c.Key].(json.Number); ok {
			value, plain := item.Number(number)
			if !plain || numeric[value.RatString()] {
				return nil, fmt.Errorf("%s needs a distinct plain number for %s", c.Name, c.Key)
			}
			numeric[value.RatString()] = true
		}
		name, _ := item.Text(i[c.Key])
		name = item.Identity(name)
		if name == "" || items[name] != nil {
			return nil, fmt.Errorf("%s: everything in %q needs a different %s (found %q). If another field tells them apart, set named_by", c.Path, c.Name, c.Key, name)
		}
		items[name] = i
	}
	return items, nil
}

func (c Collection) list(raw []byte) ([]item.Item, error) {
	// A different reader might use the first of two values rather
	// than the last. Check even fields the edit itself leaves alone.
	if !json.RawMessage(raw).IsValid() {
		return nil, fmt.Errorf("%s: expected valid JSON without repeated field names", c.Path)
	}
	var file map[string]json.RawMessage
	if err := item.Decode(raw, &file); err != nil {
		return nil, fmt.Errorf("%s: %w", c.Path, err)
	}
	var list []item.Item
	if file[c.Name] == nil {
		return nil, fmt.Errorf("%s has no list called %q", c.Path, c.Name)
	}
	if err := item.Decode(file[c.Name], &list); err != nil {
		return nil, fmt.Errorf("%s: %q: %w", c.Path, c.Name, err)
	}
	if list == nil {
		return nil, fmt.Errorf("%s: %q must be a list; use [] for an empty list", c.Path, c.Name)
	}
	return list, nil
}

// Update changes fields of one item, if check accepts it as it is now. An
// error must be reconciled with the receipt before recording failure.
func (c Collection) Update(receipt Receipt, name string, set item.Item, check func(now item.Item) error) error {
	return c.edit(receipt, name, check, func(raw []byte, list []item.Item) ([]byte, []item.Item, error) {
		for i := range list {
			if found, _ := item.Text(list[i][c.Key]); found != name {
				continue
			}
			for field, value := range set {
				encoded, err := item.Encode(value)
				if err != nil {
					return nil, nil, err
				}
				key, err := item.Encode(field)
				if err != nil {
					return nil, nil, err
				}
				_, exists := list[i][field]
				// Find it afresh each time, because the last edit moved things.
				where, err := locate(raw, c.Name, i, field, exists)
				if err != nil {
					return nil, nil, err
				}
				if !exists {
					encoded = []byte(", " + string(key) + ": " + string(encoded))
				}
				raw = splice(raw, where, encoded)
			}
			list[i] = list[i].With(set)
			return raw, list, nil
		}
		return nil, nil, fmt.Errorf("%s isn't there any more", name)
	})
}

// Add puts a new item at the end, with its fields in the order given, if check
// accepts what is there now (nil when the name is free). Check the receipt
// before recording a failure.
func (c Collection) Add(receipt Receipt, name string, set item.Item, fields []string, check func(now item.Item) error) error {
	return c.edit(receipt, name, check, func(raw []byte, list []item.Item) ([]byte, []item.Item, error) {
		added := item.Item{c.Key: name}.With(set)
		var parts []string
		for _, field := range append([]string{c.Key}, fields...) {
			if _, ok := added[field]; !ok {
				continue // optional, and left out
			}
			value, err := item.Encode(added[field])
			if err != nil {
				return nil, nil, err
			}
			key, err := item.Encode(field)
			if err != nil {
				return nil, nil, err
			}
			parts = append(parts, string(key)+": "+string(value))
		}
		text := "{ " + strings.Join(parts, ", ") + " }"

		where, err := locate(raw, c.Name, -1, "", true)
		if err != nil {
			return nil, nil, err
		}
		if where.last.end > 0 {
			// Copy the spacing before the last item, so the file stays tidy.
			before := bytes.TrimRight(raw[:where.last.start], " \t\r\n")
			text = "," + string(raw[len(before):where.last.start]) + text
			where.span = span{where.last.end, where.last.end}
		} else {
			where.span = span{where.start + 1, where.start + 1}
		}
		return splice(raw, where, []byte(text)), append(list, added), nil
	})
}

// edit rewrites the file in one step. The change is made to the text, so the
// rest of the file stays as it was written, then compared with what the data
// should now be.
func (c Collection) edit(
	receipt Receipt, name string, check func(item.Item) error, change func([]byte, []item.Item) ([]byte, []item.Item, error),
) (err error) {
	// Hold a lock, so two changes at once can't undo each other.
	folder, err := os.Open(filepath.Dir(c.Path))
	if err != nil {
		return err
	}
	defer func() { _ = folder.Close() }()
	if err := syscall.Flock(int(folder.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	// Validate and edit one read. Keep the descriptor through delivery so
	// replacing the file cannot recycle the original file identity.
	f, err := os.Open(c.Path)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	original, err := f.Stat()
	if err != nil {
		return err
	}
	if !original.Mode().IsRegular() {
		return fmt.Errorf("%s is not a regular file", c.Path)
	}
	raw, err := io.ReadAll(f)
	if err != nil {
		return err
	}
	list, err := c.list(raw)
	if err != nil {
		return err
	}
	current, err := c.index(list)
	if err != nil {
		return err
	}
	if err := check(current[item.Identity(name)]); err != nil {
		return err
	}
	var want map[string]any
	if err := item.Decode(raw, &want); err != nil {
		return err
	}
	edited, list, err := change(raw, list)
	if err != nil {
		return fmt.Errorf("%s: %w", c.Path, err)
	}
	wanted := make([]any, len(list))
	for i := range list {
		wanted[i] = map[string]any(list[i])
	}
	want[c.Name] = wanted
	var got map[string]any
	if !json.RawMessage(edited).IsValid() || item.Decode(edited, &got) != nil || !reflect.DeepEqual(got, want) {
		return fmt.Errorf("%s isn't written in a way Dipper can safely edit", c.Path)
	}
	return receipt.publish(original, raw, edited)
}

type span struct{ start, end int }

type place struct {
	span
	last span // the last item, when looking for a list
}

func splice(raw []byte, where place, text []byte) []byte {
	return bytes.Join([][]byte{raw[:where.start], text, raw[where.end:]}, nil)
}

// locate finds a list in the file or, if index isn't negative, one field of one
// item in it. For a field that doesn't exist yet, that's just after the last one.
func locate(raw []byte, list string, index int, field string, exists bool) (place, error) {
	where, err := member(raw, span{0, len(raw)}, list)
	if err != nil {
		return place{}, err
	}
	items, err := members(raw, where)
	if err != nil {
		return place{}, err
	}
	if index < 0 {
		found := place{span: where}
		if len(items) > 0 {
			found.last = items[len(items)-1].span
		}
		return found, nil
	}
	if !exists {
		fields, err := members(raw, items[index].span)
		if err != nil {
			return place{}, err
		}
		end := fields[len(fields)-1].end
		return place{span: span{end, end}}, nil
	}
	where, err = member(raw, items[index].span, field)
	return place{span: where}, err
}

func member(raw []byte, in span, key string) (span, error) {
	all, err := members(raw, in)
	if err != nil {
		return span{}, err
	}
	var found *span
	for _, m := range all {
		if m.key != key {
			continue
		}
		if found != nil {
			return span{}, fmt.Errorf("%q is there twice", key)
		}
		found = &m.span
	}
	if found == nil {
		return span{}, fmt.Errorf("there is no %q", key)
	}
	return *found, nil
}

type entry struct {
	key string // empty in a list
	span
}

// members finds where each value in an object or list starts and ends.
func members(raw []byte, in span) ([]entry, error) {
	dec := json.NewDecoder(bytes.NewReader(raw[in.start:in.end]))
	open, err := dec.Token()
	if err != nil {
		return nil, err
	}
	var all []entry
	for dec.More() {
		var e entry
		if open == json.Delim('{') {
			key, err := dec.Token()
			if err != nil {
				return nil, err
			}
			e.key, _ = key.(string)
		}
		var value json.RawMessage
		if err := dec.Decode(&value); err != nil {
			return nil, err
		}
		e.end = in.start + int(dec.InputOffset())
		e.start = e.end - len(value)
		all = append(all, e)
	}
	return all, nil
}
