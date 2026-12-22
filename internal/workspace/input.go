package workspace

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/goccy/go-yaml"
)

// Input describes the data a routine consumes. A stored answer must be
// identified deliberately: never silently pick a version or freshness limit.
type Input struct {
	Reads    string  `yaml:"reads"`
	Model    string  `yaml:"model"`
	Query    string  `yaml:"query"`
	LastDays Days    `yaml:"last_complete_days"`
	Sync     string  `yaml:"sync"`
	Version  Version `yaml:"version"`
	MaxAge   Age     `yaml:"max_age"`
}

// Version is a retained version number, Latest, or zero for omitted.
type Version int64

// Latest requests the newest version, only if the last attempt succeeded.
const Latest Version = -1

// UnmarshalYAML accepts whole, positive numbers or the word latest.
func (v *Version) UnmarshalYAML(b []byte) error {
	s := strings.TrimSpace(string(b))
	var word string
	if yaml.Unmarshal(b, &word) == nil && word == "latest" {
		*v = Latest
		return nil
	}
	number, err := strconv.ParseInt(s, 10, 64)
	if err != nil || number <= 0 || strconv.FormatInt(number, 10) != s {
		return errors.New("version must be a positive whole number or latest")
	}
	*v = Version(number)
	return nil
}

// Age bounds the oldest contributing read, not the version's publication time.
type Age time.Duration

var simpleAge = regexp.MustCompile(`^[1-9][0-9]*[smh]$`)

// UnmarshalYAML supports simple positive spans such as 15m and 24h.
func (a *Age) UnmarshalYAML(b []byte) error {
	var s string
	if err := yaml.Unmarshal(b, &s); err != nil {
		return errors.New("expected a duration such as 24h")
	}
	if duration, err := time.ParseDuration(s); err == nil && simpleAge.MatchString(s) {
		*a = Age(duration)
		return nil
	}
	return errors.New("max_age must be a positive number of seconds, minutes or hours, such as 30m or 24h")
}

func (i Input) validate() error {
	count := 0
	for _, name := range []string{i.Reads, i.Query, i.Sync, i.Model} {
		if name != "" {
			count++
		}
	}
	switch {
	case count != 1:
		return errors.New("choose one input: reads, query, sync or model")
	case i.Query == "" && i.LastDays != 0:
		return errors.New("last_complete_days requires a saved query")
	case i.Sync == "" && (i.Version != 0 || i.MaxAge != 0):
		return errors.New("version and max_age require a sync")
	case i.Model != "" && !validName.MatchString(i.Model):
		return fmt.Errorf("invalid model name %q", i.Model)
	case i.Sync != "" && !validName.MatchString(i.Sync):
		return fmt.Errorf("invalid sync name %q", i.Sync)
	case i.Sync != "" && i.Version == 0:
		return errors.New("choose a version number or version: latest with a max_age")
	case i.Version == Latest && i.MaxAge == 0:
		return errors.New("version: latest requires max_age, for example 24h")
	}
	return nil
}
