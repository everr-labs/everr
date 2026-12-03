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

// Start prints an upgrade notice to w from the last recorded check, and
// refreshes a stale check in the background so the network round trip
// overlaps the command. Call the returned wait before exiting so the refresh
// can record its result; it waits at most the fetch timeout from Start.
func Start(ctx context.Context, w io.Writer) (wait func()) {
	path, err := cachePath()
	if err != nil {
		return func() {}
	}
	cached, hasCache := readCache(path)
	cached = cached.forCurrentVersion()
	if hasCache {
		printNotice(w, cached)
		if !isStale(cached, time.Now()) {
			return func() {}
		}
	}
	unsaved := make(chan cacheFile, 1)
	go func() {
		defer close(unsaved)
		if status, saved := refresh(context.WithoutCancel(ctx), path); !saved {
			unsaved <- status
		}
	}()
	return func() {
		// When the result can't be saved (a read-only data dir, as in some
		// sandboxes), no later run would ever print it, so print it now.
		if status, ok := <-unsaved; ok && status.LatestVersion != cached.LatestVersion {
			printNotice(w, status)
		}
	}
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
// recorded too, so an unreachable or hanging endpoint costs one timeout a day
// instead of one per command. It keeps the version in the cache as it is now,
// not as Start read it, so it never undoes a newer version that a concurrent
// process recorded meanwhile.
func refresh(ctx context.Context, path string) (status cacheFile, saved bool) {
	metadata, err := FetchReleaseMetadata(ctx, fetchTimeout)
	if err == nil {
		status.LatestVersion = metadata.Version
	} else {
		current, _ := readCache(path)
		status.LatestVersion = current.LatestVersion
	}
	status.LastCheckedAt = time.Now().UTC().Format(timestampLayout)
	status = status.forCurrentVersion()
	return status, writeCache(path, status) == nil
}

func (c cacheFile) forCurrentVersion() cacheFile {
	c.UpdateAvailable = IsNewer(c.LatestVersion, build.Version())
	return c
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

func cachePath() (string, error) {
	base, err := build.DataLocalDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, build.SessionNamespace, cacheFileName()), nil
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
