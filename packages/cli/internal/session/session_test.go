package session

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

func TestOldSessionCanBeReplacedWithAnAccountLogin(t *testing.T) {
	store := At(t.TempDir())
	old := `{"session":{"api_base_url":"https://example.test","token":"old-token"},"settings":{"wizard_completed":true}}`
	if err := os.WriteFile(store.Path(), []byte(old), 0o644); err != nil {
		t.Fatal(err)
	}
	session, err := store.Load()
	if err != nil || session == nil {
		t.Fatalf("load: %v, %v", session, err)
	}
	session.Token = "new-token"
	session.UserID = "alice"
	if err := store.SaveLogin(*session, ""); err != nil {
		t.Fatal(err)
	}

	data, err := os.ReadFile(store.Path())
	if err != nil {
		t.Fatal(err)
	}
	var saved any
	if err := json.Unmarshal(data, &saved); err != nil {
		t.Fatal(err)
	}
	want := map[string]any{"session": map[string]any{"api_base_url": "https://example.test", "token": "new-token", "user_id": "alice"}}
	if !reflect.DeepEqual(saved, want) {
		t.Errorf("saved %v, want %v", saved, want)
	}
	info, err := os.Stat(store.Path())
	if err != nil {
		t.Fatal(err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Errorf("session file mode %o, want 600", perm)
	}
}

func TestClearingASessionPreservesANewerLogin(t *testing.T) {
	store := At(t.TempDir())
	old := Session{APIBaseURL: "https://example.test", Token: "old-token", UserID: "alice"}
	newer := Session{APIBaseURL: old.APIBaseURL, Token: "new-token", UserID: "bob"}
	for _, s := range []Session{old, newer} {
		if err := store.SaveLogin(s, ""); err != nil {
			t.Fatal(err)
		}
	}

	if cleared, err := store.Clear(old); err != nil || cleared {
		t.Fatalf("clear old: %v, %v", cleared, err)
	}
	if got, _ := store.Load(); got == nil || *got != newer {
		t.Fatalf("session after clearing old = %v, want %v", got, newer)
	}
	if cleared, err := store.Clear(newer); err != nil || !cleared {
		t.Fatalf("clear newer: %v, %v", cleared, err)
	}
	if got, _ := store.Load(); got != nil {
		t.Fatalf("session after clear = %v, want none", got)
	}
	if cleared, err := store.Clear(newer); err != nil || cleared {
		t.Fatalf("clear again: %v, %v", cleared, err)
	}
}

func TestWipeRemovesTheSessionAndToleratesNone(t *testing.T) {
	store := At(t.TempDir())
	if err := store.Wipe(); err != nil {
		t.Fatal(err)
	}
	if err := store.SaveLogin(Session{APIBaseURL: "https://example.test", Token: "t", UserID: "alice"}, ""); err != nil {
		t.Fatal(err)
	}
	if err := store.Wipe(); err != nil {
		t.Fatal(err)
	}
	if got, _ := store.Load(); got != nil {
		t.Fatalf("session after wipe = %v", got)
	}
}

func TestConfigDirMustBeAbsolute(t *testing.T) {
	t.Setenv("EVERR_CONFIG_DIR", "relative/dir")
	if _, err := UserConfigDir(); err == nil {
		t.Fatal("relative EVERR_CONFIG_DIR was accepted")
	}
}

func TestChangingTheDefaultKeepsNewLoginsAndLogout(t *testing.T) {
	store := At(t.TempDir())
	first := Session{APIBaseURL: "https://example.test", Token: "first-token", UserID: "one"}
	second := Session{APIBaseURL: first.APIBaseURL, Token: "second-token", UserID: "two"}
	if err := store.SaveLogin(first, "org-one"); err != nil {
		t.Fatal(err)
	}
	if err := store.SaveLogin(second, "org-two"); err != nil {
		t.Fatal(err)
	}
	if changed, err := store.SetDefault(first, "org-other"); err != nil || changed {
		t.Fatalf("stale preference update = %t, %v", changed, err)
	}
	got, defaultID, err := store.LoadWithDefault()
	if err != nil || got == nil || *got != second || defaultID != "org-two" {
		t.Fatalf("active session and default = %+v, %q, %v", got, defaultID, err)
	}
	if changed, err := store.SetDefault(second, "org-three"); err != nil || !changed {
		t.Fatalf("active preference update = %t, %v", changed, err)
	}
	if cleared, err := store.Clear(second); err != nil || !cleared {
		t.Fatalf("clear = %t, %v", cleared, err)
	}
	if changed, err := store.SetDefault(second, "org-other"); err != nil || changed {
		t.Fatalf("preference update after logout = %t, %v", changed, err)
	}
	if saved, err := store.Load(); err != nil || saved != nil {
		t.Fatalf("session after logout = %+v, %v", saved, err)
	}
	for _, tc := range []struct {
		account Session
		want    string
	}{{first, "org-one"}, {second, "org-three"}} {
		id, err := store.DefaultOrganization(tc.account.APIBaseURL, tc.account.UserID)
		if err != nil || id != tc.want {
			t.Errorf("default for user %s = %q, %v; want %q", tc.account.UserID, id, err, tc.want)
		}
	}
}
