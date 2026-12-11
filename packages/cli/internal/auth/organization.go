package auth

import (
	"context"
	"fmt"
	"io"
	"slices"

	"github.com/everr-labs/everr/packages/cli/internal/api"
	"github.com/everr-labs/everr/packages/cli/internal/cmdutil"
	"github.com/everr-labs/everr/packages/cli/internal/git"
	"github.com/everr-labs/everr/packages/cli/internal/session"
)

// OrganizationPicker asks an interactive user for one of the offered IDs.
type OrganizationPicker func(title string, organizations []api.Organization) (string, error)

func getAccount(ctx context.Context, client *api.Client) (*api.AccountResponse, error) {
	account, err := client.GetAccount(ctx)
	if err != nil {
		return nil, fmt.Errorf("discovering organizations on %s: %w", client.BaseURL(), err)
	}
	if account != nil && account.UserID == "" {
		return nil, fmt.Errorf("account discovery on %s returned an empty user ID", client.BaseURL())
	}
	return account, nil
}

func accountClient() (*session.Store, *session.Session, *api.Client, error) {
	store, saved, err := loadSession()
	if err != nil {
		return nil, nil, nil, err
	}
	if saved == nil {
		return nil, nil, nil, noSessionError()
	}
	client, err := api.FromSession(*saved)
	return store, saved, client, err
}

func availableOrganizations(account *api.AccountResponse) []api.Organization {
	if account.LegacyOrganizationID == nil {
		return account.Organizations
	}
	if i := organizationIndex(account.Organizations, *account.LegacyOrganizationID); i >= 0 {
		return account.Organizations[i : i+1]
	}
	return nil
}

func organizationIndex(organizations []api.Organization, id string) int {
	return slices.IndexFunc(organizations, func(org api.Organization) bool { return org.ID == id })
}

func requireOrganization(account *api.AccountResponse, id, baseURL string) (api.Organization, error) {
	if !validOrganizationID(id) {
		return api.Organization{}, invalidOrganizationError(id, "organization selection", baseURL)
	}
	if account.LegacyOrganizationID != nil && id != *account.LegacyOrganizationID {
		return api.Organization{}, fmt.Errorf("organization %q on %s requires a fresh session; run `everr cloud login` to authorize access to your organizations", id, baseURL)
	}
	if i := organizationIndex(account.Organizations, id); i >= 0 {
		return account.Organizations[i], nil
	}
	return api.Organization{}, fmt.Errorf("organization %q is unavailable to your account on %s; review your memberships with `everr cloud org list`", id, baseURL)
}

func chooseOrganization(ctx context.Context, client *api.Client, account *api.AccountResponse, explicit *string, remembered string, pick OrganizationPicker, title string) (api.Organization, error) {
	baseURL := client.BaseURL()
	if explicit != nil {
		return requireOrganization(account, *explicit, baseURL)
	}
	available := availableOrganizations(account)
	if i := organizationIndex(available, remembered); remembered != "" && i >= 0 {
		return requireOrganization(account, remembered, baseURL)
	}
	switch {
	case len(available) == 1:
		return requireOrganization(account, available[0].ID, baseURL)
	case len(available) > 1 && pick != nil:
		id, err := pick(title, available)
		if err != nil {
			return api.Organization{}, err
		}
		// Membership can change while the user is choosing a target.
		current, err := getAccount(ctx, client)
		if err != nil {
			return api.Organization{}, err
		}
		if current == nil {
			return api.Organization{}, unsupportedOrganizationError(baseURL)
		}
		if account.UserID != current.UserID {
			return api.Organization{}, fmt.Errorf("the active account on %s changed while selecting an organization; retry the command", baseURL)
		}
		return requireOrganization(current, id, baseURL)
	default:
		return api.Organization{}, nil
	}
}

// ListOrganizations prints the account's memberships independent of any project link.
func ListOrganizations(ctx context.Context, out io.Writer, asJSON bool) error {
	store, saved, client, err := accountClient()
	if err != nil {
		return err
	}
	account, err := getAccount(ctx, client)
	if err != nil {
		return err
	}
	var organizations []api.Organization
	var defaultID string
	if account == nil {
		if saved.UserID != "" {
			return unsupportedOrganizationError(client.BaseURL())
		}
		legacy, err := client.GetMe(ctx)
		if err != nil {
			return err
		}
		if legacy.OrganizationID == "" {
			return unsupportedOrganizationError(client.BaseURL())
		}
		organizations = []api.Organization{{ID: legacy.OrganizationID, Name: legacy.OrganizationName}}
		defaultID = legacy.OrganizationID
	} else {
		organizations = account.Organizations
		if account.LegacyOrganizationID != nil {
			defaultID = *account.LegacyOrganizationID
		} else {
			defaultID, err = store.DefaultOrganization(saved.APIBaseURL, account.UserID)
			if err != nil {
				return err
			}
		}
	}
	type membership struct {
		api.Organization
		IsDefault bool `json:"isDefault"`
	}
	listing := make([]membership, 0, len(organizations))
	for _, org := range organizations {
		listing = append(listing, membership{Organization: org, IsDefault: org.ID == defaultID})
	}
	if asJSON {
		return cmdutil.PrintJSON(out, listing)
	}
	if len(listing) == 0 {
		fmt.Fprintf(out, "No organizations on %s. Ask your administrator for an invitation.\n", client.BaseURL())
	}
	for _, org := range listing {
		suffix := ""
		if org.IsDefault {
			suffix = " (personal default)"
		}
		fmt.Fprintf(out, "%s (%s)%s\n", org.Name, org.ID, suffix)
	}
	return nil
}

// UseOrganization changes the personal default while retaining any project link.
func UseOrganization(ctx context.Context, out io.Writer, explicit *string, pick OrganizationPicker) error {
	store, saved, client, err := accountClient()
	if err != nil {
		return err
	}
	account, err := getAccount(ctx, client)
	if err != nil {
		return err
	}
	baseURL := client.BaseURL()
	if account == nil {
		return unsupportedOrganizationError(baseURL)
	}
	selected, err := chooseOrganization(ctx, client, account, explicit, "", pick, "Select your personal default organization")
	if err != nil {
		return err
	}
	if selected.ID == "" {
		return missingChoiceError(account, baseURL, "cloud org use")
	}
	changed, err := store.SetDefault(*saved, account.UserID, selected.ID)
	if err != nil {
		return err
	}
	if !changed {
		return fmt.Errorf("the active login on %s changed; review it before running `everr cloud org use` again", baseURL)
	}
	fmt.Fprintf(out, "Personal default: %s (%s)\n", selected.Name, selected.ID)
	config, err := git.FindOrganizationConfig(ctx, ".")
	if err == nil && config != nil {
		var id string
		var linked bool
		id, linked, err = readProjectLink(ctx, config, baseURL)
		if linked && err == nil {
			if i := organizationIndex(account.Organizations, id); i >= 0 {
				fmt.Fprintf(out, "Project link: %s (%s) in %s\n", account.Organizations[i].Name, id, config.Path)
			} else {
				fmt.Fprintf(out, "Project link: %s in %s\n", id, config.Path)
			}
		}
	}
	if err != nil {
		fmt.Fprintf(out, "Project link: %v\n", err)
	}
	return nil
}

// LinkOrganization chooses or checks the clone-local project link.
func LinkOrganization(ctx context.Context, out io.Writer, explicit *string, check bool, pick OrganizationPicker) error {
	config, err := git.FindOrganizationConfig(ctx, ".")
	if err != nil {
		return err
	}
	if config == nil {
		return fmt.Errorf("`everr cloud link` requires a Git worktree")
	}
	_, _, client, err := accountClient()
	if err != nil {
		return err
	}
	baseURL := client.BaseURL()
	selection := explicit
	linked := false
	if selection == nil {
		id, found, err := readProjectLink(ctx, config, baseURL)
		if err != nil {
			return err
		}
		if found {
			selection, linked = &id, true
		} else if check {
			return fmt.Errorf("no project link in %s for %s; run `everr cloud link --org <id>`", config.Path, baseURL)
		}
	}
	account, err := getAccount(ctx, client)
	if err != nil {
		return err
	}
	if account == nil {
		return unsupportedOrganizationError(baseURL)
	}
	if selection == nil {
		fmt.Fprintf(out, "Project link location: %s\n", config.Path)
	}
	selected, err := chooseOrganization(ctx, client, account, selection, "", pick, "Select the organization for this project")
	if err != nil {
		return err
	}
	if selected.ID == "" {
		return missingChoiceError(account, baseURL, "cloud link")
	}
	if !linked {
		if err := config.SetOrganization(ctx, selected.ID); err != nil {
			return err
		}
	}
	fmt.Fprintf(out, "Project link: %s (%s) in %s\n", selected.Name, selected.ID, config.Path)
	return nil
}

func readProjectLink(ctx context.Context, config *git.OrganizationConfig, baseURL string) (string, bool, error) {
	id, linked, err := config.Organization(ctx)
	if err != nil {
		return "", false, fmt.Errorf("selecting an organization on %s: %w", baseURL, err)
	}
	if linked && !validOrganizationID(id) {
		return "", false, invalidOrganizationError(id, git.OrganizationKey+" in "+config.Path, baseURL)
	}
	return id, linked, nil
}

func missingChoiceError(account *api.AccountResponse, baseURL, command string) error {
	if len(availableOrganizations(account)) == 0 {
		return fmt.Errorf("no organizations are available to your account on %s; ask your administrator for an invitation", baseURL)
	}
	return fmt.Errorf("select an organization on %s with `everr %s --org <id>`; run `everr cloud org list` to see your organizations", baseURL, command)
}
