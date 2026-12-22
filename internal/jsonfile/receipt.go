package jsonfile

import (
	"bytes"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"syscall"
)

// Journal serializes attempts and recovery in one workspace. Hold the lock
// from before recording approval until after recording the outcome. A check
// then cannot mistake a paused writer for an interrupted one.
type Journal struct {
	root *os.Root
	lock *os.File
}

// Lock opens the journal under the workspace's private state directory.
func Lock(dir string) (*Journal, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	lock, err := root.OpenFile(".dipper/changes.lock", os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, errors.Join(err, root.Close())
	}
	j := &Journal{root, lock}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		if errors.Is(err, syscall.EWOULDBLOCK) {
			err = errors.New("another change or check is in progress; try again when it finishes")
		}
		return nil, errors.Join(err, j.Close())
	}
	return j, nil
}

// Close releases the journal lock.
func (j *Journal) Close() error { return errors.Join(j.lock.Close(), j.root.Close()) }

// Receipt names two private hard links to the same staged file. One name is
// consumed by the atomic rename. The other keeps the file identity alive so
// an unrelated replacement cannot reuse it, even if the contents match.
type Receipt struct {
	ID          string
	Destination string
	root        *os.Root
	// BeforePublish can verify the original bytes and record the planned edit
	// before the rename, without ever treating it as proof of delivery.
	BeforePublish func(before, after []byte) error
}

var validReceipt = regexp.MustCompile(`^[A-Z2-7]{26,}$`)

func (r Receipt) ready() string   { return ".dipper/" + r.ID + ".ready" }
func (r Receipt) witness() string { return ".dipper/" + r.ID + ".witness" }

// Receipt locates a previously recorded attempt without consulting the
// current connection definition.
func (j *Journal) Receipt(id, destination string) (Receipt, error) {
	if !validReceipt.MatchString(id) || !filepath.IsLocal(destination) || filepath.Clean(destination) != destination {
		return Receipt{}, errors.New("missing or invalid file receipt")
	}
	return Receipt{ID: id, Destination: destination, root: j.root}, nil
}

// Stage reserves both names before approval. Until the attempt is durably
// recorded this file stays empty and the destination cannot be touched.
func (j *Journal) Stage(destination string) (Receipt, error) {
	r, err := j.Receipt(rand.Text(), destination)
	if err != nil {
		return Receipt{}, err
	}
	f, err := j.root.OpenFile(r.ready(), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return Receipt{}, err
	}
	if err := errors.Join(f.Sync(), f.Close()); err != nil {
		return Receipt{}, errors.Join(err, j.root.Remove(r.ready()))
	}
	if err := j.root.Link(r.ready(), r.witness()); err != nil {
		return Receipt{}, errors.Join(fmt.Errorf("a file receipt needs local hard links: %w", err), j.root.Remove(r.ready()))
	}
	return r, nil
}

func (r Receipt) publish(original os.FileInfo, before, data []byte) error {
	tmp, err := r.root.OpenFile(r.ready(), os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	_, writeErr := tmp.Write(data)
	if err := errors.Join(writeErr, tmp.Chmod(original.Mode().Perm()), tmp.Sync(), tmp.Close()); err != nil {
		return err
	}
	if r.BeforePublish != nil {
		if err := r.BeforePublish(before, data); err != nil {
			return err
		}
	}
	// Other applications don't necessarily take our directory lock. Detect
	// both a replacement and an in-place edit before the final rename.
	if !r.unchanged(original, before) {
		return errors.New("the destination changed before writing")
	}
	// No failure after this point may be reported as a known non-write.
	return r.root.Rename(r.ready(), r.Destination)
}

func (r Receipt) unchanged(original os.FileInfo, before []byte) bool {
	current, err := r.root.Lstat(r.Destination)
	if err != nil || current.Mode() != original.Mode() || !os.SameFile(original, current) {
		return false
	}
	f, err := r.root.Open(r.Destination)
	if err != nil {
		return false
	}
	defer func() { _ = f.Close() }()
	current, err = f.Stat()
	if err != nil || !os.SameFile(original, current) {
		return false
	}
	data, err := io.ReadAll(io.LimitReader(f, int64(len(before))+1))
	if err != nil || !bytes.Equal(before, data) {
		return false
	}
	latest, err := r.root.Lstat(r.Destination)
	return err == nil && os.SameFile(original, latest) && latest.Mode() == original.Mode()
}

// Check returns true only if the staged file reached the original destination,
// false only if the staged name was never consumed. Missing or contradictory
// evidence is an error. Never infer an outcome from current field values.
func (r Receipt) Check() (bool, error) {
	witness, err := r.root.Lstat(r.witness())
	if err != nil || !witness.Mode().IsRegular() {
		return false, errors.New("the original file receipt is unavailable")
	}
	ready, err := r.root.Lstat(r.ready())
	dest, destErr := r.root.Lstat(r.Destination)
	delivered := destErr == nil && os.SameFile(witness, dest)
	switch {
	case err == nil && os.SameFile(witness, ready) && !delivered:
		return false, nil
	case errors.Is(err, fs.ErrNotExist) && delivered:
		return true, nil
	default:
		return false, errors.New("the file receipt cannot establish what happened")
	}
}

// Forget removes only the temporary names, after the outcome is recorded.
func (r Receipt) Forget() error {
	var err error
	for _, path := range []string{r.ready(), r.witness()} {
		if e := r.root.Remove(path); e != nil && !errors.Is(e, fs.ErrNotExist) {
			err = errors.Join(err, e)
		}
	}
	return err
}
