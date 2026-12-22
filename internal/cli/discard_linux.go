package cli

import (
	"os"

	"golang.org/x/sys/unix"
)

// discardTyped throws away terminal input that hasn't been read yet.
func discardTyped(terminal *os.File) error {
	return unix.IoctlSetInt(int(terminal.Fd()), unix.TCFLSH, unix.TCIFLUSH)
}
