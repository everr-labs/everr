// Package cmdutil holds what command definitions share: positional and flag
// helpers, clap-style help, and the errors that set the exit code.
package cmdutil

import (
	"errors"
	"fmt"

	"github.com/spf13/cobra"
)

// ExitError ends the command with Code. Main prints Message, when set, as is;
// otherwise nothing, because the command already reported the outcome.
type ExitError struct {
	Code    int
	Message string
	// Wrapped marks the exit code of a command run by `everr wrap`, which
	// says nothing about whether the CLI itself failed.
	Wrapped bool
}

func (e *ExitError) Error() string { return fmt.Sprintf("exit status %d", e.Code) }

// Exit ends the command with code without printing anything further.
func Exit(code int) error { return &ExitError{Code: code} }

// ExitWithMessage ends the command with code after Main prints msg to stderr
// exactly as given, without an "Error:" prefix.
func ExitWithMessage(code int, msg string) error { return &ExitError{Code: code, Message: msg} }

// UsageError is a command-line parsing error. It exits with status 2 and
// prints the command's usage, like clap. clap left the usage out of
// invalid-value errors, which HideUsage mirrors.
type UsageError struct {
	Cmd       *cobra.Command
	Msg       string
	HideUsage bool
}

func (e *UsageError) Error() string { return e.Msg }

// UsageErrorf reports invalid arguments for cmd.
func UsageErrorf(cmd *cobra.Command, format string, args ...any) error {
	return &UsageError{Cmd: cmd, Msg: fmt.Sprintf(format, args...)}
}

// ExitCode returns the process exit code for err.
func ExitCode(err error) int {
	if err == nil {
		return 0
	}
	if exit, ok := errors.AsType[*ExitError](err); ok {
		return exit.Code
	}
	if _, ok := errors.AsType[*UsageError](err); ok {
		return 2
	}
	return 1
}
