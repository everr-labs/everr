package auth

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"unicode"

	"github.com/everr-labs/everr/packages/cli/internal/api"
	"github.com/everr-labs/everr/packages/cli/internal/git"
	"github.com/everr-labs/everr/packages/cli/internal/session"
)

// OrganizationTarget identifies the source used to select the command's organization.
type OrganizationTarget struct {
	ID         string
	Source     string
	ConfigPath string
}

// NewClient resolves a command's target once. API-key runs may use a flag or
// project link, but never read the personal default.
func NewClient(ctx context.Context, allowAPIKey bool, explicit *string) (*api.Client, OrganizationTarget, error) {
	client, saved, defaultID, err := commandCredential(allowAPIKey)
	if err != nil {
		return nil, OrganizationTarget{}, err
	}
	target, err := resolveTarget(ctx, client.BaseURL(), explicit, defaultID)
	if err != nil {
		return nil, target, err
	}
	if target.ID != "" {
		if err := checkTargetSupport(ctx, client, saved, target.ID); err != nil {
			return nil, target, err
		}
		client = client.ForOrganization(target.ID)
	} else if saved != nil && saved.UserID != "" {
		return nil, target, fmt.Errorf("no organization selected on %s; run `everr cloud org list`, then pass `--org <id>` or set a personal default with `everr cloud org use`", client.BaseURL())
	}
	return client, target, nil
}

func commandCredential(allowAPIKey bool) (*api.Client, *session.Session, string, error) {
	if allowAPIKey {
		token := os.Getenv("EVERR_API_KEY")
		if token == "" {
			token = os.Getenv("EVERR_API_TOKEN")
		}
		if token != "" {
			client, err := apiKeyClient(token)
			return client, nil, "", err
		}
	}
	store, err := session.User()
	if err != nil {
		return nil, nil, "", err
	}
	saved, defaultID, err := store.LoadWithDefault()
	if err != nil {
		return nil, nil, "", err
	}
	if saved == nil {
		return nil, nil, "", noSessionError()
	}
	client, err := api.FromSession(*saved)
	return client, saved, defaultID, err
}

func apiKeyClient(token string) (*api.Client, error) {
	target := os.Getenv("EVERR_API_URL")
	if target == "" {
		_, saved, err := loadSession()
		if err != nil {
			return nil, err
		}
		if saved == nil {
			return nil, errors.New("EVERR_API_KEY is set but no target URL is configured; set EVERR_API_URL or run `everr cloud login`.")
		}
		target = saved.APIBaseURL
	}
	normalized, err := NormalizeURL(target)
	if err != nil {
		return nil, err
	}
	return api.FromToken(normalized, token)
}

func resolveTarget(ctx context.Context, baseURL string, explicit *string, defaultID string) (OrganizationTarget, error) {
	if explicit != nil {
		if !validOrganizationID(*explicit) {
			return OrganizationTarget{}, invalidOrganizationError(*explicit, "--org", baseURL)
		}
		return OrganizationTarget{ID: *explicit, Source: "flag"}, nil
	}
	config, err := git.FindOrganizationConfig(ctx, ".")
	if err != nil {
		return OrganizationTarget{}, fmt.Errorf("selecting an organization on %s: %w. Pass `--org <id>` to select a target for this command.", baseURL, err)
	}
	if config != nil {
		id, linked, err := readProjectLink(ctx, config, baseURL)
		if err != nil {
			return OrganizationTarget{}, err
		}
		if linked {
			return OrganizationTarget{ID: id, Source: "git-local", ConfigPath: config.Path}, nil
		}
	}
	if defaultID != "" && !validOrganizationID(defaultID) {
		return OrganizationTarget{}, invalidOrganizationError(defaultID, "personal default", baseURL)
	}
	return OrganizationTarget{ID: defaultID, Source: "default"}, nil
}

func checkTargetSupport(ctx context.Context, client *api.Client, saved *session.Session, id string) error {
	supported, err := client.SupportsOrganizationSelection(ctx)
	if err != nil {
		return fmt.Errorf("checking organization selection on %s: %w", client.BaseURL(), err)
	}
	if !supported {
		return unsupportedOrganizationError(client.BaseURL())
	}
	if saved == nil || saved.UserID != "" {
		return nil
	}
	// Legacy files do not establish that the server supports scoped requests.
	account, err := getAccount(ctx, client)
	if err != nil {
		return err
	}
	if account == nil {
		return unsupportedOrganizationError(client.BaseURL())
	}
	_, err = requireOrganization(account, id, client.BaseURL())
	return err
}

func validOrganizationID(id string) bool {
	return id != "" && id != "." && id != ".." && !strings.ContainsAny(id, "/\\%?#;") &&
		!strings.ContainsFunc(id, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) })
}

func noSessionError() error {
	return errors.New("No active session. Run `everr cloud login`.")
}

func invalidOrganizationError(id, source, baseURL string) error {
	return fmt.Errorf("invalid organization ID %q from %s for %s; use a stable ID from `everr cloud org list`", id, source, baseURL)
}

func unsupportedOrganizationError(baseURL string) error {
	return fmt.Errorf("%s does not support selecting an organization; upgrade the installation and run `everr cloud login` again", baseURL)
}
