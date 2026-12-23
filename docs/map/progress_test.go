package docsmap

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

type entry struct {
	Text    string   `json:"text"`
	Status  string   `json:"status"`
	Note    string   `json:"note"`
	Missing string   `json:"missing"`
	Files   []string `json:"files"`
	Tests   []string `json:"tests"`
}

// The progress tab must not claim something is done without a test, or point
// to a file that has moved. The page itself reports names map.js doesn't have.
func TestProgress(t *testing.T) {
	raw, err := os.ReadFile("progress.js")
	if err != nil {
		t.Fatal(err)
	}
	_, body, ok := bytes.Cut(raw, []byte("window.DIPPER_PROGRESS = "))
	if !ok {
		t.Fatal("progress.js doesn't set window.DIPPER_PROGRESS")
	}
	var progress struct {
		Checked string `json:"checked"`
		Plan    []struct {
			Job    string `json:"job"`
			Phase  string `json:"phase"`
			Why    string `json:"why"`
			Stages []struct {
				Later  bool     `json:"later"`
				Goal   string   `json:"goal"`
				Pieces []string `json:"pieces"`
			} `json:"stages"`
		} `json:"plan"`
		Jobs map[string]struct {
			Proof    string           `json:"proof"`
			Summary  string           `json:"summary"`
			DoneWhen []entry          `json:"doneWhen"`
			Pieces   map[string]entry `json:"pieces"`
		} `json:"jobs"`
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&progress); err != nil {
		t.Fatal(err)
	}
	if len(progress.Plan) == 0 {
		t.Fatal("the plan is empty")
	}
	for _, plan := range progress.Plan {
		job := progress.Jobs[plan.Job]
		if job.Summary == "" || job.Proof == "" || len(job.DoneWhen) == 0 || plan.Why == "" {
			t.Errorf("%s needs a first version, rationale, business trial and completion checks", plan.Job)
		}
		if len(plan.Stages) == 0 || plan.Stages[0].Later {
			t.Errorf("%s has no first stage", plan.Job)
		}
		for i, stage := range plan.Stages {
			if stage.Goal == "" || len(stage.Pieces) == 0 || (i > 0 && plan.Stages[i-1].Later && !stage.Later) {
				t.Errorf("%s: empty or misplaced stage %d", plan.Job, i+1)
			}
		}
	}
	check := func(name string, e entry) {
		t.Helper()
		switch e.Status {
		case "done":
			if len(e.Tests) == 0 {
				t.Errorf("%s is done without a test", name)
			}
		case "doing":
			if e.Missing == "" || len(e.Files) == 0 {
				t.Errorf("%s is in progress, so it needs files and what's missing", name)
			}
		case "todo":
		default:
			t.Errorf("%s has unknown status %q", name, e.Status)
		}
		for _, path := range append(e.Files, e.Tests...) {
			if _, err := os.Stat(filepath.Join("..", "..", path)); err != nil {
				t.Errorf("%s: %v", name, err)
			}
		}
	}
	for id, job := range progress.Jobs {
		for _, e := range job.DoneWhen {
			if e.Status == "" {
				e.Status = "todo"
			}
			check(id+": "+e.Text, e)
		}
		for piece, e := range job.Pieces {
			check(id+": "+piece, e)
		}
	}
}
