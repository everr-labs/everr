import { addWorkerJob } from "#app/server/worker/jobs.ts";
import { GH_EVENTS_CONFIG } from "./config";
import { COLLECTOR_TASK_IDENTIFIER } from "./identifiers";
import type { WebhookJobData } from "./types";

export async function enqueueWebhookEvent(eventId: string, data: WebhookJobData): Promise<void> {
  await addWorkerJob(COLLECTOR_TASK_IDENTIFIER, data, {
    jobKey: `${COLLECTOR_TASK_IDENTIFIER}:${eventId}`,
    jobKeyMode: "replace",
    maxAttempts: GH_EVENTS_CONFIG.maxAttempts,
  });
}
