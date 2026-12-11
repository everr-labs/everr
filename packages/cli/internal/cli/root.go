// Package cli assembles the command tree and runs it.
package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/spf13/cobra"

	"github.com/everr-labs/everr/packages/cli/internal/apply"
	"github.com/everr-labs/everr/packages/cli/internal/build"
	"github.com/everr-labs/everr/packages/cli/internal/cloud"
	"github.com/everr-labs/everr/packages/cli/internal/cmdutil"
	"github.com/everr-labs/everr/packages/cli/internal/commandtelemetry"
	"github.com/everr-labs/everr/packages/cli/internal/local"
	"github.com/everr-labs/everr/packages/cli/internal/resources"
	"github.com/everr-labs/everr/packages/cli/internal/skills"
	"github.com/everr-labs/everr/packages/cli/internal/sourcemaps"
	"github.com/everr-labs/everr/packages/cli/internal/uninstall"
	"github.com/everr-labs/everr/packages/cli/internal/updatenotice"
	"github.com/everr-labs/everr/packages/cli/internal/upgrade"
	"github.com/everr-labs/everr/packages/cli/internal/wrap"
)

func init() {
	cobra.EnableCommandSorting = false
}

func NewRoot(lifetime *local.Lifetime) *cobra.Command {
	root := &cobra.Command{
		Use:           cmdutil.RootName,
		Short:         "Query telemetry and manage resources as code in Everr",
		Version:       build.VersionOutput(),
		SilenceErrors: true,
		SilenceUsage:  true,
	}
	root.Flags().BoolP("version", "V", false, "Print version")
	root.SetVersionTemplate(cmdutil.RootName + " {{.Version}}\n")
	root.CompletionOptions.DisableDefaultCmd = true
	root.AddCommand(
		uninstall.NewCommand(),
		upgrade.NewCommand(),
		cloud.NewCommand(),
		local.NewCommand(lifetime),
		wrap.NewCommand(),
		skills.NewCommand(),
		apply.NewCommand(),
		resources.NewCommand(),
		sourcemaps.NewCommand(),
	)
	configureTree(root)
	return root
}

// configureTree applies clap-compatible behavior to every command: clap-style
// help, usage errors with exit status 2, and parent commands that require a
// subcommand.
func configureTree(cmd *cobra.Command) {
	cmd.SetHelpFunc(func(c *cobra.Command, _ []string) {
		cmdutil.RenderHelp(c.OutOrStdout(), c)
	})
	cmd.SetFlagErrorFunc(func(c *cobra.Command, err error) error {
		if invalid, ok := cmdutil.InvalidFlagValue(c, err); ok {
			return invalid
		}
		return cmdutil.UsageErrorf(c, "%s", clapFlagError(err))
	})
	cmd.SilenceErrors, cmd.SilenceUsage = true, true
	// clap listed flags in declaration order.
	cmd.Flags().SortFlags = false
	// cobra lets a leaf command take any arguments unless it declares them.
	if !cmd.HasSubCommands() && cmd.Args == nil {
		cmdutil.Positionals(cmd)
	}
	if cmd.HasSubCommands() {
		if cmd.RunE == nil && cmd.Run == nil {
			cmd.Args = func(c *cobra.Command, args []string) error {
				if len(args) > 0 {
					return cmdutil.UsageErrorf(c, "unrecognized subcommand '%s'", args[0])
				}
				return nil
			}
			cmd.RunE = func(c *cobra.Command, _ []string) error {
				cmdutil.RenderHelp(c.ErrOrStderr(), c)
				return cmdutil.Exit(2)
			}
			markHelp(cmd)
		}
		// clap gave every command group a `help` subcommand. cobra only adds
		// one to the root, and only once Execute runs, after Main has already
		// resolved the command.
		help := newHelpCommand(cmd)
		if cmd.HasParent() {
			cmd.AddCommand(help)
		} else {
			cmd.SetHelpCommand(help)
			cmd.InitDefaultHelpCmd()
		}
		for _, sub := range cmd.Commands() {
			configureTree(sub)
		}
	}
}

const helpAnnotation = "everr_help"

func newHelpCommand(parent *cobra.Command) *cobra.Command {
	help := &cobra.Command{
		Use:   "help",
		Short: "Print this message or the help of the given subcommand(s)",
		RunE: func(c *cobra.Command, args []string) error {
			target := parent
			for _, name := range args {
				next := findSubcommand(target, name)
				if next == nil {
					return cmdutil.UsageErrorf(target, "unrecognized subcommand '%s'", name)
				}
				target = next
			}
			cmdutil.RenderHelp(c.OutOrStdout(), target)
			return nil
		},
	}
	cmdutil.Positionals(help, cmdutil.Arg{Name: "COMMAND", Help: "Print help for the subcommand(s)", Optional: true, Variadic: true})
	markHelp(help)
	return help
}

func markHelp(cmd *cobra.Command) {
	if cmd.Annotations == nil {
		cmd.Annotations = map[string]string{}
	}
	cmd.Annotations[helpAnnotation] = "true"
}

// isHelp reports whether cmd only prints help: a `help` subcommand or a
// command group run without a subcommand. Like `--help`, it records no
// command telemetry.
func isHelp(cmd *cobra.Command) bool {
	return cmd.Annotations[helpAnnotation] != ""
}

func findSubcommand(cmd *cobra.Command, name string) *cobra.Command {
	for _, sub := range cmd.Commands() {
		if sub.Name() == name || sub.HasAlias(name) {
			return sub
		}
	}
	return nil
}

// Main runs the CLI with argv (without the program name) and returns the
// process exit code.
func Main(argv []string) int {
	stopCapture, captured, err := local.StartLogCapture()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		return local.ExitCode(err, 1)
	}
	lifetime := &local.Lifetime{}
	root := NewRoot(lifetime)
	shutdownTelemetry := commandtelemetry.Init()

	if target, rest, findErr := root.Find(argv); findErr == nil {
		argv = cmdutil.JoinOptionalValues(target, argv)
		// cobra would print the parent's help for `everr ci nope --help`;
		// clap rejected the unknown subcommand.
		if target.HasSubCommands() {
			for _, arg := range rest {
				if !strings.HasPrefix(arg, "-") {
					err := cmdutil.UsageErrorf(target, "unrecognized subcommand '%s'", arg)
					printError(os.Stderr, err)
					stopCapture()
					return cmdutil.ExitCode(err)
				}
			}
		}
	}
	root.SetArgs(argv)

	finish := func(error) {}
	finishUpdateNotice := func() {}
	root.PersistentPreRunE = func(cmd *cobra.Command, _ []string) error {
		if isHelp(cmd) {
			return nil
		}
		ctx, done := commandtelemetry.Start(cmd.Context(), cmd, append([]string{cmdutil.RootName}, argv...))
		finish = done
		cmd.SetContext(ctx)
		if showsUpdateNotice(cmd) {
			finishUpdateNotice = updatenotice.Start(ctx, cmd.ErrOrStderr())
		}
		return nil
	}

	_, err = root.ExecuteContextC(context.Background())
	finish(err)
	finishUpdateNotice()
	shutdownTelemetry()

	if captured && err != nil {
		printError(os.Stderr, err)
	}
	stopCapture()
	lifetime.Release()

	printError(os.Stderr, err)
	return local.ExitCode(err, cmdutil.ExitCode(err))
}

// showsUpdateNotice reports whether cmd prints the update notice. It goes to
// stderr, so it never corrupts machine output on stdout. `upgrade` already
// acts on it, `wrap` would mix it into the wrapped command's stderr, and
// suggesting an upgrade after `uninstall` contradicts it.
func showsUpdateNotice(cmd *cobra.Command) bool {
	// The detached `local start` supervisor's stderr goes to its log, and
	// the parent that started it already showed the notice.
	if !updatenotice.Enabled() || local.IsBackgroundInstance() {
		return false
	}
	top := cmd
	for top.HasParent() && top.Parent() != cmd.Root() {
		top = top.Parent()
	}
	switch top.Name() {
	case "upgrade", "wrap", "uninstall":
		return false
	}
	return true
}

func printError(w io.Writer, err error) {
	if err == nil {
		return
	}
	if usage, ok := errors.AsType[*cmdutil.UsageError](err); ok {
		if usage.HideUsage {
			fmt.Fprintf(w, "error: %s\n\nFor more information, try '--help'.\n", usage.Msg)
			return
		}
		fmt.Fprintf(w, "error: %s\n\nUsage: %s\n\nFor more information, try '--help'.\n", usage.Msg, cmdutil.UsageLine(usage.Cmd))
		return
	}
	if exit, ok := errors.AsType[*cmdutil.ExitError](err); ok {
		if exit.Message != "" {
			fmt.Fprintln(w, exit.Message)
		}
		return
	}
	fmt.Fprintf(w, "Error: %v\n", err)
}

// clapFlagError rewords pflag's unknown-flag errors the way clap reported
// them, which scripts and docs may match on.
func clapFlagError(err error) string {
	msg := err.Error()
	if flag, ok := strings.CutPrefix(msg, "unknown flag: "); ok {
		return fmt.Sprintf("unexpected argument '%s' found", flag)
	}
	if rest, ok := strings.CutPrefix(msg, "unknown shorthand flag: "); ok {
		if _, flag, found := strings.Cut(rest, " in "); found {
			return fmt.Sprintf("unexpected argument '%s' found", flag)
		}
	}
	return msg
}
