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

func writeUpdateCache(t *testing.T, env *Env, latestVersion string, updateAvailable bool, lastCheckedAt string) {
	t.Helper()
	body, err := json.MarshalIndent(map[string]any{
		"last_checked_at":  lastCheckedAt,
		"latest_version":   latestVersion,
		"update_available": updateAvailable,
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
	writeUpdateCache(t, env, "2099.1.0", true, freshCheck)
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
	writeUpdateCache(t, env, "2098.1.0", true, "2000-01-01T00:00:00Z")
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
	srv := newCloudServer(t, map[string]reply{"POST /api/cli/sql": {Body: "{\"ok\":1}\n"}})
	env := NewEnv(t).WithAPIBaseURL(srv.URL)
	env.WriteSession(srv.URL, "token-sql")
	writeUpdateCache(t, env, "2099.1.0", true, freshCheck)

	res := env.Run("cloud", "query", "SELECT 1 AS ok", "--format", "ndjson").Success(t)
	if res.Stdout != "{\"ok\":1}\n" {
		t.Errorf("stdout = %q", res.Stdout)
	}
	assertContains(t, res.Stderr, updateNotice)
}

func TestMissingCacheChecksNotifiesAndRecords(t *testing.T) {
	env := NewEnv(t)
	url, requests := releaseMetadataServer(t, "2099.1.0")
	env.WithReleaseMetadataURL(url)

	res := env.Run("skills", "list").Success(t)
	assertContains(t, res.Stderr, updateNotice+": 2099.1.0")
	assertNotContains(t, res.Stdout, updateNotice)
	body, err := os.ReadFile(env.UpdateCachePath())
	if err != nil {
		t.Fatal(err)
	}
	var cache map[string]any
	if err := json.Unmarshal(body, &cache); err != nil {
		t.Fatal(err)
	}
	if cache["latest_version"] != "2099.1.0" || cache["update_available"] != true {
		t.Fatalf("cache = %s", body)
	}

	assertContains(t, env.Run("skills", "list").Success(t).Stderr, updateNotice+": 2099.1.0")
	if got := requests.Load(); got != 1 {
		t.Fatalf("metadata requests = %d, want 1", got)
	}
}
func TestStaleCacheNotifiesOnceWithTheRefreshedVersion(t *testing.T) {
	env := NewEnv(t)
	writeUpdateCache(t, env, "2098.1.0", true, "2000-01-01T00:00:00Z")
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
	writeUpdateCache(t, env, everrcli.Version, true, freshCheck)
	assertNotContains(t, env.Run("skills", "list").Success(t).Stderr, updateNotice)
}

func TestCIAndOptOutSilenceTheNoticeAndTheCheck(t *testing.T) {
	for _, kv := range [][2]string{{"CI", "true"}, {"EVERR_NO_UPDATE_NOTICE", "1"}} {
		t.Run(kv[0], func(t *testing.T) {
			env := NewEnv(t)
			writeUpdateCache(t, env, "2099.1.0", true, "2000-01-01T00:00:00Z")
			url, requests := releaseMetadataServer(t, "2099.1.0")
			res := env.WithReleaseMetadataURL(url).Setenv(kv[0], kv[1]).Run("skills", "list").Success(t)
			assertNotContains(t, res.Stdout+res.Stderr, updateNotice)
			if got := requests.Load(); got != 0 {
				t.Fatalf("metadata requests = %d, want 0", got)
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

func TestReadOnlyDataDirFallsBackToTheTempDir(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores directory permissions")
	}
	env := NewEnv(t)
	readOnlyDir(t, platformDataLocalDir(env.HomeDir))
	url, requests := releaseMetadataServer(t, "2099.1.0")
	env.WithReleaseMetadataURL(url)

	for range 2 {
		assertContains(t, env.Run("skills", "list").Success(t).Stderr, updateNotice+": 2099.1.0")
	}
	if got := requests.Load(); got != 1 {
		t.Fatalf("metadata requests = %d, want 1", got)
	}
}

func TestUnsavableCheckStillPrintsTheNotice(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores directory permissions")
	}
	env := NewEnv(t)
	readOnlyDir(t, platformDataLocalDir(env.HomeDir))
	readOnlyDir(t, env.TempDir)
	url, _ := releaseMetadataServer(t, "2099.1.0")

	res := env.WithReleaseMetadataURL(url).Run("skills", "list").Success(t)
	assertContains(t, res.Stderr, updateNotice+": 2099.1.0")
	assertNotContains(t, res.Stdout, updateNotice)
}
func TestCIFalseKeepsTheNotice(t *testing.T) {
	env := NewEnv(t).Setenv("CI", "false")
	writeUpdateCache(t, env, "2099.1.0", true, freshCheck)
	assertContains(t, env.Run("skills", "list").Success(t).Stderr, updateNotice)
}

func TestUpgradePrintsNoNotice(t *testing.T) {
	env := NewEnv(t)
	writeUpdateCache(t, env, "2099.1.0", true, freshCheck)
	url, _ := releaseMetadataServer(t, everrcli.Version)
	res := env.WithReleaseMetadataURL(url).Run("upgrade").Success(t)
	assertContains(t, res.Stdout, "Already up to date")
	assertNotContains(t, res.Stdout+res.Stderr, updateNotice)
}

func TestUninstallPrintsNoNotice(t *testing.T) {
	env := NewEnv(t)
	writeUpdateCache(t, env, "2099.1.0", true, freshCheck)
	cmd := env.Command("uninstall")
	cmd.Stdin = strings.NewReader("\n")
	res := RunCmd(t, cmd).Success(t)
	assertContains(t, res.Stdout, "To remove the CLI binary, run:")
	assertNotContains(t, res.Stdout+res.Stderr, updateNotice)
}

func TestWrapPrintsNoNotice(t *testing.T) {
	env := NewEnv(t).Setenv("EVERR_OTLP_HTTP_ORIGIN", "http://127.0.0.1:9")
	writeUpdateCache(t, env, "2099.1.0", true, freshCheck)
	res := env.Run("wrap", "--", "sh", "-c", "printf 'child stdout\\n'").Failure(t, 2)
	if res.Stdout != "" {
		t.Fatalf("stdout = %q", res.Stdout)
	}
	assertNotContains(t, res.Stderr, updateNotice)
}

func TestVersionFlagRemainsAvailableWithoutNotice(t *testing.T) {
	env := NewEnv(t)
	writeUpdateCache(t, env, "2099.1.0", true, freshCheck)
	res := env.Run("--version").Success(t)
	assertContains(t, res.Stdout, "everr")
	assertNotContains(t, res.Stdout+res.Stderr, updateNotice)
}
