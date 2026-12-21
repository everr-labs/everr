import { z } from "zod";
import { TerminalEventError } from "./types";

// Only what the task span and the tenant lookup read. The collector parses the
// full payload itself, so nothing else here needs to hold a particular shape.
const installationSchema = z.object({ id: z.number().int().positive().optional() }).optional();
const repositorySchema = z.object({ full_name: z.string().optional() }).optional();

const workflowRunSchema = z.object({
  action: z.string().optional(),
  installation: installationSchema,
  workflow_run: z
    .object({
      id: z.number().int(),
      run_attempt: z.number().int().optional(),
      name: z.string().nullish(),
    })
    .optional(),
  repository: repositorySchema,
});

const workflowJobSchema = z.object({
  action: z.string().optional(),
  installation: installationSchema,
  workflow_job: z
    .object({
      id: z.number().int(),
      run_id: z.number().int(),
      run_attempt: z.number().int().optional(),
      workflow_name: z.string().nullish(),
    })
    .optional(),
  repository: repositorySchema,
});

type WorkflowRunPayload = z.infer<typeof workflowRunSchema>;
type WorkflowJobPayload = z.infer<typeof workflowJobSchema>;
export type ParsedQueuedWorkflowEvent =
  | { eventType: "workflow_run"; payload: WorkflowRunPayload }
  | { eventType: "workflow_job"; payload: WorkflowJobPayload };

function parseJson<T>(body: Buffer, schema: z.ZodSchema<T>, label: string): T {
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(body.toString("utf8"));
  } catch {
    throw new TerminalEventError(`invalid ${label} JSON payload`);
  }

  const parsed = schema.safeParse(parsedBody);
  if (!parsed.success) {
    throw new TerminalEventError(`invalid ${label} payload shape`);
  }

  return parsed.data;
}

export function parseQueuedWorkflowEvent(
  eventType: string,
  body: Buffer,
): ParsedQueuedWorkflowEvent {
  if (eventType === "workflow_run") {
    return {
      eventType,
      payload: parseJson(body, workflowRunSchema, "workflow_run"),
    };
  }

  if (eventType === "workflow_job") {
    return {
      eventType,
      payload: parseJson(body, workflowJobSchema, "workflow_job"),
    };
  }

  throw new TerminalEventError(`unsupported workflow event type "${eventType}"`);
}

export function installationIdFromQueuedEvent(event: ParsedQueuedWorkflowEvent): number {
  const installationId =
    event.payload.installation?.id && event.payload.installation.id > 0
      ? event.payload.installation.id
      : null;

  if (!installationId) {
    throw new TerminalEventError("missing installation.id");
  }

  return installationId;
}

export function eventAttributesFromQueuedEvent(
  event: ParsedQueuedWorkflowEvent,
): Record<string, string | number> {
  const attributes: Record<string, string | number> = {};

  if (event.payload.action) {
    attributes["github.event.action"] = event.payload.action;
  }
  const repository = event.payload.repository?.full_name;
  if (repository) {
    attributes["github.repository.full_name"] = repository;
  }

  let runId: number | undefined;
  let runName: string | null | undefined;
  let runAttempt: number | undefined;

  if (event.eventType === "workflow_run") {
    const run = event.payload.workflow_run;
    runId = run?.id;
    runName = run?.name;
    runAttempt = run?.run_attempt;
  } else {
    const job = event.payload.workflow_job;
    if (job) {
      attributes["github.workflow_job.id"] = job.id;
      runId = job.run_id;
      runName = job.workflow_name;
      runAttempt = job.run_attempt;
    }
  }

  if (runId !== undefined) {
    attributes["github.workflow_run.id"] = runId;
  }
  if (runName) {
    attributes["github.workflow_run.name"] = runName;
  }
  if (runAttempt) {
    attributes["github.workflow_run.run_attempt"] = runAttempt;
  }

  return attributes;
}
