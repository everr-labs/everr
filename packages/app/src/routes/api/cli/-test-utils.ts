type RouteLike = {
  options: unknown;
};

type HandlerMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * Extracts a typed route handler from a TanStack Start route's options.
 * Throws with a descriptive error if the handler is not registered.
 */
export function getRouteHandler<T>(route: RouteLike, method: HandlerMethod, label?: string): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- route.options is typed unknown; extracting the caller-supplied handler type T from a TanStack route's runtime shape needs an assertion no type guard can express.
  const routeOptions = route.options as unknown as {
    server?: { handlers?: Partial<Record<HandlerMethod, T>> };
  };
  const handler = routeOptions.server?.handlers?.[method];
  if (!handler) {
    throw new Error(`Missing ${method} handler${label ? ` for ${label}` : ""}.`);
  }
  return handler;
}

/** Default organization id used across CLI route tests. */
const CLI_TEST_ORG_ID = "org-42";

/**
 * Builds the minimal `context` object that CLI route handlers expect after
 * CLI authorization has resolved the target organization.
 */
export function cliOrganizationContext(organizationId: string = CLI_TEST_ORG_ID) {
  return {
    organization: { id: organizationId, name: "Test Organization", metadata: null },
  };
}
