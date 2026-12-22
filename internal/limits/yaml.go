package limits

import (
	"fmt"
	"math/big"
	"regexp"
	"strings"

	"github.com/goccy/go-yaml/ast"
	"github.com/goccy/go-yaml/token"

	"github.com/ask-dipper/dipper/internal/item"
)

// written returns a setting exactly as it was typed. YAML would otherwise read
// a code such as 02134 as the number 1116, and the limit would miss it.
func written(node ast.Node) (text string, quoted bool, err error) {
	switch node.(type) {
	case *ast.StringNode, *ast.IntegerNode, *ast.FloatNode, *ast.BoolNode:
		t := node.GetToken()
		return t.Value, t.Type == token.SingleQuoteType || t.Type == token.DoubleQuoteType, nil
	}
	return "", false, fmt.Errorf("%q should be a single value", strings.TrimSpace(node.String()))
}

// Number is an exact number.
type Number struct {
	rat  *big.Rat
	text string
}

// UnmarshalYAML reads a plain number.
func (n *Number) UnmarshalYAML(node ast.Node) error {
	text, _, err := written(node)
	if err != nil {
		return err
	}
	rat, ok := item.ParseNumber(text)
	if !ok {
		return fmt.Errorf("%q should be a plain number, such as 500 or 12.50", text)
	}
	*n = Number{rat, text}
	return nil
}

// Change is the most a number may change by, as an amount or a percentage of
// what it is now.
type Change struct {
	Number
	percent bool
}

// UnmarshalYAML reads an amount such as 2 or a percentage such as 20%.
func (c *Change) UnmarshalYAML(node ast.Node) error {
	text, _, err := written(node)
	if err != nil {
		return err
	}
	number, percent := strings.CutSuffix(text, "%")
	rat, ok := item.ParseNumber(number)
	if !ok || rat.Sign() < 0 {
		return fmt.Errorf("%q should be an amount such as 2, or a percentage such as 20%%", text)
	}
	*c = Change{Number{rat, text}, percent}
	return nil
}

// Value is one allowed value. Text and numbers are different values, so "5"
// doesn't match 5.
type Value struct {
	text   string
	quoted bool
}

// UnmarshalYAML reads any simple value.
func (v *Value) UnmarshalYAML(node ast.Node) (err error) {
	v.text, v.quoted, err = written(node)
	return err
}

func (v Value) matches(value any) bool {
	number, isNumber := item.ParseNumber(v.text)
	switch value := value.(type) {
	case string:
		plainText := !isNumber && v.text != "true" && v.text != "false"
		return value == v.text && (v.quoted || plainText)
	case bool:
		return !v.quoted && v.text == fmt.Sprint(value)
	default:
		n, ok := item.Number(value)
		return ok && isNumber && !v.quoted && n.Cmp(number) == 0
	}
}

func (v Value) String() string {
	if v.quoted {
		return fmt.Sprintf("%q", v.text)
	}
	return v.text
}

// Pattern matches text, ignoring case. * stands for anything.
type Pattern struct {
	text string
	re   *regexp.Regexp
}

var (
	numericForm = regexp.MustCompile(`^[+-]?(?:[0-9_.]+(?:[eE][+-]?[0-9_]+)?|0[xXbBoO][0-9A-Fa-f_]+)$`)
	digits      = regexp.MustCompile(`^[0-9]+$`)
)

// UnmarshalYAML reads a pattern such as "Brand *".
func (p *Pattern) UnmarshalYAML(node ast.Node) error {
	text, quoted, err := written(node)
	if err != nil {
		return err
	}
	if _, plain := item.ParseNumber(text); !quoted && !plain && !digits.MatchString(text) && numericForm.MatchString(text) {
		return fmt.Errorf("%q: use a plain number or quote the code", text)
	}
	text = item.Identity(text)
	if text == "" {
		return fmt.Errorf("a \"never\" item can't be empty")
	}
	re, err := regexp.Compile("(?is)^" + strings.ReplaceAll(regexp.QuoteMeta(text), `\*`, ".*") + "$")
	if err != nil {
		return err
	}
	*p = Pattern{text, re}
	return nil
}

// matches is generous, because a miss would let something through: 13.0 and
// "13" both match 13.
func (p Pattern) matches(text string) bool {
	text = item.Identity(text)
	if p.re.MatchString(text) {
		return true
	}
	a, ok := item.ParseNumber(p.text)
	b, also := item.ParseNumber(text)
	return ok && also && a.Cmp(b) == 0
}
