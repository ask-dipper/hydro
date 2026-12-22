package model

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestPythonOptIn(t *testing.T) {
	p := sample()
	p.Python = true
	p.Code = "def calculate(inputs): return inputs['t']"
	if _, err := p.Run(t.Context()); err == nil {
		t.Fatal("ordinary execution accepted Python")
	}
	if _, err := (Python{}).Run(t.Context(), p); err == nil {
		t.Fatal("empty interpreter accepted Python")
	}
}

func TestPythonLimits(t *testing.T) {
	py, err := FindPython()
	if err != nil {
		t.Fatal(err)
	}
	p := sample()
	p.Python = true
	p.Code = "def calculate(inputs): return [{'id':'x' * (16 << 20), 'n':1}]"
	if data, err := py.Run(t.Context(), p); err == nil || !strings.Contains(err.Error(), "result exceeds") || len(data) != 0 {
		t.Fatalf("output limit: %d rows, %v", len(data), err)
	}
	p.Code = "def calculate(inputs):\n    while True: pass"
	ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	if data, err := py.Run(ctx, p); !errors.Is(err, context.DeadlineExceeded) || len(data) != 0 || time.Since(start) > 4*time.Second {
		t.Fatalf("timeout: %d rows, %v", len(data), err)
	}
	table := p.Inputs["t"]
	table.Rows[0]["id"] = strings.Repeat("x", maxPythonBytes)
	if _, err := p.pythonInput([]string{"t"}); err == nil || !strings.Contains(err.Error(), "input exceeds") {
		t.Fatalf("input limit: %v", err)
	}
}
