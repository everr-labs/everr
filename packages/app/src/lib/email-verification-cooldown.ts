import { useSyncExternalStore } from "react";
import { z } from "zod";
import { emailVerificationCooldownSeconds } from "#app/common/email-verification.ts";

const storageKey = "everr.email-verification.cooldowns";
const cooldownSchema = z.record(z.string(), z.number());

function readCooldowns(): Record<string, number> {
  try {
    const stored = window.sessionStorage.getItem(storageKey);
    if (stored) {
      const parsed = cooldownSchema.safeParse(JSON.parse(stored));
      if (parsed.success) return parsed.data;
    }
  } catch {
    // The server still enforces the cooldown when browser storage is unavailable.
  }
  return {};
}

export function startEmailVerificationCooldown(email: string) {
  const now = Date.now();
  const active = Object.entries(readCooldowns()).filter(([, expiresAt]) => expiresAt > now);
  const cooldowns = Object.fromEntries(active);
  cooldowns[email.trim().toLowerCase()] = now + emailVerificationCooldownSeconds * 1_000;
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify(cooldowns));
  } catch {
    // Storage is only used for the countdown shown in this tab.
  }
}

export function getEmailVerificationCooldown(email: string) {
  if (!email) return 0;
  const expiresAt = readCooldowns()[email.trim().toLowerCase()] ?? 0;
  return Math.max(0, Math.ceil((expiresAt - Date.now()) / 1_000));
}

function subscribe(onChange: () => void) {
  const interval = window.setInterval(onChange, 1_000);
  return () => window.clearInterval(interval);
}

const skipSubscription = () => () => {};

export function useEmailVerificationCooldown(email: string) {
  return useSyncExternalStore(
    email ? subscribe : skipSubscription,
    () => getEmailVerificationCooldown(email),
    () => 0,
  );
}

export function verificationEmailButtonLabel(seconds: number) {
  if (!seconds) return "Send verification email";
  return `Send again in ${seconds} ${seconds === 1 ? "second" : "seconds"}`;
}
