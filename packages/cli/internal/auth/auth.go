// Package auth signs in to Everr Cloud and resolves the credential API
// clients use.
package auth

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"strings"

	"github.com/everr-labs/everr/packages/cli/internal/api"
	"github.com/everr-labs/everr/packages/cli/internal/build"
	"github.com/everr-labs/everr/packages/cli/internal/cmdutil"
	"github.com/everr-labs/everr/packages/cli/internal/session"
)

// Not gated to debug builds: the previous CLI read it in release builds too.
const apiBaseURLOverrideEnv = "EVERR_API_BASE_URL_FOR_TESTS"

// NormalizeURL validates an installation URL and strips trailing slashes.
func NormalizeURL(value string) (string, error) {
	raw := strings.TrimSpace(value)
	u, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("Invalid installation URL: %w", err)
	}
	if u.Scheme == "" {
		return "", errors.New("Invalid installation URL: relative URL without a base")
	}
	if (u.Scheme != "http" && u.Scheme != "https") ||
		u.Hostname() == "" ||
		u.User != nil ||
		u.RawQuery != "" || u.ForceQuery ||
		strings.Contains(raw, "#") {
		return "", errors.New("Installation URL must be an HTTP(S) URL without credentials, query, or fragment")
	}
	// Like the URL parser the previous CLI used: lowercase host, no default port.
	hostname, port := strings.ToLower(u.Hostname()), u.Port()
	if (u.Scheme == "http" && port == "80") || (u.Scheme == "https" && port == "443") {
		port = ""
	}
	switch {
	case port != "":
		u.Host = net.JoinHostPort(hostname, port)
	case strings.Contains(hostname, ":"):
		u.Host = "[" + hostname + "]"
	default:
		u.Host = hostname
	}
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawPath = ""
	return strings.TrimRight(u.String(), "/"), nil
}

// loadSession returns the user's session store and its saved session, nil
// when logged out.
func loadSession() (*session.Store, *session.Session, error) {
	store, err := session.User()
	if err != nil {
		return nil, nil, err
	}
	s, err := store.Load()
	return store, s, err
}

// LoginOptions are the `cloud login` flags.
type LoginOptions struct {
	// URL is the installation to sign in to; nil uses the saved session's
	// URL, else the build default.
	URL              *string
	NoOpen           bool
	Organization     *string
	PickOrganization OrganizationPicker
}

// Login signs in with the device flow and saves the session.
func Login(ctx context.Context, out io.Writer, opts LoginOptions) error {
	store, err := session.User()
	if err != nil {
		return err
	}
	var target string
	if opts.URL != nil {
		target = *opts.URL
	} else {
		saved, err := store.Load()
		if err != nil {
			return err
		}
		if saved != nil {
			target = saved.APIBaseURL
		} else if target, err = currentAPIBaseURL(); err != nil {
			return err
		}
	}
	apiBaseURL, err := NormalizeURL(target)
	if err != nil {
		return err
	}
	if opts.Organization != nil && !validOrganizationID(*opts.Organization) {
		return invalidOrganizationError(*opts.Organization, "--org", apiBaseURL)
	}
	fmt.Fprintf(out, "Authenticating with %s\n", apiBaseURL)
	s, err := AuthorizeWithPrompt(ctx, apiBaseURL, func(verificationURL *url.URL, code string) {
		if opts.NoOpen {
			fmt.Fprintf(out, "Open %s and confirm code %s\n", verificationURL, code)
		} else {
			openBrowserWithPrompt(out, verificationURL.String(), code)
		}
	})
	if err != nil {
		return err
	}
	client, err := api.FromSession(s)
	if err != nil {
		return err
	}
	account, err := getAccount(ctx, client)
	if err != nil {
		return err
	}
	if account == nil {
		if opts.Organization != nil {
			return unsupportedOrganizationError(client.BaseURL())
		}
		me, err := client.GetMe(ctx)
		if err != nil {
			return err
		}
		if err := store.Save(s); err != nil {
			return err
		}
		fmt.Fprintf(out, "Logged in as %s\nUsing organization: %s\n", me.Email, me.OrganizationName)
		return nil
	}
	if account.LegacyOrganizationID != nil {
		selected, err := chooseOrganization(ctx, client, account, opts.Organization, "", nil, "")
		if err != nil {
			return err
		}
		if err := store.Save(s); err != nil {
			return err
		}
		fmt.Fprintf(out, "Logged in as %s\n", account.Email)
		if selected.ID != "" {
			fmt.Fprintf(out, "Using organization: %s (%s)\n", selected.Name, selected.ID)
		}
		fmt.Fprintln(out, "This login is limited to its original organization. Run `everr cloud login` again to authorize access to your organizations.")
		return nil
	}
	s.UserID = account.UserID
	remembered, err := store.DefaultOrganization(s.APIBaseURL, s.UserID)
	if err != nil {
		return err
	}
	selected, err := chooseOrganization(ctx, client, account, opts.Organization, remembered, opts.PickOrganization, "Select your personal default organization")
	if err != nil {
		return err
	}
	if err := store.SaveLogin(s, selected.ID); err != nil {
		return err
	}
	fmt.Fprintf(out, "Logged in as %s\n", account.Email)
	switch {
	case selected.ID != "":
		fmt.Fprintf(out, "Personal default: %s (%s)\n", selected.Name, selected.ID)
	case len(availableOrganizations(account)) == 0:
		fmt.Fprintln(out, "No organizations are available. Ask your administrator for an invitation.")
	default:
		fmt.Fprintln(out, "Choose a personal default with `everr cloud org use --org <id>`. Run `everr cloud org list` to see your organizations.")
	}
	return nil
}

// Logout revokes the saved session and removes it.
func Logout(ctx context.Context, out io.Writer) error {
	store, s, err := loadSession()
	if err != nil {
		return err
	}
	if s == nil {
		fmt.Fprintln(out, "No active session.")
		return nil
	}
	client, err := api.FromSession(*s)
	if err != nil {
		return err
	}
	if err := client.Logout(ctx); err != nil {
		return err
	}
	cleared, err := store.Clear(*s)
	if err != nil {
		return err
	}
	if cleared {
		fmt.Fprintln(out, "Logged out.")
	} else {
		fmt.Fprintln(out, "Revoked the previous session. A newer login was preserved.")
	}
	return nil
}

// Status prints the signed-in identity and installation.
func Status(ctx context.Context, out io.Writer, asJSON bool, explicit *string) error {
	client, target, err := NewClient(ctx, false, explicit)
	if err != nil {
		return err
	}
	me, err := client.GetMe(ctx)
	if err != nil {
		return err
	}
	if asJSON {
		info := struct {
			URL        string `json:"url"`
			OrgSource  string `json:"orgSource"`
			ConfigPath string `json:"configPath,omitempty"`
			*api.MeResponse
		}{client.BaseURL(), target.Source, target.ConfigPath, me}
		return cmdutil.PrintJSON(out, info)
	}
	ingest := "not configured or unavailable on this server"
	if me.IngestEndpoint != nil {
		ingest = *me.IngestEndpoint
	}
	fmt.Fprintf(out, "Name: %s\n", me.Name)
	fmt.Fprintf(out, "Email: %s\n", me.Email)
	if me.OrganizationID != "" {
		fmt.Fprintf(out, "Organization: %s (%s)\n", me.OrganizationName, me.OrganizationID)
	} else {
		fmt.Fprintf(out, "Organization: %s\n", me.OrganizationName)
	}
	switch target.Source {
	case "flag":
		fmt.Fprintln(out, "Source: --org")
	case "git-local":
		fmt.Fprintf(out, "Source: local Git config (everr.orgId in %s)\n", target.ConfigPath)
	case "default":
		if target.ID != "" {
			fmt.Fprintln(out, "Source: personal default")
		} else {
			fmt.Fprintln(out, "Source: saved login")
		}
	}
	fmt.Fprintf(out, "Installation: %s\n", client.BaseURL())
	fmt.Fprintf(out, "Ingestion endpoint: %s\n", ingest)
	return nil
}

func openBrowserWithPrompt(out io.Writer, verificationURL, userCode string) {
	if err := cmdutil.OpenBrowser(verificationURL); err != nil {
		fmt.Fprintf(os.Stderr, "Could not open browser automatically.\nOpen this URL manually: %s (%v)\n", verificationURL, err)
	}

	codeLine := "  Code: " + userCode
	urlLine := "  URL:  " + verificationURL
	width := max(len(codeLine), len(urlLine)) + 2
	bar := strings.Repeat("─", width)
	fmt.Fprintf(out, "┌%s┐\n", bar)
	fmt.Fprintf(out, "│%-*s│\n", width, "  Authenticate")
	fmt.Fprintf(out, "│%-*s│\n", width, "")
	fmt.Fprintf(out, "│%-*s│\n", width, codeLine)
	fmt.Fprintf(out, "│%-*s│\n", width, urlLine)
	fmt.Fprintf(out, "└%s┘\n", bar)
}

func currentAPIBaseURL() (string, error) {
	if value, ok := os.LookupEnv(apiBaseURLOverrideEnv); ok {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			return "", errors.New("missing CLI API base URL override")
		}
		return trimmed, nil
	}
	return build.DefaultAPIBaseURL, nil
}
