package updatenotice

import (
	"path/filepath"
	"testing"
	"time"
)

func TestIsNewerComparesSemver(t *testing.T) {
	for _, tc := range []struct {
		latest, current string
		want            bool
	}{
		{"0.10.0", "0.9.0", true},
		{"0.9.0", "0.9.0", false},
		{"0.9.0", "0.10.0", false},
		{"1.0.0", "1.0.0-rc.1", true},
		{"v1.0.0", "0.9.0", false},
		{"garbage", "0.9.0", false},
	} {
		if got := IsNewer(tc.latest, tc.current); got != tc.want {
			t.Errorf("IsNewer(%q, %q) = %v", tc.latest, tc.current, got)
		}
	}
}

func TestCacheIsStaleAfterCheckInterval(t *testing.T) {
	now := time.Date(2026, 1, 2, 12, 0, 0, 0, time.UTC)
	for checkedAt, want := range map[string]bool{
		"2026-01-02T11:00:00+00:00":      false,
		"2026-01-02T11:00:00.123456789Z": false,
		"2026-01-01T11:00:00+00:00":      true,
		"2099-01-01T00:00:00Z":           true,
		"not a timestamp":                true,
	} {
		if got := isStale(cacheFile{LastCheckedAt: checkedAt}, now); got != want {
			t.Errorf("isStale(%q) = %v, want %v", checkedAt, got, want)
		}
	}
}

func TestWrittenTimestampsParseBack(t *testing.T) {
	now := time.Now()
	cache := cacheFile{LastCheckedAt: now.UTC().Format(timestampLayout)}
	if isStale(cache, now) {
		t.Fatalf("fresh timestamp %q reads as stale", cache.LastCheckedAt)
	}
}

func TestFailedRefreshKeepsTheRecordedVersionAndRecordsTheAttempt(t *testing.T) {
	t.Setenv(releaseMetadataURLEnv, "http://127.0.0.1:9/release-metadata.json")
	path := filepath.Join(t.TempDir(), "cache.json")
	if err := writeCache(path, cacheFile{LastCheckedAt: "2000-01-01T00:00:00Z", LatestVersion: "2099.2.0"}); err != nil {
		t.Fatal(err)
	}
	refresh(t.Context(), []string{path})
	got, _ := readCache(path)
	if got.LatestVersion != "2099.2.0" || isStale(got, time.Now()) {
		t.Fatalf("cache = %+v", got)
	}
}

func TestReadNewestCachePrefersTheLatestCheck(t *testing.T) {
	dir := t.TempDir()
	older, newer := filepath.Join(dir, "a.json"), filepath.Join(dir, "b.json")
	if err := writeCache(older, cacheFile{LastCheckedAt: "2026-01-01T00:00:00Z", LatestVersion: "1.0.0"}); err != nil {
		t.Fatal(err)
	}
	if err := writeCache(newer, cacheFile{LastCheckedAt: "2026-01-02T00:00:00Z", LatestVersion: "2.0.0"}); err != nil {
		t.Fatal(err)
	}
	got, ok := readNewestCache([]string{older, newer, filepath.Join(dir, "missing.json")})
	if !ok || got.LatestVersion != "2.0.0" {
		t.Fatalf("got %+v, %v", got, ok)
	}
}
