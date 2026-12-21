DROP TABLE IF EXISTS "workflow_jobs" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "workflow_runs" CASCADE;--> statement-breakpoint
DROP TYPE IF EXISTS "public"."workflow_status";--> statement-breakpoint
-- Status jobs queued before the deploy have no handler any more and would sit in the queue forever.
DO $$
BEGIN
  IF to_regclass('graphile_worker._private_jobs') IS NOT NULL THEN
    DELETE FROM graphile_worker._private_jobs
    WHERE task_id IN (
      SELECT id FROM graphile_worker._private_tasks WHERE identifier = 'github-events/status'
    );
  END IF;
END $$;
