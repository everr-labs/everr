package auth

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/everr-labs/everr/packages/cli/internal/api"
	"github.com/everr-labs/everr/packages/cli/internal/session"
)

func TestInteractiveOrganizationSelectionRechecksMembershipBeforeSaving(t *testing.T) {
	var membershipRemoved atomic.Bool
	var accountReads atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/api/cli/account" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
			return
		}
		accountReads.Add(1)
		organizations := `{"id":"org-personal","name":"Projects"}`
		if !membershipRemoved.Load() {
			organizations += `,{"id":"org-client","name":"Projects"}`
		}
		io.WriteString(w, `{"userId":"user","email":"user@example.test","name":"User","organizations":[`+
			organizations+`],"legacyOrganizationId":null}`)
	}))
	t.Cleanup(srv.Close)
	dir := t.TempDir()
	t.Setenv("EVERR_CONFIG_DIR", dir)
	store := session.At(dir)
	if err := store.SaveLogin(session.Session{APIBaseURL: srv.URL, Token: "token", UserID: "user"}, "org-personal"); err != nil {
		t.Fatal(err)
	}
	err := UseOrganization(t.Context(), io.Discard, nil, func(_ string, organizations []api.Organization) (string, error) {
		if len(organizations) != 2 {
			t.Fatalf("picker organizations = %+v", organizations)
		}
		membershipRemoved.Store(true)
		return "org-client", nil
	})
	if err == nil || !strings.Contains(err.Error(), "org-client") || !strings.Contains(err.Error(), srv.URL) {
		t.Fatalf("expected revoked membership error, got %v", err)
	}
	if count := accountReads.Load(); count != 2 {
		t.Errorf("account discovery ran %d times, want 2", count)
	}
	if id, err := store.DefaultOrganization(srv.URL, "user"); err != nil || id != "org-personal" {
		t.Errorf("default after revoked membership = %q, %v", id, err)
	}
}
