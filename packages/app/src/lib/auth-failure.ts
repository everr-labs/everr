import { ORGANIZATION_CHANGED } from "#app/lib/expected-organization.ts";

export const EMAIL_VERIFICATION_REQUIRED = "Verify your email address to continue.";

/** An auth failure that carries the HTTP status a route should answer with. */
export class AuthError extends Error {
  constructor(
    message: string,
    readonly status: 401 | 403 | 409,
  ) {
    super(message);
  }
}

// Server function errors reach the browser as plain `Error`s, so the message
// is what survives.
const AUTH_FAILURES = new Set([
  "Unauthenticated",
  EMAIL_VERIFICATION_REQUIRED,
  "No active organization",
  "Not a member of the active organization",
  "Organization suspended",
  "Not authorized",
  ORGANIZATION_CHANGED,
]);

// The session ended, or the user left the organization: what they stored in
// this browser must go.
const ENDED = new Set(["Unauthenticated", "Not a member of the active organization"]);

export function isSessionEnd(error: unknown) {
  return error instanceof Error && ENDED.has(error.message);
}

/**
 * The session ended, or the user's organization, role or subscription changed
 * since the page loaded. Retrying cannot fix any of them; reading access again can.
 */
export function isAuthFailure(error: unknown) {
  return error instanceof Error && AUTH_FAILURES.has(error.message);
}
