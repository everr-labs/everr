import { createEnv } from "@t3-oss/env-core";
import * as z from "zod";

export const env = createEnv({
  server: {
    NODE_ENV: z.enum(["development", "production", "test"]),
    // Newsletter sign-up: the form stays disabled until all four are set.
    BREVO_API_KEY: z.string().trim().min(1).optional(),
    BREVO_NEWSLETTER_LIST_ID: z.coerce.number().int().positive().optional(),
    BREVO_NEWSLETTER_DOI_TEMPLATE_ID: z.coerce.number().int().positive().optional(),
    BREVO_NEWSLETTER_REDIRECT_URL: z.url().optional(),
    // Server telemetry goes here; OTEL_EXPORTER_OTLP_HEADERS carries the key.
    OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
  },

  clientPrefix: "VITE_",

  client: {
    VITE_POSTHOG_PROJECT_TOKEN: z.string(),
    VITE_POSTHOG_HOST: z.string().default("https://eu.i.posthog.com"),
    VITE_EVERR_PUBLIC_INGEST_KEY: z.string().optional(),
    VITE_EVERR_INGEST_ENDPOINT: z.string().optional(),
    VITE_COMMIT_SHA: z.string().optional(),
  },

  runtimeEnv: {
    NODE_ENV: process.env.NODE_ENV,
    BREVO_API_KEY: process.env.BREVO_API_KEY,
    BREVO_NEWSLETTER_LIST_ID: process.env.BREVO_NEWSLETTER_LIST_ID,
    BREVO_NEWSLETTER_DOI_TEMPLATE_ID: process.env.BREVO_NEWSLETTER_DOI_TEMPLATE_ID,
    BREVO_NEWSLETTER_REDIRECT_URL: process.env.BREVO_NEWSLETTER_REDIRECT_URL,
    OTEL_EXPORTER_OTLP_ENDPOINT: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
    VITE_POSTHOG_PROJECT_TOKEN: import.meta.env.VITE_POSTHOG_PROJECT_TOKEN,
    VITE_POSTHOG_HOST: import.meta.env.VITE_POSTHOG_HOST,
    VITE_EVERR_PUBLIC_INGEST_KEY: import.meta.env.VITE_EVERR_PUBLIC_INGEST_KEY,
    VITE_EVERR_INGEST_ENDPOINT: import.meta.env.VITE_EVERR_INGEST_ENDPOINT,
    VITE_COMMIT_SHA: import.meta.env.VITE_COMMIT_SHA,
  },

  emptyStringAsUndefined: true,
});
