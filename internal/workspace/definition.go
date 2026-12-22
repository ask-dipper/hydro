package workspace

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// Open the folder from the workspace first. Opening a path made with Join
// would follow a linked folder even if it pointed outside the workspace.
func (w Workspace) definitionFolder(folder string) (*os.Root, error) {
	root, err := os.OpenRoot(w.Dir)
	if err != nil {
		return nil, err
	}
	defer func() { _ = root.Close() }()
	info, err := root.Stat(folder)
	if errors.Is(err, fs.ErrNotExist) {
		// A dangling link isn't an absent folder.
		if _, linkErr := root.Lstat(folder); errors.Is(linkErr, fs.ErrNotExist) {
			return nil, err
		}
	}
	if err == nil && info.IsDir() {
		group, err := root.OpenRoot(folder)
		if err == nil {
			return group, nil
		}
	}
	return nil, fmt.Errorf("%s: use a folder inside this workspace", folder)
}

const maxDefinitionSize = 1 << 20

func (w Workspace) yamlFile(path string) ([]byte, error) {
	folder, name, _ := strings.Cut(filepath.ToSlash(path), "/")
	return w.definitionFile(folder, name)
}

// Documents and settings can be links within their own folder. Report
// missing files by workspace path without showing the target of a link.
func (w Workspace) definitionFile(folder, name string) ([]byte, error) {
	path := filepath.Join(folder, name)
	failure := func(err error) error {
		if errors.Is(err, fs.ErrNotExist) {
			return &fs.PathError{Op: "open", Path: path, Err: fs.ErrNotExist}
		}
		return &fs.PathError{Op: "open", Path: path, Err: fmt.Errorf("use a readable regular file of at most 1 MiB inside the workspace's %s folder", folder)}
	}
	group, err := w.definitionFolder(folder)
	if err != nil {
		return nil, failure(err)
	}
	defer func() { _ = group.Close() }()
	info, err := group.Stat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxDefinitionSize {
		return nil, failure(err)
	}
	data, err := readSmallFile(group, name, info)
	if err != nil {
		return nil, failure(err)
	}
	return data, nil
}

// Even if someone replaces a file with a pipe between Stat and OpenFile,
// don't wait for a writer. Check the opened file and bound the read too.
func readSmallFile(group *os.Root, name string, original fs.FileInfo) ([]byte, error) {
	f, err := group.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || !os.SameFile(original, info) {
		return nil, errors.New("the file changed while opening it")
	}
	data, err := io.ReadAll(io.LimitReader(f, maxDefinitionSize+1))
	if err != nil || len(data) > maxDefinitionSize {
		return nil, errors.New("expected at most 1 MiB")
	}
	return data, nil
}
