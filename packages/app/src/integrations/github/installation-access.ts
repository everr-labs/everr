import { z } from "zod";
import { authEnv } from "#app/env/auth.ts";
import type { GithubConfiguration } from "./configuration";

const requestTimeoutMs = 10_000;
// GitHub reports a refused code or wrong credentials as a 200 with an `error`.
const tokenSchema = z.union([
  z.object({ access_token: z.string().min(1) }),
  z.object({ error: z.string() }),
]);
const repositoriesSchema = z.object({ total_count: z.number() });

export function githubOAuthCredentials(configuration: GithubConfiguration) {
  const clientId = configuration.GITHUB_APP_CLIENT_ID?.trim();
  const clientSecret = configuration.GITHUB_APP_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

// The redirect_uri must be registered on the App. Without one, GitHub would use
// the first registered, so reordering them would break the flow.
export function githubAuthorizeURL(clientId: string, state: string): string {
  const search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: new URL("/api/github/install/callback", authEnv.BETTER_AUTH_URL).toString(),
    state,
  });
  return `https://github.com/login/oauth/authorize?${search}`;
}

export async function canAccessInstallation(
  credentials: { clientId: string; clientSecret: string },
  code: string,
  installationId: number,
): Promise<boolean> {
  const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json" },
    body: new URLSearchParams({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      code,
    }),
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
  if (!tokenResponse.ok) {
    throw new Error(`GitHub token exchange failed with status ${tokenResponse.status}`);
  }
  const token = tokenSchema.parse(await tokenResponse.json());
  if ("error" in token) throw new Error(`GitHub token exchange failed: ${token.error}`);

  const response = await fetch(
    `https://api.github.com/user/installations/${installationId}/repositories?per_page=1`,
    {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token.access_token}`,
        "User-Agent": "everr",
      },
      signal: AbortSignal.timeout(requestTimeoutMs),
    },
  );
  // GitHub also answers 403 when rate limited, which says nothing about access.
  const rateLimited =
    response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after");
  if ((response.status === 403 && !rateLimited) || response.status === 404) return false;
  if (!response.ok) {
    throw new Error(`GitHub installation lookup failed with status ${response.status}`);
  }
  // An empty list proves nothing about the user's access, so it does not count.
  return repositoriesSchema.parse(await response.json()).total_count > 0;
}
