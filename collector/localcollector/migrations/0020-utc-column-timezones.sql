-- Without an explicit time zone, date partitions follow the server's local
-- date. Queries pinned to UTC need UTC columns to prune partitions correctly.
-- This metadata-only change is safe to repeat and does not rewrite data.
-- Rows already written on a non-UTC server stay in their local-date partitions.

ALTER TABLE otel.otel_traces
  MODIFY COLUMN `Timestamp` DateTime64(9, 'UTC'),
  MODIFY COLUMN `Events.Timestamp` Array(DateTime64(9, 'UTC'));

ALTER TABLE otel.otel_logs
  MODIFY COLUMN `Timestamp` DateTime64(9, 'UTC');

ALTER TABLE otel.otel_metrics_gauge
  MODIFY COLUMN `StartTimeUnix` DateTime('UTC'),
  MODIFY COLUMN `TimeUnix` DateTime('UTC'),
  MODIFY COLUMN `Exemplars.TimeUnix` Array(DateTime('UTC'));

ALTER TABLE otel.otel_metrics_sum
  MODIFY COLUMN `StartTimeUnix` DateTime('UTC'),
  MODIFY COLUMN `TimeUnix` DateTime('UTC'),
  MODIFY COLUMN `Exemplars.TimeUnix` Array(DateTime('UTC'));

ALTER TABLE otel.otel_metrics_histogram
  MODIFY COLUMN `StartTimeUnix` DateTime('UTC'),
  MODIFY COLUMN `TimeUnix` DateTime('UTC'),
  MODIFY COLUMN `Exemplars.TimeUnix` Array(DateTime('UTC'));

ALTER TABLE otel.otel_metrics_exponential_histogram
  MODIFY COLUMN `StartTimeUnix` DateTime('UTC'),
  MODIFY COLUMN `TimeUnix` DateTime('UTC'),
  MODIFY COLUMN `Exemplars.TimeUnix` Array(DateTime('UTC'));

ALTER TABLE otel.otel_metrics_summary
  MODIFY COLUMN `StartTimeUnix` DateTime('UTC'),
  MODIFY COLUMN `TimeUnix` DateTime('UTC');

ALTER TABLE otel.otel_profiles
  MODIFY COLUMN `Timestamp` DateTime64(9, 'UTC');

ALTER TABLE app.traces
  MODIFY COLUMN `Timestamp` DateTime64(9, 'UTC') CODEC(Delta(8), ZSTD(1)),
  MODIFY COLUMN `Events.Timestamp` Array(DateTime64(9, 'UTC')) CODEC(ZSTD(1));

ALTER TABLE app.logs
  MODIFY COLUMN `Timestamp` DateTime64(9, 'UTC') CODEC(Delta(8), ZSTD(1));

ALTER TABLE app.metrics_gauge
  MODIFY COLUMN `StartTimeUnix` DateTime('UTC') CODEC(Delta(4), ZSTD(1)),
  MODIFY COLUMN `TimeUnix` DateTime('UTC') CODEC(Delta(4), ZSTD(1)),
  MODIFY COLUMN `Exemplars.TimeUnix` Array(DateTime('UTC')) CODEC(ZSTD(1));

ALTER TABLE app.metrics_sum
  MODIFY COLUMN `StartTimeUnix` DateTime('UTC') CODEC(Delta(4), ZSTD(1)),
  MODIFY COLUMN `TimeUnix` DateTime('UTC') CODEC(Delta(4), ZSTD(1)),
  MODIFY COLUMN `Exemplars.TimeUnix` Array(DateTime('UTC')) CODEC(ZSTD(1));

ALTER TABLE app.metrics_histogram
  MODIFY COLUMN `StartTimeUnix` DateTime('UTC') CODEC(Delta(4), ZSTD(1)),
  MODIFY COLUMN `TimeUnix` DateTime('UTC') CODEC(Delta(4), ZSTD(1)),
  MODIFY COLUMN `Exemplars.TimeUnix` Array(DateTime('UTC')) CODEC(ZSTD(1));

ALTER TABLE app.metrics_exponential_histogram
  MODIFY COLUMN `StartTimeUnix` DateTime('UTC') CODEC(Delta(4), ZSTD(1)),
  MODIFY COLUMN `TimeUnix` DateTime('UTC') CODEC(Delta(4), ZSTD(1)),
  MODIFY COLUMN `Exemplars.TimeUnix` Array(DateTime('UTC')) CODEC(ZSTD(1));

ALTER TABLE app.metrics_summary
  MODIFY COLUMN `StartTimeUnix` DateTime('UTC') CODEC(Delta(4), ZSTD(1)),
  MODIFY COLUMN `TimeUnix` DateTime('UTC') CODEC(Delta(4), ZSTD(1));

ALTER TABLE app.profiles
  MODIFY COLUMN `Timestamp` DateTime64(9, 'UTC') CODEC(Delta(8), ZSTD(1));

ALTER TABLE app.traces_trace_id_ts
  MODIFY COLUMN `Start` DateTime('UTC') CODEC(Delta(4), ZSTD(1)),
  MODIFY COLUMN `End` DateTime('UTC') CODEC(Delta(4), ZSTD(1));

ALTER TABLE app.alert_events
  MODIFY COLUMN `evaluation_scheduled_at` DateTime64(3, 'UTC') DEFAULT toDateTime64(0, 3, 'UTC') CODEC(Delta, ZSTD(1)),
  MODIFY COLUMN `event_time` DateTime64(3, 'UTC') DEFAULT now64(3, 'UTC') CODEC(Delta, ZSTD(1));

ALTER TABLE app.recordings
  MODIFY COLUMN `Timestamp` DateTime64(9, 'UTC') CODEC(Delta(8), ZSTD(1));
