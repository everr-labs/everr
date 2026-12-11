import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  memberships: [] as { organizationId: string }[],
  invitations: [] as { id: string }[],
  checkoutIntents: [] as { id: string }[],
  emailVerified: true,
  lock: Promise.resolve(),
  updateSession: vi.fn(),
}));

vi.mock("@everr/app/db/client", async () => {
  const { member, user } = await import("@everr/app/db/schema");
  const { proOrganizationCheckout } = await import("./db/schema");
  return {
    db: {
      update: () => ({
        set: (data: unknown) => ({
          where: () => ({ returning: async () => state.updateSession(data) }),
        }),
      }),
      transaction: async (run: (tx: unknown) => Promise<unknown>) => {
        let release: (() => void) | undefined;
        const tx = {
          execute: async () => {
            const previous = state.lock;
            state.lock = new Promise<void>((resolve) => {
              release = resolve;
            });
            await previous;
          },
          select: () => ({
            from: (table: unknown) => ({
              where: () => ({
                limit: async () => {
                  if (table === member) return [...state.memberships];
                  if (table === proOrganizationCheckout) return [...state.checkoutIntents];
                  if (table === user)
                    return [
                      {
                        name: "Jane",
                        email: "jane@example.com",
                        emailVerified: state.emailVerified,
                      },
                    ];
                  return [...state.invitations];
                },
              }),
            }),
          }),
        };
        try {
          return await run(tx);
        } finally {
          release?.();
        }
      },
    },
  };
});

import {
  createAutomaticOrganizationSessionHook,
  ensureAutomaticOrganization,
} from "./auto-org.server";

beforeEach(() => {
  state.memberships = [];
  state.invitations = [];
  state.checkoutIntents = [];
  state.emailVerified = true;
  state.lock = Promise.resolve();
  state.updateSession.mockReset().mockResolvedValue([{ id: "session" }]);
});

describe("automatic organization creation", () => {
  it("leaves an unverified session without creating or selecting an organization", async () => {
    state.emailVerified = false;
    const create = vi.fn().mockResolvedValue({ id: "org-1" });
    const session = { id: "legacy", userId: "user-1", activeOrganizationId: null };
    const hook = createAutomaticOrganizationSessionHook(create);

    await hook(session);

    expect(create).not.toHaveBeenCalled();
    expect(state.updateSession).not.toHaveBeenCalled();
    expect(session.activeOrganizationId).toBeNull();
  });

  it("preserves the organization chooser if several memberships appeared", async () => {
    state.memberships = [{ organizationId: "org-1" }, { organizationId: "org-2" }];
    const create = vi.fn();
    expect(await ensureAutomaticOrganization("user-1", create)).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("leaves new organizations to a pending checkout while preserving existing memberships", async () => {
    state.checkoutIntents = [{ id: "reserved-org" }];
    const create = vi.fn();
    expect(await ensureAutomaticOrganization("user-1", create)).toBeNull();
    state.memberships = [{ organizationId: "existing-org" }];
    expect(await ensureAutomaticOrganization("user-1", create)).toBe("existing-org");
    expect(create).not.toHaveBeenCalled();
  });

  it("releases the lock when creation fails so a later sign-in can retry", async () => {
    await expect(
      ensureAutomaticOrganization("user-1", async () => {
        throw new Error("creation failed");
      }),
    ).rejects.toThrow("creation failed");
    expect(
      await ensureAutomaticOrganization("user-1", async () => ({
        id: "org-1",
      })),
    ).toBe("org-1");
  });
});

it("records creation only for the session that actually creates an organization", async () => {
  const onCreated = vi.fn().mockResolvedValue(undefined);
  const create = vi.fn(async () => {
    state.memberships.push({ organizationId: "new" });
    return { id: "new" };
  });
  const hook = createAutomaticOrganizationSessionHook(create, undefined, onCreated);
  const first = {
    id: "first",
    userId: "user",
    activeOrganizationId: null as string | null,
  };
  const second = {
    id: "second",
    userId: "user",
    activeOrganizationId: null as string | null,
  };
  await Promise.all([hook(first), hook(second)]);
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ userId: "user" }));
  expect(state.memberships).toHaveLength(1);
  expect(first.activeOrganizationId).toBe("new");
  expect(second.activeOrganizationId).toBe("new");
  expect(onCreated).toHaveBeenCalledExactlyOnceWith(
    { id: "first", activeOrganizationId: "new" },
    null,
  );
});
it("does not record creation for an invited signup", async () => {
  state.invitations = [{ id: "invitation" }];
  const onCreated = vi.fn();
  const create = vi.fn();
  await createAutomaticOrganizationSessionHook(
    create,
    undefined,
    onCreated,
  )({ id: "invited", userId: "user" });
  expect(create).not.toHaveBeenCalled();
  expect(onCreated).not.toHaveBeenCalled();
  expect(state.updateSession).not.toHaveBeenCalled();
});
