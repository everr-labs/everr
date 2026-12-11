package e2e

import (
	"strings"
	"testing"
)

func assertContains(t *testing.T, got string, wants ...string) {
	t.Helper()
	for _, want := range wants {
		if !strings.Contains(got, want) {
			t.Errorf("output does not contain %q:\n%s", want, got)
		}
	}
}

func assertNotContains(t *testing.T, got string, unwanted ...string) {
	t.Helper()
	for _, s := range unwanted {
		if strings.Contains(got, s) {
			t.Errorf("output contains %q:\n%s", s, got)
		}
	}
}

func TestRootHelpListsMainCommands(t *testing.T) {
	out := NewEnv(t).Run("--help").Success(t).Stdout
	assertContains(t, out,
		"Query telemetry and manage resources as code in Everr",
		"Usage: everr <COMMAND>",
		"cloud", "local", "wrap", "skills", "upgrade", "apply", "resources",
		"Authenticate with and query a remote Everr installation",
		"Run and query the local telemetry Collector",
		"Reconcile a directory of as-code resources",
	)
}

func TestVersionNamesBuildType(t *testing.T) {
	out := NewEnv(t).Run("--version").Success(t).Stdout
	assertContains(t, out, "everr", "debug build")
}

func TestRemovedCommandsAreRejected(t *testing.T) {
	env := NewEnv(t)
	for _, args := range [][]string{
		{"cloud", "logs", "--help"}, {"ci"}, {"ci", "status"}, {"setup-assistant"},
		{"ai-instructions"}, {"wait-pipeline"}, {"status"}, {"grep"}, {"watch"},
		{"runs"}, {"show"}, {"logs"}, {"telemetry"}, {"test-history"},
		{"slowest-tests"}, {"slowest-jobs"}, {"workflows"}, {"setup"}, {"init"},
		{"query"}, {"login"}, {"logout"}, {"whoami"}, {"install"}, {"profiles"}, {"completion"},
		{"local", "ai-instructions"},
	} {
		res := env.Run(args...).Failure(t, 2)
		assertContains(t, res.Stderr, "unrecognized subcommand")
	}
}

func TestHelpSubcommandWorksAtEveryLevel(t *testing.T) {
	env := NewEnv(t)
	assertContains(t, env.Run("help").Success(t).Stdout, "Usage: everr <COMMAND>")
	want := env.Run("skills", "install", "--help").Success(t).Stdout
	for _, args := range [][]string{{"help", "skills", "install"}, {"skills", "help", "install"}} {
		if got := env.Run(args...).Success(t).Stdout; got != want {
			t.Errorf("everr %s printed\n%s\nwant the --help output\n%s", strings.Join(args, " "), got, want)
		}
	}
	res := env.Run("skills", "help", "nope").Failure(t, 2)
	assertContains(t, res.Stderr, "unrecognized subcommand 'nope'")
}

func TestInvalidFlagValueListsTheAcceptedValues(t *testing.T) {
	res := NewEnv(t).Run("skills", "install", "--agent", "bogus").Failure(t, 2)
	want := "error: invalid value 'bogus' for '--agent <AGENT>'\n  [possible values: all, codex, claude-code, cursor]\n\nFor more information, try '--help'.\n"
	if res.Stderr != want {
		t.Fatalf("stderr = %q", res.Stderr)
	}
}

func TestUnexpectedArgumentsAreUsageErrors(t *testing.T) {
	env := NewEnv(t)
	for _, args := range [][]string{{"local", "ui", "x"}, {"uninstall", "x"}, {"cloud", "status", "x"}} {
		res := env.Run(args...).Failure(t, 2)
		assertContains(t, res.Stderr, "error: unexpected argument 'x' found")
	}
}

func TestSubcommandVersionFlagKeepsItsOwnHelp(t *testing.T) {
	out := NewEnv(t).Run("sourcemaps", "upload", "--help").Success(t).Stdout
	assertContains(t, out, "--version <VERSION>  Service version, the same as the WebSDK serviceVersion")
	assertNotContains(t, out, "Print version")
	assertContains(t, NewEnv(t).Run("--help").Success(t).Stdout, "-V, --version  Print version")
}

func TestHelpDescribesItself(t *testing.T) {
	out := NewEnv(t).Run("help", "help").Success(t).Stdout
	assertContains(t, out, "Usage: everr help [COMMAND]...", "[COMMAND]...  Print help for the subcommand(s)")
}

func TestInvalidPositionalValueListsTheAcceptedValues(t *testing.T) {
	res := NewEnv(t).Run("resources", "show", "nope", "x").Failure(t, 2)
	want := "error: invalid value 'nope' for '<KIND>'\n  [possible values: dashboard, runbook, alert]\n\nFor more information, try '--help'.\n"
	if res.Stderr != want {
		t.Fatalf("stderr = %q", res.Stderr)
	}
}
