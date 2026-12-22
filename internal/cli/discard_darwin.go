package cli

import (
	"os"

	"golang.org/x/sys/unix"
)

// discardTyped throws away terminal input that hasn't been read yet.
func discardTyped(terminal *os.File) error {
	return unix.IoctlSetPointerInt(int(terminal.Fd()), unix.TIOCFLUSH, unix.TCIFLUSH)
}
