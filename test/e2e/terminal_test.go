package e2e

import (
	"bytes"
	"io"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/creack/pty"
	"github.com/rogpeppe/go-internal/testscript"
)

// atTerminal runs a command as a person would, answering each question only
// once it's on the screen. Lines before a line of "--" are typed too early.
//
//	atterminal answers.txt screen.txt output.txt dipper tidy
func atTerminal(ts *testscript.TestScript, neg bool, args []string) {
	if neg || len(args) < 4 {
		ts.Fatalf("usage: atterminal answers screen output command...")
	}
	early, answers, ok := strings.Cut(ts.ReadFile(args[0]), "--\n")
	if !ok {
		early, answers = "", early
	}

	var output, screen bytes.Buffer
	var command string
	for folder := range strings.SplitSeq(ts.Getenv("PATH"), ":") {
		if found, err := exec.LookPath(folder + "/" + args[3]); err == nil {
			command = found
			break
		}
	}
	cmd := exec.Command(command, args[4:]...) //nolint:gosec,noctx // the test chooses the command, and it's killed below
	cmd.Dir = ts.MkAbs(".")
	cmd.Env = []string{"PATH=" + ts.Getenv("PATH"), "HOME=" + ts.Getenv("HOME"), "WORK=" + ts.Getenv("WORK")}
	cmd.Stdout = &output
	terminal, err := pty.Start(cmd)
	ts.Check(err)
	defer func() { _ = terminal.Close() }()
	stuck := time.AfterFunc(20*time.Second, func() { _ = cmd.Process.Kill() })
	defer stuck.Stop()

	_, err = io.WriteString(terminal, early)
	ts.Check(err)
	lines := strings.SplitAfter(answers, "\n")
	asked := 0
	buffer := make([]byte, 4096)
	for {
		n, err := terminal.Read(buffer)
		screen.Write(buffer[:n])
		for asked < strings.Count(screen.String(), "decide later: ") {
			if asked < len(lines) {
				_, err := io.WriteString(terminal, lines[asked])
				ts.Check(err)
			}
			asked++
		}
		if err != nil {
			break // the command closed the terminal
		}
	}
	runErr := cmd.Wait()
	write(ts, args[1], strings.ReplaceAll(screen.String(), "\r\n", "\n"))
	write(ts, args[2], output.String())
	ts.Logf("[screen]\n%s[output]\n%s", screen.String(), output.String())
	ts.Check(runErr)
}

func write(ts *testscript.TestScript, name, contents string) {
	ts.Check(os.WriteFile(ts.MkAbs(name), []byte(contents), 0o600))
}
