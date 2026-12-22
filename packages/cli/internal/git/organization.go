package git

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

const OrganizationKey = "everr.orgId"

// OrganizationConfig is the clone-local configuration shared by its worktrees.
type OrganizationConfig struct {
	Path string
	dir  string
}

// FindOrganizationConfig returns nil outside a worktree.
func FindOrganizationConfig(ctx context.Context, dir string) (*OrganizationConfig, error) {
	out, stderr, err := runConfig(ctx, dir, "rev-parse", "--is-inside-work-tree", "--path-format=absolute", "--git-common-dir")
	missingGit := errors.Is(err, exec.ErrNotFound)
	if missingGit || strings.HasPrefix(stderr, "fatal: not a git repository (") {
		// Git also reports "not a git repository" for a damaged checkout
		// (e.g. missing HEAD) that can still have a project link.
		possible, inspectErr := couldBeCheckout(dir)
		if inspectErr != nil {
			return nil, fmt.Errorf("could not find the local Git configuration: %w", inspectErr)
		}
		if !possible {
			return nil, nil
		}
		if missingGit {
			return nil, errors.New("Git is required to read the project link; install Git and retry")
		}
	}
	if err != nil {
		return nil, fmt.Errorf("could not find the local Git configuration: %w", configError(stderr, err))
	}
	inside, commonDir, _ := strings.Cut(strings.TrimSuffix(out, "\n"), "\n")
	if inside == "false" {
		return nil, nil
	}
	if inside != "true" || !filepath.IsAbs(commonDir) {
		return nil, errors.New("Git did not identify an absolute path for the local configuration")
	}
	return &OrganizationConfig{Path: filepath.Join(commonDir, "config"), dir: dir}, nil
}

func couldBeCheckout(dir string) (bool, error) {
	if _, set := os.LookupEnv("GIT_DIR"); set {
		return true, nil
	}
	path, err := filepath.Abs(dir)
	if err != nil {
		return false, err
	}
	for {
		_, err := os.Lstat(filepath.Join(path, ".git"))
		if err == nil {
			return true, nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return false, err
		}
		parent := filepath.Dir(path)
		if parent == path {
			return false, nil
		}
		path = parent
	}
}

// Organization returns the configured ID, whether a link exists, and any Git
// error. It preserves empty or otherwise malformed IDs for the caller to validate.
func (c *OrganizationConfig) Organization(ctx context.Context) (string, bool, error) {
	out, stderr, err := runConfig(ctx, c.dir, "config", "--local", "--null", "--get-all", OrganizationKey)
	if exit, ok := errors.AsType[*exec.ExitError](err); ok && exit.ExitCode() == 1 && stderr == "" {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("could not read %s in %s: %w", OrganizationKey, c.Path, configError(stderr, err))
	}
	values := strings.Split(strings.TrimSuffix(out, "\x00"), "\x00")
	for _, value := range values[1:] {
		if values[0] != value {
			return "", false, fmt.Errorf("conflicting %s values in %s; run `everr cloud link --org <id>` to replace them", OrganizationKey, c.Path)
		}
	}
	return values[0], true, nil
}

func (c *OrganizationConfig) SetOrganization(ctx context.Context, id string) error {
	_, stderr, err := runConfig(ctx, c.dir, "config", "--local", "--replace-all", "--", OrganizationKey, id)
	if err != nil {
		return fmt.Errorf("could not write %s in %s: %w", OrganizationKey, c.Path, configError(stderr, err))
	}
	return nil
}

func runConfig(ctx context.Context, dir string, args ...string) (stdout, stderr string, err error) {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = dir
	cmd.Env = append(cmd.Environ(), "LC_ALL=C")
	out, err := cmd.Output()
	if exit, ok := errors.AsType[*exec.ExitError](err); ok {
		stderr = strings.TrimSpace(string(exit.Stderr))
	}
	return string(out), stderr, err
}

func configError(stderr string, err error) error {
	if stderr == "" {
		return err
	}
	return fmt.Errorf("%s: %w", stderr, err)
}
