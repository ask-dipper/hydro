package model

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
)

// Program is one local calculation and its table contracts. SQL is the
// default. Running any Python code requires a separate interpreter.
type Program struct {
	Code   string
	Python bool
	Inputs map[string]Table
	Output Schema
}

// Check validates declarations without data or starting a Python process.
// For SQL also check the statement and outputs against empty input tables.
func (p Program) Check(ctx context.Context) error {
	if p.Python {
		_, err := p.tables(true)
		return err
	}
	_, err := p.execute(ctx, true)
	return err
}

const (
	maxRows       = 100000
	maxResultRows = 10000
	maxCells      = 1000000
	maxBytes      = 64 << 20
)

func (p Program) tables(check bool) ([]string, error) {
	if p.Python && (len(p.Code) > 64<<10 || !validText(p.Code) || strings.TrimSpace(p.Code) == "") {
		return nil, errors.New("use non-empty UTF-8 Python source of at most 64 KiB")
	}
	inputs := slices.Sorted(maps.Keys(p.Inputs))
	if len(inputs) == 0 || len(inputs) > 16 {
		return nil, errors.New("use between 1 and 16 named inputs")
	}
	if err := names(inputs); err != nil {
		return nil, err
	}
	if err := p.Output.Validate(); err != nil {
		return nil, fmt.Errorf("output: %w", err)
	}
	if len(p.Output.Key) == 0 {
		return nil, errors.New("declare the output key fields")
	}
	cells := 0
	for _, name := range inputs {
		table := p.Inputs[name]
		if err := table.Validate(); err != nil {
			return nil, fmt.Errorf("input %s: %w", name, err)
		}
		if check {
			continue
		}
		cells += len(table.Rows) * len(table.Fields)
		if len(table.Rows) > maxRows || cells > maxCells {
			return nil, errors.New("too much data for a local model; reduce the input rows or fields")
		}
		if err := table.check(table.Rows); err != nil {
			return nil, fmt.Errorf("input %s: %w", name, err)
		}
	}
	return inputs, nil
}
