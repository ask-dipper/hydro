package cli

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"

	"github.com/ask-dipper/dipper/internal/stock"
)

const jobsDir = "jobs"

var jobName = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]*$`)

// job is the owner's definition of what to change and when.
type job struct {
	file, collection string
	soldOut          stock.Rule
}

func jobPath(name string) (string, error) {
	if !jobName.MatchString(name) {
		return "", usageError(fmt.Sprintf("%q is not a job name; use lower-case letters, digits, - and _", name))
	}
	return filepath.Join(jobsDir, name+".json"), nil
}

func loadJob(path string) (job, error) {
	raw, err := os.ReadFile(path) //nolint:gosec // The caller builds the path from a checked job name or a listing of jobs/.
	if errors.Is(err, fs.ErrNotExist) {
		return job{}, fmt.Errorf("no job at %s", path)
	}
	if err != nil {
		return job{}, err
	}
	top, err := parseFields(path, raw)
	if err != nil {
		return job{}, err
	}
	j := job{file: path, collection: top.text("remove_from_collection")}
	when := top.object("when_sold_out")
	j.soldOut = stock.Rule{MaxAvailable: when.count("max_available"), KeepPreorders: when.flag("keep_preorders")}
	when.finish()
	top.finish()
	return j, errors.Join(*top.problems...)
}
