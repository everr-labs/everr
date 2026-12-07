import type { ApplicationAnalytics } from "#app/composition/analytics.ts";

// Self-hosted installations send no browser analytics, so there is no consent to ask for.
export const analytics: ApplicationAnalytics = {};
