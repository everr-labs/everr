// Package sourcemaps implements `everr sourcemaps`, which uploads the source
// maps of a browser build so Everr can resolve minified stack frames.
package sourcemaps

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/spf13/cobra"

	"github.com/everr-labs/everr/packages/cli/internal/api"
	"github.com/everr-labs/everr/packages/cli/internal/auth"
	"github.com/everr-labs/everr/packages/cli/internal/cmdutil"
	"github.com/everr-labs/everr/packages/cli/internal/git"
)

// parallelUploads is how many maps are in flight at once.
const parallelUploads = 4

// NewCommand builds `everr sourcemaps`.
func NewCommand() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "sourcemaps",
		Short: "Upload source maps so minified browser stack frames resolve",
	}
	cmd.AddCommand(uploadCommand())
	return cmd
}

type options struct {
	dir, service, version, urlPrefix string
}

func uploadCommand() *cobra.Command {
	opts := &options{}
	cmd := &cobra.Command{
		Use:   "upload",
		Short: "Upload every *.map under a build directory, with the bundle beside it",
		RunE: func(cmd *cobra.Command, args []string) error {
			opts.dir = args[0]
			if opts.service == "" {
				return cmdutil.UsageErrorf(cmd, "the following required arguments were not provided:\n  --service <NAME>")
			}
			if !strings.HasPrefix(opts.urlPrefix, "/") {
				return cmdutil.UsageErrorf(cmd, "--url-prefix must start with /")
			}
			uploads, err := plan(opts)
			if err != nil {
				return err
			}
			client, err := auth.NewClient(true)
			if err != nil {
				return err
			}
			client.PrintTarget()
			return run(cmd.Context(), cmd.OutOrStdout(), cmd.ErrOrStderr(), client, opts, uploads)
		},
	}
	cmdutil.Positionals(cmd, cmdutil.Arg{Name: "DIR", Help: "Build output directory, e.g. dist"})
	flags := cmd.Flags()
	flags.StringVar(&opts.service, "service", "", "Service name, the same as the app's service.name")
	flags.StringVar(&opts.version, "version", "", "Service version, the same as the WebSDK serviceVersion")
	flags.StringVar(&opts.urlPrefix, "url-prefix", "/", "URL path the directory is served at")
	cmdutil.ValueName(cmd, "service", "NAME")
	cmdutil.ValueName(cmd, "version", "VERSION")
	cmdutil.ValueName(cmd, "url-prefix", "PATH")
	cmdutil.ShowDefault(cmd, "url-prefix")
	return cmd
}

// upload is one map to send. A map without its bundle has failure set.
type upload struct {
	// file is the map's path under DIR, for output.
	file    string
	path    string
	request api.SourceMapUpload
	failure string
}

var bundleExtensions = []string{".js", ".mjs", ".cjs"}

// plan finds each JavaScript bundle's map under opts.dir and names it the way
// the server stores it. Repository and revision come from git; paths are
// relative to the repository root, or to the working directory outside git.
func plan(opts *options) ([]upload, error) {
	dir, err := realPath(opts.dir)
	if err != nil {
		return nil, err
	}
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		return nil, fmt.Errorf("%s is not a directory", opts.dir)
	}
	root, inGit := git.Run(dir, "rev-parse", "--show-toplevel")
	if !inGit {
		if root, err = os.Getwd(); err != nil {
			return nil, err
		}
	}
	if root, err = realPath(root); err != nil {
		return nil, err
	}
	repository, revision := "", ""
	if inGit {
		remote, _ := git.Run(dir, "remote", "get-url", "origin")
		if slug, ok := git.NormalizeRemoteSlug(remote); ok {
			repository = "https://" + slug
		}
		revision, _ = git.Run(dir, "rev-parse", "HEAD")
	}

	var uploads []upload
	err = filepath.WalkDir(dir, func(file string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		bundle := strings.TrimSuffix(file, ".map")
		if entry.IsDir() || bundle == file || !slices.Contains(bundleExtensions, filepath.Ext(bundle)) {
			return nil
		}
		rel, _ := filepath.Rel(dir, file)
		mapDir, _ := filepath.Rel(root, filepath.Dir(file))
		mapDir = filepath.ToSlash(mapDir)
		if mapDir == ".." || strings.HasPrefix(mapDir, "../") {
			return fmt.Errorf("%s is outside %s; run from the repository root", opts.dir, root)
		}
		if mapDir == "." {
			mapDir = ""
		}
		u := upload{
			file: filepath.ToSlash(rel),
			path: file,
			request: api.SourceMapUpload{
				Service:    opts.service,
				Version:    opts.version,
				BundlePath: path.Join(opts.urlPrefix, filepath.ToSlash(strings.TrimSuffix(rel, ".map"))),
				MapDir:     mapDir,
				Repository: repository,
				Revision:   revision,
			},
		}
		if info, err := os.Stat(bundle); err != nil || info.IsDir() {
			u.failure = "no bundle " + filepath.Base(bundle) + " beside the map"
		}
		uploads = append(uploads, u)
		return nil
	})
	if err != nil {
		return nil, err
	}
	if len(uploads) == 0 {
		return nil, fmt.Errorf("no JavaScript source maps (*.js.map) under %s", opts.dir)
	}
	return uploads, nil
}

func realPath(p string) (string, error) {
	abs, err := filepath.Abs(p)
	if err != nil {
		return "", err
	}
	if resolved, err := filepath.EvalSymlinks(abs); err == nil {
		return resolved, nil
	}
	return abs, nil
}

// contentHash matches a file name part that looks like a build hash, such as
// Vite's BdN3x8kQ or webpack's 3f2a1b9c.
var contentHash = regexp.MustCompile(`^[A-Za-z0-9_]{6,}$`)

func hasContentHash(bundlePath string) bool {
	name := path.Base(bundlePath)
	for _, part := range strings.FieldsFunc(name, func(r rune) bool { return r == '-' || r == '.' }) {
		if contentHash.MatchString(part) && strings.ContainsAny(part, "0123456789") {
			return true
		}
	}
	return false
}

func run(ctx context.Context, out, errOut io.Writer, client *api.Client, opts *options, uploads []upload) error {
	if opts.version == "" {
		var unhashed []string
		for _, u := range uploads {
			if !hasContentHash(u.request.BundlePath) {
				unhashed = append(unhashed, u.request.BundlePath)
			}
		}
		if len(unhashed) > 0 {
			fmt.Fprintf(errOut, "warning: no content hash in the name of %s (%d of %d bundles); pass --version, or the next build's maps replace these\n", unhashed[0], len(unhashed), len(uploads))
		}
	}

	var mu sync.Mutex
	failed := 0
	report := func(u upload, stored *api.SourceMapStored, err error) {
		mu.Lock()
		defer mu.Unlock()
		if err != nil {
			failed++
			fmt.Fprintf(out, "failed   %s: %s\n", u.file, err)
			return
		}
		fmt.Fprintf(out, "uploaded %s -> %s (%d segments)\n", u.file, u.request.BundlePath, stored.Segments)
	}

	queue := make(chan upload)
	var wg sync.WaitGroup
	for range parallelUploads {
		wg.Go(func() {
			for u := range queue {
				if u.failure != "" {
					report(u, nil, errors.New(u.failure))
					continue
				}
				mapJSON, err := os.ReadFile(u.path)
				if err != nil {
					report(u, nil, err)
					continue
				}
				stored, err := client.UploadSourceMap(ctx, u.request, mapJSON)
				report(u, stored, err)
			}
		})
	}
	for _, u := range uploads {
		queue <- u
	}
	close(queue)
	wg.Wait()

	target := opts.service
	if opts.version != "" {
		target += "@" + opts.version
	}
	if failed > 0 {
		return fmt.Errorf("%d of %d source maps for %s failed to upload", failed, len(uploads), target)
	}
	fmt.Fprintf(out, "Uploaded %d source maps for %s.\n", len(uploads), target)
	return nil
}
