package cloud

import (
	"fmt"
	"os"

	"charm.land/huh/v2"
	"github.com/spf13/cobra"
	"golang.org/x/term"

	"github.com/everr-labs/everr/packages/cli/internal/api"
	"github.com/everr-labs/everr/packages/cli/internal/auth"
	"github.com/everr-labs/everr/packages/cli/internal/cmdutil"
)

func orgCommand() *cobra.Command {
	cmd := &cobra.Command{Use: "org", Short: "List organizations and set the personal default"}
	cmd.AddCommand(orgListCommand(), orgUseCommand())
	return cmd
}

func orgListCommand() *cobra.Command {
	var asJSON bool
	cmd := &cobra.Command{
		Use:   "list",
		Short: "List organization memberships and show the personal default",
		RunE: func(cmd *cobra.Command, _ []string) error {
			return auth.ListOrganizations(cmd.Context(), cmd.OutOrStdout(), asJSON)
		},
	}
	cmd.Flags().BoolVar(&asJSON, "json", false, "Print organization names, IDs, and default markers as JSON")
	return cmd
}

func orgUseCommand() *cobra.Command {
	cmd := &cobra.Command{Use: "use", Short: "Set the personal default organization"}
	organization := cmdutil.OrganizationFlag(cmd, "Set this organization ID as the personal default")
	cmd.RunE = func(cmd *cobra.Command, _ []string) error {
		return auth.UseOrganization(cmd.Context(), cmd.OutOrStdout(), organization(), interactiveOrganizationPicker())
	}
	return cmd
}

func linkCommand() *cobra.Command {
	var check bool
	cmd := &cobra.Command{Use: "link", Short: "Link this Git clone to an organization or verify its current link"}
	organization := cmdutil.OrganizationFlag(cmd, "Link this Git clone to the organization ID")
	cmd.Flags().BoolVar(&check, "check", false, "Verify the existing link without changing it")
	cmd.RunE = func(cmd *cobra.Command, _ []string) error {
		if check && organization() != nil {
			return cmdutil.UsageErrorf(cmd, "--check and --org cannot be used together")
		}
		return auth.LinkOrganization(cmd.Context(), cmd.OutOrStdout(), organization(), check, interactiveOrganizationPicker())
	}
	return cmd
}

func interactiveOrganizationPicker() auth.OrganizationPicker {
	if !term.IsTerminal(int(os.Stdin.Fd())) || !term.IsTerminal(int(os.Stdout.Fd())) {
		return nil
	}
	return func(title string, organizations []api.Organization) (string, error) {
		options := make([]huh.Option[string], 0, len(organizations))
		for _, org := range organizations {
			options = append(options, huh.NewOption(fmt.Sprintf("%s (%s)", org.Name, org.ID), org.ID))
		}
		var selected string
		err := cmdutil.RunPrompt(huh.NewSelect[string]().Title(title).Options(options...).Value(&selected))
		return selected, err
	}
}
