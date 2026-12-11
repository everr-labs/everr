// Package session stores the signed-in Everr Cloud session.
package session

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/gofrs/flock"

	"github.com/everr-labs/everr/packages/cli/internal/atomicfile"
	"github.com/everr-labs/everr/packages/cli/internal/build"
)

// Session is the saved login. The JSON field names are the on-disk format
// shared with the previous CLI.
type Session struct {
	APIBaseURL string `json:"api_base_url"`
	Token      string `json:"token"`
	// UserID is recorded when the installation supports account discovery.
	UserID string `json:"user_id,omitempty"`
}

func (s *Session) UnmarshalJSON(data []byte) error {
	var raw struct {
		APIBaseURL *string `json:"api_base_url"`
		Token      *string `json:"token"`
		UserID     string  `json:"user_id"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	if raw.APIBaseURL == nil {
		return errors.New("missing field `api_base_url`")
	}
	if raw.Token == nil {
		return errors.New("missing field `token`")
	}
	*s = Session{APIBaseURL: *raw.APIBaseURL, Token: *raw.Token, UserID: raw.UserID}
	return nil
}

// Older files carry extra top-level keys (settings); they are ignored on load
// and dropped on the next save.
type sessionFile struct {
	Session  *Session                     `json:"session"`
	Defaults map[string]map[string]string `json:"organization_defaults,omitempty"`
}

// Store reads and writes the session file in one directory.
type Store struct {
	dir string
}

// User returns the store in the user's config directory.
func User() (*Store, error) {
	dir, err := UserConfigDir()
	if err != nil {
		return nil, err
	}
	return At(dir), nil
}

// At returns a store rooted at dir.
func At(dir string) *Store { return &Store{dir: dir} }

// Path is the session file's location.
func (s *Store) Path() string {
	return filepath.Join(s.dir, build.SessionFileName)
}

// Load returns the saved session, or nil when there is none.
func (s *Store) Load() (*Session, error) {
	file, err := s.read()
	return file.Session, err
}

// LoadWithDefault reads the credential and its personal default from the same snapshot.
func (s *Store) LoadWithDefault() (*Session, string, error) {
	file, err := s.read()
	if file.Session == nil || err != nil {
		return nil, "", err
	}
	return file.Session, file.Defaults[file.Session.APIBaseURL][file.Session.UserID], nil
}

// DefaultOrganization returns the preference remembered for an account on an installation.
func (s *Store) DefaultOrganization(apiBaseURL, userID string) (string, error) {
	file, err := s.read()
	return file.Defaults[apiBaseURL][userID], err
}

func (s *Store) read() (sessionFile, error) {
	path := s.Path()
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return sessionFile{}, nil
	}
	if err != nil {
		return sessionFile{}, err
	}
	var file sessionFile
	if err := json.Unmarshal(data, &file); err != nil {
		return sessionFile{}, fmt.Errorf("Invalid session file %s: %w", path, err)
	}
	return file, nil
}

// Save replaces the saved session atomically, retaining existing preferences.
func (s *Store) Save(session Session) error {
	return s.saveLogin(session, nil)
}

// SaveLogin replaces the session and saves the login's personal default together.
func (s *Store) SaveLogin(session Session, defaultID string) error {
	return s.saveLogin(session, &defaultID)
}

func (s *Store) saveLogin(session Session, defaultID *string) error {
	unlock, err := s.lock()
	if err != nil {
		return err
	}
	defer unlock()
	file, err := s.read()
	if err != nil {
		return err
	}
	file.Session = &session
	if defaultID != nil && session.UserID != "" {
		file.setDefault(session, *defaultID)
	}
	return s.write(file)
}

// SetDefault updates the preference only while expected is still signed in.
// userID also records account discovery support for sessions saved by older CLIs.
func (s *Store) SetDefault(expected Session, userID, defaultID string) (bool, error) {
	unlock, err := s.lock()
	if err != nil {
		return false, err
	}
	defer unlock()
	file, err := s.read()
	if err != nil || !sameLogin(file.Session, expected) {
		return false, err
	}
	file.Session.UserID = userID
	file.setDefault(*file.Session, defaultID)
	return true, s.write(file)
}

func (f *sessionFile) setDefault(session Session, defaultID string) {
	if defaultID == "" {
		delete(f.Defaults[session.APIBaseURL], session.UserID)
		if len(f.Defaults[session.APIBaseURL]) == 0 {
			delete(f.Defaults, session.APIBaseURL)
		}
		return
	}
	if f.Defaults == nil {
		f.Defaults = make(map[string]map[string]string)
	}
	if f.Defaults[session.APIBaseURL] == nil {
		f.Defaults[session.APIBaseURL] = make(map[string]string)
	}
	f.Defaults[session.APIBaseURL][session.UserID] = defaultID
}

func (s *Store) write(file sessionFile) error {
	data, err := json.MarshalIndent(file, "", "  ")
	if err != nil {
		return err
	}
	return atomicfile.WriteFile(s.Path(), data, 0o600)
}

// Clear removes the saved session only if it is still expected, so a logout
// racing a newer login keeps the newer one. It reports whether it removed it.
func (s *Store) Clear(expected Session) (bool, error) {
	unlock, err := s.lock()
	if err != nil {
		return false, err
	}
	defer unlock()
	file, err := s.read()
	if err != nil {
		return false, err
	}
	if !sameLogin(file.Session, expected) {
		return false, nil
	}
	if len(file.Defaults) == 0 {
		return true, os.Remove(s.Path())
	}
	file.Session = nil
	return true, s.write(file)
}

func sameLogin(current *Session, expected Session) bool {
	return current != nil && current.APIBaseURL == expected.APIBaseURL && current.Token == expected.Token
}

// Wipe removes the saved session, if any.
func (s *Store) Wipe() error {
	unlock, err := s.lock()
	if err != nil {
		return err
	}
	defer unlock()
	if err := os.Remove(s.Path()); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

func (s *Store) lock() (unlock func(), err error) {
	if err := os.MkdirAll(s.dir, 0o755); err != nil {
		return nil, err
	}
	path := strings.TrimSuffix(s.Path(), filepath.Ext(s.Path())) + ".lock"
	lock := flock.New(path)
	if err := lock.Lock(); err != nil {
		return nil, err
	}
	return func() { _ = lock.Close() }, nil
}

// UserConfigDir is where the session lives: EVERR_CONFIG_DIR, else the
// platform config directory the previous CLI used.
func UserConfigDir() (string, error) {
	if dir, ok := os.LookupEnv("EVERR_CONFIG_DIR"); ok {
		if !filepath.IsAbs(dir) {
			return "", errors.New("EVERR_CONFIG_DIR must be an absolute path")
		}
		return dir, nil
	}
	base, err := build.PlatformDir("XDG_CONFIG_HOME", ".config")
	if err != nil {
		return "", fmt.Errorf("failed to resolve user config dir: %w", err)
	}
	return filepath.Join(base, build.SessionNamespace), nil
}
