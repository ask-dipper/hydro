package cli

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/ask-dipper/dipper/internal/reorder"
	"github.com/ask-dipper/dipper/internal/stock"
)

const jobsDir = "jobs"

var jobName = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]*$`)

// job is the owner's definition of what to change and when.
type job struct {
	file, collection string
	soldOut          stock.Rule
	// reorder is set only for a job that suggests how much to buy.
	reorder *reorder.Settings
	// notes are what the owner knows and the store doesn't, for whoever reviews a
	// reorder's arithmetic. Code never acts on them.
	notes []string
}

// reorderField names the collection, and is what makes a job a reorder.
const reorderField = "reorder_in_collection"

func jobPath(name string) (string, error) {
	if !jobName.MatchString(name) {
		return "", usageError(fmt.Sprintf("%q is not a job name; use lower-case letters, digits, - and _", name))
	}
	return filepath.Join(jobsDir, name+".json"), nil
}

// inspectJobs lists what can be run. An agent's program gives it to the agent.
func inspectJobs(stdout io.Writer) error {
	if _, err := loadConfig(); err != nil {
		return err
	}
	files, err := filepath.Glob(filepath.Join(jobsDir, "*.json"))
	if err != nil {
		return err
	}
	var out strings.Builder
	for _, file := range files {
		name := strings.TrimSuffix(filepath.Base(file), ".json")
		path, err := jobPath(name)
		if err != nil {
			return err
		}
		j, err := loadJob(path)
		if err != nil {
			return err
		}
		if r := j.reorder; r != nil {
			fmt.Fprintf(&out, "%s: suggest how many to buy for %s (sales_days %d, delivery_days %d, cover_days %d)\n",
				name, j.collection, r.SalesDays, r.DeliveryDays, r.CoverDays)
			continue
		}
		fmt.Fprintf(&out, "%s: remove sold-out products from %s (max_available %d, keep_preorders %t)\n",
			name, j.collection, j.soldOut.MaxAvailable, j.soldOut.KeepPreorders)
	}
	if len(files) == 0 {
		fmt.Fprintf(&out, "There are no jobs in %s/.\n", jobsDir)
	}
	_, err = io.WriteString(stdout, out.String())
	return err
}

func loadJob(path string) (job, error) {
	raw, err := os.ReadFile(path) //nolint:gosec // The caller builds the path from a checked job name or a listing of jobs/.
	if errors.Is(err, fs.ErrNotExist) {
		return job{}, fmt.Errorf("no job at %s; run 'dipper inspect jobs' to see the ones there are", path)
	}
	if err != nil {
		return job{}, err
	}
	top, err := parseFields(path, raw)
	if err != nil {
		return job{}, err
	}
	if _, ok := top.values[reorderField]; ok {
		j := job{file: path, collection: top.text(reorderField), reorder: &reorder.Settings{
			SalesDays: top.count("sales_days"), MinHistoryDays: top.count("min_history_days"),
			DeliveryDays: top.count("delivery_days"), CoverDays: top.count("cover_days"),
		}}
		if _, ok := top.values["notes"]; ok {
			j.notes = top.texts("notes")
		}
		top.finish()
		if len(*top.problems) == 0 {
			if err := j.reorder.Check(); err != nil {
				top.problem("%v", err)
			}
		}
		return j, errors.Join(*top.problems...)
	}
	j := job{file: path, collection: top.text("remove_from_collection")}
	when := top.object("when_sold_out")
	j.soldOut = stock.Rule{MaxAvailable: when.count("max_available"), KeepPreorders: when.flag("keep_preorders")}
	when.finish()
	top.finish()
	return j, errors.Join(*top.problems...)
}
