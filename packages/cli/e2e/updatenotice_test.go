package e2e

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	everrcli "github.com/everr-labs/everr/packages/cli"
)

const updateNotice = "A new version of everr is available"

func writeUpdateCache(t *testing.T, env *Env, latestVersion, lastCheckedAt string) {
	t.Helper()
	body, err := json.MarshalIndent(map[string]any{
		"last_checked_at":  lastCheckedAt,
		"latest_version":   latestVersion,
		"update_available": true,
	}, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(env.UpdateCachePath()), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(env.UpdateCachePath(), body, 0o644); err != nil {
		t.Fatal(err)
	}
}

// releaseMetadataServer serves release metadata for version and counts
// requests. Requests without the CLI User-Agent get a 404.
func releaseMetadataServer(t *testing.T, version string) (url string, requests *atomic.Int32) {
	t.Helper()
	requests = &atomic.Int32{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/everr-app/release-metadata.json" || r.URL.RawQuery != "" ||
			!strings.HasPrefix(r.UserAgent(), "everr-cli/"+everrcli.Version+" ") {
			http.NotFound(w, r)
			return
		}
		requests.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"version": version})
	}))
	t.Cleanup(server.Close)
	return server.URL + "/everr-app/release-metadata.json", requests
}

// freshCheck is a check recent enough that the CLI does not refresh it.
var freshCheck = time.Now().UTC().Add(-time.Minute).Format(time.RFC3339)

func TestCachedUpdatePrintsNoticeOnStderrWithoutNetwork(t *testing.T) {
	env := NewEnv(t)
	writeUpdateCache(t, env, "2099.1.0", freshCheck)
	url, requests := releaseMetadataServer(t, "2099.2.0")
	res := env.WithReleaseMetadataURL(url).Run("skills", "list").Success(t)
	assertContains(t, res.Stderr, updateNotice+": 2099.1.0 (you have "+everrcli.Version+"). Run: everr upgrade")
	assertNotContains(t, res.Stdout, updateNotice)
	if got := requests.Load(); got != 0 {
		t.Fatalf("metadata requests = %d, want 0", got)
	}
}

func TestFailedReleaseCheckWaitsADayBeforeRetrying(t *testing.T) {
	env := NewEnv(t)
	writeUpdateCache(t, env, "2098.1.0", "2000-01-01T00:00:00Z")
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		http.Error(w, "unavailable", http.StatusServiceUnavailable)
	}))
	t.Cleanup(server.Close)
	env.WithReleaseMetadataURL(server.URL + "/everr-app/release-metadata.json")

	for range 2 {
		assertContains(t, env.Run("skills", "list").Success(t).Stderr, updateNotice+": 2098.1.0")
	}
	if got := requests.Load(); got != 1 {
		t.Fatalf("metadata requests = %d, want 1", got)
	}
}

func TestNoticeKeepsMachineOutputClean(t *testing.T) {
	srv := newCloudServer(t, map[string]reply{"POST /api/cli/orgs/org-1/sql": {Body: "{\"ok\":1}\n"}})
	env := NewEnv(t).WithAPIBaseURL(srv.URL)
	env.WriteSession(srv.URL, "token-sql")
	writeUpdateCache(t, env, "2099.1.0", freshCheck)

	res := env.Run("cloud", "query", "SELECT 1 AS ok", "--format", "ndjson").Success(t)
	if res.Stdout != "{\"ok\":1}\n" {
		t.Errorf("stdout = %q", res.Stdout)
	}
	assertContains(t, res.Stderr, updateNotice)
}

func TestStaleCacheNotifiesOnceWithTheRefreshedVersion(t *testing.T) {
	env := NewEnv(t)
	writeUpdateCache(t, env, "2098.1.0", "2000-01-01T00:00:00Z")
	url, requests := releaseMetadataServer(t, "2099.1.0")

	stderr := env.WithReleaseMetadataURL(url).Run("skills", "list").Success(t).Stderr
	if got := strings.Count(stderr, updateNotice); got != 1 {
		t.Fatalf("notices = %d, want 1\n%s", got, stderr)
	}
	assertContains(t, stderr, updateNotice+": 2099.1.0")
	if got := requests.Load(); got != 1 {
		t.Fatalf("metadata requests = %d, want 1", got)
	}
}

func TestCachedCurrentVersionDoesNotPrintNotice(t *testing.T) {
	env := NewEnv(t)
	writeUpdateCache(t, env, everrcli.Version, freshCheck)
	assertNotContains(t, env.Run("skills", "list").Success(t).Stderr, updateNotice)
}

func TestEnvironmentTurnsTheNoticeAndTheCheckOff(t *testing.T) {
	for _, tc := range []struct {
		key, value   string
		wantNotice   bool
		wantRequests int32
	}{
		{"CI", "true", false, 0},
		{"EVERR_NO_UPDATE_NOTICE", "1", false, 0},
		{"CI", "false", true, 1},
	} {
		t.Run(tc.key+"="+tc.value, func(t *testing.T) {
			env := NewEnv(t)
			writeUpdateCache(t, env, "2099.1.0", "2000-01-01T00:00:00Z")
			url, requests := releaseMetadataServer(t, "2099.1.0")
			res := env.WithReleaseMetadataURL(url).Setenv(tc.key, tc.value).Run("skills", "list").Success(t)
			if got := strings.Contains(res.Stderr, updateNotice); got != tc.wantNotice {
				t.Fatalf("notice shown = %v, want %v\n%s", got, tc.wantNotice, res.Stderr)
			}
			if got, want := requests.Load(), tc.wantRequests; got != want {
				t.Fatalf("metadata requests = %d, want %d", got, want)
			}
		})
	}
}

func readOnlyDir(t *testing.T, dir string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o755) })
}

// A check is recorded in the data dir, or in the temp dir when the data dir
// is read-only, so a second run makes no request. With nowhere to record it,
// every run checks, and still notifies.
func TestReleaseCheckIsRecorded(t *testing.T) {
	for _, tc := range []struct {
		name                       string
		readOnlyData, readOnlyTemp bool
		wantRequests               int32
	}{
		{"data dir", false, false, 1},
		{"temp fallback", true, false, 1},
		{"nowhere to record", true, true, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.readOnlyData && os.Geteuid() == 0 {
				t.Skip("root ignores directory permissions")
			}
			env := NewEnv(t)
			if tc.readOnlyData {
				readOnlyDir(t, platformDataLocalDir(env.HomeDir))
			}
			if tc.readOnlyTemp {
				readOnlyDir(t, env.TempDir)
			}
			url, requests := releaseMetadataServer(t, "2099.1.0")
			env.WithReleaseMetadataURL(url)
			for range 2 {
				res := env.Run("skills", "list").Success(t)
				assertContains(t, res.Stderr, updateNotice+": 2099.1.0")
				assertNotContains(t, res.Stdout, updateNotice)
			}
			if got := requests.Load(); got != tc.wantRequests {
				t.Fatalf("metadata requests = %d, want %d", got, tc.wantRequests)
			}
		})
	}
}

func TestCommandErrorPrintsAfterTheNotice(t *testing.T) {
	env := NewEnv(t).Setenv("EVERR_SQL_HTTP_ORIGIN", "http://127.0.0.1:9")
	writeUpdateCache(t, env, "2099.1.0", freshCheck)
	stderr := env.Run("local", "query", "SHOW TABLES").Failure(t, 2).Stderr
	lines := strings.Split(strings.TrimSpace(stderr), "\n")
	if len(lines) != 2 || !strings.Contains(lines[0], updateNotice) || !strings.Contains(lines[1], "everr local start") {
		t.Fatalf("stderr = %q", stderr)
	}
}

func TestCommandsThatSkipTheNotice(t *testing.T) {
	url, _ := releaseMetadataServer(t, everrcli.Version)
	for _, tc := range []struct {
		args  []string
		stdin string
		code  int
	}{
		{[]string{"upgrade"}, "", 0},
		{[]string{"uninstall"}, "\n", 0},
		{[]string{"wrap", "--", "true"}, "", 2},
	} {
		t.Run(tc.args[0], func(t *testing.T) {
			env := NewEnv(t).WithReleaseMetadataURL(url).Setenv("EVERR_OTLP_HTTP_ORIGIN", "http://127.0.0.1:9")
			writeUpdateCache(t, env, "2099.1.0", freshCheck)
			cmd := env.Command(tc.args...)
			cmd.Stdin = strings.NewReader(tc.stdin)
			res := RunCmd(t, cmd).Failure(t, tc.code)
			assertNotContains(t, res.Stdout+res.Stderr, updateNotice)
		})
	}
}
