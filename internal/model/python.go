package model

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"github.com/ask-dipper/dipper/internal/item"
)

// Python is available only to an explicitly opted-in report, never to a
// routine or an approval. The zero value cannot start a process.
type Python struct{ path string }

// FindPython locates the caller's Python 3 without executing any code.
func FindPython() (Python, error) {
	path, err := exec.LookPath("python3")
	if err != nil || !filepath.IsAbs(path) {
		return Python{}, errors.New("install Python 3 and put its directory on PATH to run this model")
	}
	return Python{path}, nil
}

// Send the reviewed source and selected rows through stdin, never in command
// arguments, workspace files or environment variables. The entry point is a
// function, so normal returns and diagnostic prints can't be confused.
const driver = `import json, sys
source, inputs = json.load(sys.stdin)
ns = {"__name__": "__dipper__"}
exec(compile(source, "<model>", "exec"), ns)
result = ns["calculate"](inputs)
if not isinstance(result, list) or not all(isinstance(row, dict) for row in result):
    raise TypeError("expected a list of dictionaries")
sys.stdout.write("dipper-result:")
json.dump(result, sys.stdout, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
`

// Run executes trusted code as the current user. An empty directory, isolated
// startup and a clean environment reduce accidents. This is not a sandbox.
func (py Python) Run(parent context.Context, p Program) ([]item.Item, error) {
	if py.path == "" || !p.Python {
		return nil, errors.New("Python models require explicit permission")
	}
	tables, err := p.tables(false)
	if err != nil {
		return nil, err
	}
	data, err := p.pythonInput(tables)
	if err != nil {
		return nil, err
	}
	dir, err := os.MkdirTemp("", "dipper-model-")
	if err != nil {
		return nil, err
	}
	defer func() { _ = os.RemoveAll(dir) }()
	ctx, cancel := context.WithTimeout(parent, 15*time.Second)
	defer cancel()
	output := &pythonOutput{cancel: cancel}
	cmd := exec.CommandContext(ctx, py.path, "-I", "-S", "-B", "-X", "utf8", "-c", driver) //nolint:gosec // fixed driver and explicitly authorized interpreter
	cmd.Dir = dir
	cmd.Env = []string{}
	cmd.Stdin = bytes.NewReader(data)
	cmd.Stdout = output
	// Discard stderr, which can include private data even on success.
	cmd.WaitDelay = time.Second
	err = cmd.Run()
	switch {
	case output.full:
		return nil, errors.New("Python result exceeds 16 MiB")
	case ctx.Err() != nil:
		return nil, fmt.Errorf("Python calculation stopped: %w", ctx.Err())
	case err != nil:
		return nil, errors.New("Python calculation failed; check the script and its calculate(inputs) function")
	}
	return p.Output.pythonResult(output.data.Bytes())
}

const maxPythonBytes = 16 << 20

// Only project the declared columns. Validating a table alone doesn't strip
// other fields in its source, including fields a business may keep private.
func (p Program) pythonInput(names []string) ([]byte, error) {
	var data bytes.Buffer
	data.WriteByte('[')
	enc := json.NewEncoder(&data)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(p.Code); err != nil {
		return nil, err
	}
	data.WriteString(",{")
	for i, name := range names {
		if i > 0 {
			data.WriteByte(',')
		}
		// Validated simple identifiers contain no characters requiring escaping.
		data.WriteString(`"` + name + `":[`)
		table := p.Inputs[name]
		columns := table.columns()
		selected := make(item.Item, len(columns))
		for n, row := range table.Rows {
			if n > 0 {
				data.WriteByte(',')
			}
			for _, col := range columns {
				value, ok := table.value(row, col)
				if !ok {
					return nil, fmt.Errorf("input %s: row %d needs %s (%s)", name, n+1, col, table.Fields[col])
				}
				selected[col] = value
			}
			if err := enc.Encode(selected); err != nil {
				return nil, err
			}
			if data.Len() > maxPythonBytes {
				return nil, errors.New("Python input exceeds 16 MiB")
			}
		}
		data.WriteByte(']')
	}
	data.WriteString("}]")
	if data.Len() > maxPythonBytes {
		return nil, errors.New("Python input exceeds 16 MiB")
	}
	return data.Bytes(), nil
}

type pythonOutput struct {
	data   bytes.Buffer
	full   bool
	cancel context.CancelFunc
}

func (out *pythonOutput) Write(b []byte) (int, error) {
	if len(b) > maxPythonBytes-out.data.Len() {
		out.full = true
		out.cancel()
		return 0, errors.New("Python result exceeds 16 MiB")
	}
	return out.data.Write(b)
}

func (s Schema) pythonResult(data json.RawMessage) ([]item.Item, error) {
	// Only accept a return from the driver. A script that prints a valid
	// list and exits early has not completed the calculation.
	data, ok := bytes.CutPrefix(data, []byte("dipper-result:"))
	bad := errors.New("the Python result must be a list of records; return it without printing")
	if !ok || !data.IsValid() {
		return nil, bad
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	if token, err := dec.Token(); err != nil || token != json.Delim('[') {
		return nil, bad
	}
	rows := []item.Item{}
	columns := s.columns()
	for dec.More() {
		i := len(rows)
		if i >= maxResultRows {
			return nil, errors.New("too many results for a local model; reduce the output rows")
		}
		var row item.Item
		if err := dec.Decode(&row); err != nil {
			return nil, bad
		}
		if len(row) != len(columns) {
			return nil, fmt.Errorf("output row %d must match the declared fields", i+1)
		}
		for _, col := range columns {
			if _, ok := s.value(row, col); !ok {
				return nil, fmt.Errorf("output row %d needs %s (%s)", i+1, col, s.Fields[col])
			}
		}
		rows = append(rows, row)
	}
	if err := s.check(rows); err != nil {
		return nil, fmt.Errorf("output: %w", err)
	}
	return rows, nil
}
