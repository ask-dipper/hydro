package shopify

import (
	"errors"
	"strings"
	"testing"

	"github.com/ask-dipper/dipper/internal/query"
)

// A real source can fail after delivering a valid first page. The demo CLI
// never needs a special flag to trigger that failure.
func TestFailedPageDiscardsEntireAnswer(t *testing.T) {
	d := storeData("example-shop.myshopify.com")
	first := d.page
	d.page = func(i int) ([]sale, error) {
		if i == 0 {
			return first(i)
		}
		return nil, errors.New("outside service error with private details")
	}
	r := query.Request{From: "2026-05-01", To: "2026-05-08", Text: `query($from:String!,$to:String!){shop{name} sales(from:$from,to:$to){date}}`}
	result, err := d.execute(t.Context(), r)
	if err == nil || !strings.Contains(err.Error(), "page 2 failed") || strings.Contains(err.Error(), "private details") || len(result.Data) > 0 {
		t.Fatalf("got %+v, %v", result, err)
	}
}
