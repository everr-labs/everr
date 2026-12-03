// Package updatenotice tells users when a newer CLI release exists.
package updatenotice

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/Masterminds/semver/v3"
	"github.com/everr-labs/everr/packages/cli/internal/atomicfile"
	"github.com/everr-labs/everr/packages/cli/internal/build"
	"github.com/everr-labs/everr/packages/cli/internal/homebrew"
)

const (
	checkInterval         = 24 * time.Hour
	fetchTimeout          = 750 * time.Millisecond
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

// DisableEnv turns the notice and its release check off.
const DisableEnv = "EVERR_NO_UPDATE_NOTICE"

// Enabled reports whether this process should check for a newer release:
// not in CI and not when the user opted out.
func Enabled() bool {
	return !envSet(DisableEnv) && !envSet("CI")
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
	cached, hasCache := readNewestCache(paths)
	if hasCache && !isStale(cached, time.Now()) {
		return func() { printNotice(w, cached.forCurrentVersion()) }
	}
	refreshed := make(chan cacheFile, 1)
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
func refresh(ctx context.Context, paths []string) cacheFile {
	var status cacheFile
	if metadata, err := FetchReleaseMetadata(ctx, fetchTimeout); err == nil {
		status.LatestVersion = metadata.Version
	} else {
		current, _ := readNewestCache(paths)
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

// readNewestCache returns the most recently checked of the caches at paths.
func readNewestCache(paths []string) (cacheFile, bool) {
	var newest cacheFile
	var newestAt time.Time
	found := false
	for _, path := range paths {
		cache, ok := readCache(path)
		if !ok {
			continue
		}
		at, _ := time.Parse(time.RFC3339Nano, cache.LastCheckedAt)
		if !found || at.After(newestAt) {
			newest, newestAt, found = cache, at, true
		}
	}
	return newest, found
}

func readCache(path string) (cacheFile, bool) {
	body, err := os.ReadFile(path)
	if err != nil {
		return cacheFile{}, false
	}
	var cache cacheFile
	if err := json.Unmarshal(body, &cache); err != nil {
		return cacheFile{}, false
	}
	return cache, true
}

func writeCache(path string, cache cacheFile) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return fmt.Errorf("create %s: %w", filepath.Dir(path), err)
	}
	body, err := json.MarshalIndent(cache, "", "  ")
	if err != nil {
		return err
	}
	if err := atomicfile.WriteFile(path, body, 0o644); err != nil {
		return fmt.Errorf("write %s: %w", path, err)
	}
	return nil
}

func isStale(cache cacheFile, now time.Time) bool {
	lastChecked, err := time.Parse(time.RFC3339Nano, cache.LastCheckedAt)
	if err != nil {
		return true
	}
	elapsed := now.Sub(lastChecked)
	return elapsed < 0 || elapsed >= checkInterval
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

// cachePaths lists where the check is recorded, in order of preference. The
// temp dir is the fallback for sandboxes where the data dir is read-only, so
// they still check once a day rather than on every command.
func cachePaths() []string {
	var paths []string
	if base, err := build.DataLocalDir(); err == nil {
		paths = append(paths, filepath.Join(base, build.SessionNamespace, cacheFileName()))
	}
	return append(paths, filepath.Join(os.TempDir(), fmt.Sprintf("everr-%d", os.Getuid()), cacheFileName()))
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
