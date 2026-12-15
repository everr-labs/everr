package updatenotice

import (
	"os"
	"path/filepath"
	"syscall"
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

func TestCheckedAtIgnoresFutureAndUnparseableTimes(t *testing.T) {
	now := time.Date(2026, 1, 2, 12, 0, 0, 0, time.UTC)
	for checkedAtValue, want := range map[string]time.Time{
		"2026-01-02T11:00:00+00:00":      time.Date(2026, 1, 2, 11, 0, 0, 0, time.UTC),
		"2026-01-02T11:00:00.123456789Z": time.Date(2026, 1, 2, 11, 0, 0, 123456789, time.UTC),
		"2099-01-01T00:00:00Z":           {},
		"not a timestamp":                {},
	} {
		if got := checkedAt(cacheFile{LastCheckedAt: checkedAtValue}, now); !got.Equal(want) {
			t.Errorf("checkedAt(%q) = %v, want %v", checkedAtValue, got, want)
		}
	}
}

func TestReadNewestCachePrefersTheLatestPastCheck(t *testing.T) {
	dir := t.TempDir()
	write := func(name, checkedAt, version string) cachePath {
		path := cachePath{file: filepath.Join(dir, name)}
		if err := writeCache(path, cacheFile{LastCheckedAt: checkedAt, LatestVersion: version}); err != nil {
			t.Fatal(err)
		}
		return path
	}
	paths := []cachePath{
		write("future.json", "2999-01-01T00:00:00Z", "3.0.0"),
		write("older.json", "2026-01-01T00:00:00Z", "1.0.0"),
		write("newer.json", "2026-01-02T00:00:00Z", "2.0.0"),
		{file: filepath.Join(dir, "missing.json")},
	}
	got, _, ok := readNewestCache(paths)
	if !ok || got.LatestVersion != "2.0.0" {
		t.Fatalf("got %+v, %v", got, ok)
	}
}

func TestPrivateCacheRejectsADirectoryOthersCanWrite(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "everr")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	path := cachePath{file: filepath.Join(dir, "cache.json"), private: true}
	if err := writeCache(path, cacheFile{LastCheckedAt: "2026-01-01T00:00:00Z", LatestVersion: "2.0.0"}); err != nil {
		t.Fatal(err)
	}
	if _, ok := readCache(path); !ok {
		t.Fatal("private dir rejected")
	}
	if err := os.Chmod(dir, 0o777); err != nil {
		t.Fatal(err)
	}
	if _, ok := readCache(path); ok {
		t.Fatal("world-writable dir accepted")
	}
	if err := writeCache(path, cacheFile{}); err == nil {
		t.Fatal("wrote into a world-writable dir")
	}
}

func TestCacheReadIgnoresFIFOsAndSymlinks(t *testing.T) {
	dir := t.TempDir()
	fifo := filepath.Join(dir, "fifo.json")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Fatal(err)
	}
	target := cachePath{file: filepath.Join(dir, "real.json")}
	if err := writeCache(target, cacheFile{LastCheckedAt: "2026-01-01T00:00:00Z", LatestVersion: "2.0.0"}); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link.json")
	if err := os.Symlink(target.file, link); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{fifo, link} {
		if _, ok := readCache(cachePath{file: path}); ok {
			t.Errorf("read %s", filepath.Base(path))
		}
	}
}
