package shopify

import (
	"context"
	"encoding/json/v2"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/ask-dipper/dipper/internal/stock"
)

const (
	loginPath = "/admin/oauth/access_token"
	// renewBefore keeps a token from expiring between a check and the change it allows.
	renewBefore = 10 * time.Minute
)

// login is an app's own ID and secret. Shopify exchanges them for a token that
// lasts a day, so Dipper asks for another before that one ends.
type login struct {
	id, secret string
	mu         sync.Mutex
	token      string
	renew      time.Time
}

// NewWithLogin is New for an app's login, written as CLIENT_ID:CLIENT_SECRET.
func NewWithLogin(shop, collection, idAndSecret string, removals bool) (*Store, error) {
	id, secret, ok := strings.Cut(idAndSecret, ":")
	if !ok || id == "" || secret == "" {
		return nil, errors.New("the app's login must be CLIENT_ID:CLIENT_SECRET")
	}
	s, err := New(shop, collection, "", removals)
	if err == nil {
		s.login = &login{id: id, secret: secret}
	}
	return s, err
}

// access returns a token that works now.
func (s *Store) access(ctx context.Context) (string, error) {
	if s.login == nil {
		return s.token, nil
	}
	l := s.login
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.token != "" && time.Now().Before(l.renew) {
		return l.token, nil
	}
	form := url.Values{"grant_type": {"client_credentials"}, "client_id": {l.id}, "client_secret": {l.secret}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.source+loginPath, strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := s.client.Do(req)
	if err != nil {
		return "", stock.NotDone("could not reach " + s.source + " to renew the login")
	}
	defer func() { _ = resp.Body.Close() }()
	var got struct {
		Token   string `json:"access_token"`
		Seconds int    `json:"expires_in"`
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK || err != nil || json.Unmarshal(raw, &got) != nil || got.Token == "" {
		return "", stock.NotDone("the store refused the app's login; check that the app is still installed and its secret hasn't changed")
	}
	// Without a lifetime, ask again soon.
	life := max(time.Duration(got.Seconds)*time.Second-renewBefore, time.Minute)
	l.token, l.renew = got.Token, time.Now().Add(life)
	return l.token, nil
}

// refused forgets a token the store no longer accepts, unless it was already
// replaced, so that the next request asks for another.
func (s *Store) refused(token string) {
	if s.login == nil {
		return
	}
	s.login.mu.Lock()
	defer s.login.mu.Unlock()
	if s.login.token == token {
		s.login.token = ""
	}
}
