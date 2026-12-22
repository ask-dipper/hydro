package workspace

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"
)

// CheckNotes confirms a definition points at a readable kind of file,
// without reading the advice during offline validation.
func (w Workspace) CheckNotes(name string) error {
	if name == "" {
		return nil
	}
	_, err := w.noteFile(filepath.Clean(name), false)
	return err
}

// Notes combines exact item headings in filename order. A file referenced
// by multiple actions or a routine contributes only once. Each displayed
// reminder is one line; earlier decisions already store this text.
func (w Workspace) Notes(files []string) (map[string]string, error) {
	names := make([]string, 0, len(files))
	for _, file := range files {
		if file != "" {
			names = append(names, filepath.Clean(file))
		}
	}
	slices.Sort(names)
	result := map[string]string{}
	for _, name := range slices.Compact(names) {
		data, err := w.noteFile(name, true)
		if err != nil {
			return nil, err
		}
		for heading, lines := range sections(data) {
			text := strings.Join(lines, " ")
			if previous, ok := result[heading]; ok {
				text = previous + "\n" + text
			}
			result[heading] = text
		}
	}
	return result, nil
}

func sections(data []byte) map[string][]string {
	sections := map[string][]string{}
	var heading string
	for line := range strings.Lines(string(data)) {
		if h, ok := strings.CutPrefix(line, "## "); ok {
			heading = strings.TrimSpace(h)
			continue
		}
		if strings.HasPrefix(line, "# ") {
			heading = ""
			continue
		}
		if text := strings.TrimSpace(line); heading != "" && text != "" {
			sections[heading] = append(sections[heading], text)
		}
	}
	return sections
}

func (w Workspace) noteFile(name string, read bool) ([]byte, error) {
	if !filepath.IsLocal(name) {
		return nil, fmt.Errorf("notes %q must be inside the notes folder", name)
	}
	path := filepath.Join("notes", name)
	folder := filepath.Join(w.Dir, "notes")
	info, err := os.Lstat(folder)
	if err != nil || !info.IsDir() {
		return nil, fmt.Errorf("%s: use a notes folder inside this workspace, not a link", path)
	}
	root, err := os.OpenRoot(folder)
	if err != nil {
		return nil, err
	}
	defer func() { _ = root.Close() }()
	info, err = root.Stat(name)
	if err != nil {
		return nil, fmt.Errorf("%s: expected a file inside the notes folder", path)
	}
	const maxBytes = 1 << 20
	if !info.Mode().IsRegular() || info.Size() > maxBytes {
		return nil, fmt.Errorf("%s: use a regular notes file of at most 1 MiB", path)
	}
	if !read {
		return nil, nil
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, fmt.Errorf("could not open %s", path)
	}
	defer func() { _ = f.Close() }()
	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil || len(data) > maxBytes || !utf8.Valid(data) {
		return nil, fmt.Errorf("%s: use valid UTF-8 text of at most 1 MiB", path)
	}
	return data, nil
}
