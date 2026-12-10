// Package updatenotice tells users when a newer CLI release exists.
package updatenotice

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"github.com/Masterminds/semver/v3"
	"github.com/everr-labs/everr/packages/cli/internal/atomicfile"
	"github.com/everr-labs/everr/packages/cli/internal/build"
	"github.com/everr-labs/everr/packages/cli/internal/homebrew"
)

const (
	// disableEnv turns the notice and its release check off.
	disableEnv            = "EVERR_NO_UPDATE_NOTICE"
	checkInterval         = 24 * time.Hour
	fetchTimeout          = 750 * time.Millisecond
	fetchTimeoutEnv       = "EVERR_RELEASE_CHECK_TIMEOUT_FOR_TESTS"
	maxCacheBytes         = 64 << 10
	releaseMetadataPath   = "/everr-app/release-metadata.json"
	releaseMetadataURLEnv = "EVERR_RELEASE_METADATA_URL_FOR_TESTS"
	// chrono's to_rfc3339 layout, which the previous CLI wrote.
	timestampLayout = "2006-01-02T15:04:05.999999999-07:00"
)

// ReleaseMetadata is the published CLI release metadata. Unknown fields are
// ignored.
type ReleaseMetadata struct {
	Version string `json:"version"`
}

type cacheFile struct {
	LastCheckedAt   string `json:"last_checked_at"`
	LatestVersion   string `json:"latest_version"`
	UpdateAvailable bool   `json:"update_available"`
}

// Enabled reports whether this process should check for a newer release:
// not in CI and not when the user opted out.
func Enabled() bool {
	return !envSet(disableEnv) && !envSet("CI")
}

// envSet treats a non-empty value as set, except one that parses as false,
// since some setups export CI=false.
func envSet(name string) bool {
	value := os.Getenv(name)
	if value == "" {
		return false
	}
	set, err := strconv.ParseBool(value)
	return err != nil || set
}

// Start checks for a newer release and returns a func that prints the
// upgrade notice to w; call it after the command, before exiting. A recent
// check prints from the cache with no network call. A stale or missing one is
// refreshed in the background while the command runs, and the notice reports
// the refreshed result, so it waits at most the fetch timeout from Start.
func Start(ctx context.Context, w io.Writer) (finish func()) {
	paths := cachePaths()
	cached, at, ok := readNewestCache(paths)
	if ok && time.Since(at) < checkInterval {
		return func() { printNotice(w, cached.forCurrentVersion()) }
	}
	refreshed := make(chan cacheFile, 1)
	// A cancelled command must not be recorded as a failed check, which would
	// skip checks for a day.
	go func() { refreshed <- refresh(context.WithoutCancel(ctx), paths) }()
	return func() { printNotice(w, <-refreshed) }
}

func printNotice(w io.Writer, status cacheFile) {
	if !status.UpdateAvailable {
		return
	}
	fmt.Fprintf(w, "A new version of %s is available: %s (you have %s). Run: %s\n",
		build.CommandName(), status.LatestVersion, build.Version(), upgradeCommand())
}

func upgradeCommand() string {
	if homebrew.Installed() {
		return homebrew.UpgradeCommand
	}
	return build.CommandName() + " upgrade"
}

// refresh fetches the latest version and records it. A failed fetch is
// recorded too, keeping the newest version on disk, so an unreachable or
// hanging endpoint costs one timeout a day instead of one per command. Reading
// the version back now, not when Start ran, keeps a newer one that a
// concurrent process recorded meanwhile.
func refresh(ctx context.Context, paths []cachePath) cacheFile {
	var status cacheFile
	if metadata, err := FetchReleaseMetadata(ctx, releaseCheckTimeout()); err == nil {
		status.LatestVersion = metadata.Version
	} else {
		current, _, _ := readNewestCache(paths)
		status.LatestVersion = current.LatestVersion
	}
	status.LastCheckedAt = time.Now().UTC().Format(timestampLayout)
	status = status.forCurrentVersion()
	for _, path := range paths {
		if writeCache(path, status) == nil {
			break
		}
	}
	return status
}

func (c cacheFile) forCurrentVersion() cacheFile {
	c.UpdateAvailable = IsNewer(c.LatestVersion, build.Version())
	return c
}

// readNewestCache returns the most recently checked of the caches at paths
// and when it was checked.
func readNewestCache(paths []cachePath) (newest cacheFile, newestAt time.Time, found bool) {
	now := time.Now()
	for _, path := range paths {
		cache, ok := readCache(path)
		if !ok {
			continue
		}
		if at := checkedAt(cache, now); !found || at.After(newestAt) {
			newest, newestAt, found = cache, at, true
		}
	}
	return newest, newestAt, found
}

// checkedAt is when cache was checked. An unparseable or future time reads as
// the zero time, which is always stale: a future time that won the newest
// cache would refresh on every run, while refresh rewrites only the first
// writable cache.
func checkedAt(cache cacheFile, now time.Time) time.Time {
	at, err := time.Parse(time.RFC3339Nano, cache.LastCheckedAt)
	if err != nil || at.After(now) {
		return time.Time{}
	}
	return at
}

// readCache reads a cache only from a regular file. O_NONBLOCK and the size
// cap keep a FIFO, device or huge file planted at the path from hanging the
// command or exhausting memory.
func readCache(path cachePath) (cacheFile, bool) {
	if path.private && checkPrivateDir(filepath.Dir(path.file)) != nil {
		return cacheFile{}, false
	}
	file, err := os.OpenFile(path.file, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return cacheFile{}, false
	}
	defer file.Close()
	if info, err := file.Stat(); err != nil || !info.Mode().IsRegular() {
		return cacheFile{}, false
	}
	body, err := io.ReadAll(io.LimitReader(file, maxCacheBytes))
	if err != nil {
		return cacheFile{}, false
	}
	var cache cacheFile
	if err := json.Unmarshal(body, &cache); err != nil {
		return cacheFile{}, false
	}
	return cache, true
}

func writeCache(path cachePath, cache cacheFile) error {
	dir := filepath.Dir(path.file)
	if path.private {
		if err := os.Mkdir(dir, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
			return fmt.Errorf("create %s: %w", dir, err)
		}
		if err := checkPrivateDir(dir); err != nil {
			return err
		}
	} else if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("create %s: %w", dir, err)
	}
	body, err := json.MarshalIndent(cache, "", "  ")
	if err != nil {
		return err
	}
	if err := atomicfile.WriteFile(path.file, body, 0o644); err != nil {
		return fmt.Errorf("write %s: %w", path.file, err)
	}
	return nil
}

// checkPrivateDir accepts dir only when it is a real directory that this user
// owns and nobody else can write to. The temp fallback lives in a shared
// directory such as /tmp, where another user could create it first.
func checkPrivateDir(dir string) error {
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !info.IsDir() || !ok || int(stat.Uid) != os.Getuid() || info.Mode().Perm()&0o022 != 0 {
		return fmt.Errorf("%s is not a private directory owned by this user", dir)
	}
	return nil
}

// FetchReleaseMetadata downloads the latest release metadata.
func FetchReleaseMetadata(ctx context.Context, timeout time.Duration) (ReleaseMetadata, error) {
	url := releaseMetadataURL()
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return ReleaseMetadata{}, fmt.Errorf("GET %s: %w", url, err)
	}
	req.Header.Set("User-Agent", build.UserAgent())
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return ReleaseMetadata{}, fmt.Errorf("GET %s: %w", url, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return ReleaseMetadata{}, fmt.Errorf("GET %s: HTTP status %s", url, resp.Status)
	}
	var metadata ReleaseMetadata
	if err := json.NewDecoder(resp.Body).Decode(&metadata); err != nil {
		return ReleaseMetadata{}, fmt.Errorf("parse %s: %w", url, err)
	}
	return metadata, nil
}

func releaseMetadataURL() string {
	if url, ok := build.DebugOverride(releaseMetadataURLEnv); ok {
		return url
	}
	return build.DefaultDocsBaseURL + releaseMetadataPath
}

// cachePath is one place the check is recorded. A private path sits in a
// directory shared with other users, so its parent must pass checkPrivateDir.
type cachePath struct {
	file    string
	private bool
}

// cachePaths lists where the check is recorded, in order of preference. The
// temp dir is the fallback for sandboxes where the data dir is read-only, so
// they still check once a day rather than on every command.
func cachePaths() []cachePath {
	var paths []cachePath
	if base, err := build.DataLocalDir(); err == nil {
		paths = append(paths, cachePath{file: filepath.Join(base, build.SessionNamespace, cacheFileName())})
	}
	return append(paths, cachePath{
		file:    filepath.Join(os.TempDir(), fmt.Sprintf("everr-%d", os.Getuid()), cacheFileName()),
		private: true,
	})
}

func releaseCheckTimeout() time.Duration {
	if value, ok := build.DebugOverride(fetchTimeoutEnv); ok {
		if timeout, err := time.ParseDuration(value); err == nil {
			return timeout
		}
	}
	return fetchTimeout
}

func cacheFileName() string {
	if build.Release {
		return "cli-update-check.json"
	}
	return "cli-update-check-dev.json"
}

// IsNewer reports whether latest is a strictly greater semver than current.
// Unparseable versions never count as newer.
func IsNewer(latest, current string) bool {
	l, err := semver.StrictNewVersion(latest)
	if err != nil {
		return false
	}
	c, err := semver.StrictNewVersion(current)
	if err != nil {
		return false
	}
	return l.GreaterThan(c)
}
