import { createHmac, timingSafeEqual } from "node:crypto";
import { requireGithubConfiguration } from "#app/integrations/github/configuration.ts";

type InstallStatePayload = {
  exp: number;
  organizationId: string;
  userId: string;
  // Set once GitHub has reported the installation, for the sign-in that follows.
  installationId?: number;
};

const stateTTLSeconds = 10 * 60;

function sign(input: string): string {
  return createHmac("sha256", requireGithubConfiguration().GITHUB_APP_STATE_SECRET)
    .update(input)
    .digest("base64url");
}

export function createInstallState(input: {
  organizationId: string;
  userId: string;
  installationId?: number;
  now?: number;
}): string {
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const payload: InstallStatePayload = {
    organizationId: input.organizationId,
    userId: input.userId,
    installationId: input.installationId,
    exp: now + stateTTLSeconds,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = sign(encodedPayload);
  return `${encodedPayload}.${signature}`;
}

export function parseInstallState(
  state: string,
  now = Math.floor(Date.now() / 1000),
): InstallStatePayload {
  const [encodedPayload, signature] = state.split(".");
  if (!encodedPayload || !signature) {
    throw new Error("Invalid state format.");
  }

  const expectedSignature = sign(encodedPayload);
  const a = Buffer.from(signature, "utf8");
  const b = Buffer.from(expectedSignature, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new Error("Invalid state signature.");
  }

  let payload: InstallStatePayload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    throw new Error("Invalid state payload.");
  }

  if (!payload.organizationId || !payload.userId || typeof payload.exp !== "number") {
    throw new Error("Invalid state payload.");
  }

  if (payload.exp < now) {
    throw new Error("State has expired.");
  }

  return payload;
}
