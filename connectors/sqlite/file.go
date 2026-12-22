package sqlite

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"strings"
	"syscall"
)

// Only a published, self-contained database can be read. The publisher
// closes it and replaces it atomically, never modifying it in place. The
// VFS has no write capability, no access to other paths and no host locks.
type published struct {
	file *os.File
	info fs.FileInfo
}

var errFile = errors.New("use a closed SQLite file in sources/ without links, WAL or journal files")

func openPublished(root *os.Root, path string) (published, error) {
	info, err := inspect(root, path)
	if err != nil {
		return published{}, err
	}
	f, err := root.Open(path)
	if err != nil {
		return published{}, errFile
	}
	p := published{file: f, info: info}
	current, err := f.Stat()
	var header [20]byte
	_, readErr := f.ReadAt(header[:], 0)
	if err != nil || !p.same(current) || readErr != nil || string(header[:16]) != "SQLite format 3\x00" || header[18] != 1 || header[19] != 1 {
		_ = f.Close()
		return published{}, errFile
	}
	return p, nil
}

func inspect(root *os.Root, path string) (fs.FileInfo, error) {
	dir, _, _ := strings.Cut(path, "/")
	folder, err := root.Lstat(dir)
	if err != nil || !folder.IsDir() {
		return nil, errFile
	}
	info, err := root.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return nil, errFile
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Nlink != 1 {
		return nil, errFile
	}
	for _, suffix := range []string{"-journal", "-wal", "-shm"} {
		if _, err := root.Lstat(path + suffix); !errors.Is(err, fs.ErrNotExist) {
			return nil, errFile
		}
	}
	return info, nil
}

func (p published) same(other fs.FileInfo) bool {
	return os.SameFile(p.info, other) && p.info.Size() == other.Size() && p.info.ModTime().Equal(other.ModTime())
}

// Open exposes only the already-open file. SQLite work files, sidecars and
// attempts to open any other file have no backing store.
func (p published) Open(name string) (fs.File, error) {
	if name != "source.db" {
		return nil, fs.ErrNotExist
	}
	return section{SectionReader: io.NewSectionReader(p.file, 0, p.info.Size()), info: p.info}, nil
}

type section struct {
	*io.SectionReader
	info fs.FileInfo
}

func (s section) Stat() (fs.FileInfo, error) { return s.info, nil }
func (section) Close() error                 { return nil }
