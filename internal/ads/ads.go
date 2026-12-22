// Package ads describes ad campaigns and the fake platform that holds them.
package ads

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
)

// Money is an amount in cents, so limits can be compared exactly.
type Money int64

// UnmarshalJSON reads an amount in dollars, such as 115 or 115.50.
func (m *Money) UnmarshalJSON(b []byte) error {
	var dollars float64
	if err := json.Unmarshal(b, &dollars); err != nil {
		return fmt.Errorf("%s is not an amount of money", b)
	}
	cents := math.Round(dollars * 100)
	if math.Abs(cents) > 1e14 || math.Abs(dollars*100-cents) > 1e-4 {
		return fmt.Errorf("%s is not an amount in dollars and cents", b)
	}
	*m = Money(cents)
	return nil
}

func (m Money) String() string {
	if m%100 == 0 {
		return fmt.Sprintf("$%d", m/100)
	}
	return fmt.Sprintf("$%.2f", float64(m)/100)
}

// Campaign is the part of a campaign Dipper itself needs. Routine scripts get
// everything the platform returned.
type Campaign struct {
	Name        string `json:"name"`
	DailyBudget Money  `json:"daily_budget"`
}

// ReadFake returns the fake platform's data, both as stored and as campaigns.
func ReadFake(path string) (json.RawMessage, []Campaign, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, nil, err
	}
	var data struct {
		Campaigns []Campaign `json:"campaigns"`
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil, nil, fmt.Errorf("%s: %w", path, err)
	}
	seen := map[string]bool{}
	for _, c := range data.Campaigns {
		if c.Name == "" || c.DailyBudget <= 0 || seen[c.Name] {
			return nil, nil, fmt.Errorf("%s: every campaign needs its own name and a daily_budget above zero (campaign %q)", path, c.Name)
		}
		seen[c.Name] = true
	}
	return raw, data.Campaigns, nil
}
