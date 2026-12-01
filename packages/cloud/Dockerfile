FROM node:24.22.1-trixie-slim@sha256:43b9ba1142b8dcf33fa8f922ca1be85714adc444e0586c7cf7726daaeabc1bea AS base
RUN corepack enable
WORKDIR /app

# Stage 1: install dependencies
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/app/package.json ./packages/app/
COPY packages/cloud/package.json ./packages/cloud/
COPY packages/otel-errors/package.json ./packages/otel-errors/
COPY packages/otel-profiler/package.json ./packages/otel-profiler/
COPY packages/otel-web/package.json ./packages/otel-web/
COPY packages/tanstack-start-otel/package.json ./packages/tanstack-start-otel/
COPY packages/datemath/package.json ./packages/datemath/
COPY packages/ui/package.json ./packages/ui/
COPY packages/telemetry-explorer/package.json ./packages/telemetry-explorer/
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --filter @everr/app-cloud... --frozen-lockfile --ignore-scripts

# Stage 2: build
FROM deps AS build
# Public (origin-bound, ingest-only) browser key baked into the client bundle by
# Vite at build time. Optional: when unset, browser error tracking stays off.
ARG VITE_EVERR_PUBLIC_INGEST_KEY
ENV VITE_EVERR_PUBLIC_INGEST_KEY=$VITE_EVERR_PUBLIC_INGEST_KEY
# The build version, reported as `service.version` by the browser
# bundle (inlined by Vite) and by the server (set in the runner stage).
ARG SERVICE_VERSION
ENV VITE_SERVICE_VERSION=$SERVICE_VERSION
COPY packages/otel-errors ./packages/otel-errors
COPY packages/otel-profiler ./packages/otel-profiler
COPY packages/otel-web ./packages/otel-web
COPY packages/tanstack-start-otel ./packages/tanstack-start-otel
COPY packages/datemath ./packages/datemath
COPY packages/ui ./packages/ui
COPY packages/telemetry-explorer ./packages/telemetry-explorer
COPY packages/app ./packages/app
COPY packages/cloud ./packages/cloud
# The MCP query tool description inlines the telemetry skill's schema at build time.
COPY skills/everr-use-telemetry/rules/schema.md ./skills/everr-use-telemetry/rules/schema.md
# SPA prerender initializes auth and mailer configuration without using them.
# These values exist only during this command; runtime configuration is required.
RUN SKIP_ENV_VALIDATION=true \
    BETTER_AUTH_URL=http://localhost:3000 \
    BETTER_AUTH_SECRET=prerender-only-not-a-runtime-secret \
    pnpm --filter @everr/app-cloud build && \
    test -s packages/cloud/.output/public/_shell.html

# Require both migration histories in the output.
RUN set -eu; \
    for history in \
      packages/app/drizzle:packages/cloud/.output/drizzle \
      packages/cloud/src/drizzle:packages/cloud/.output/drizzle/cloud; do \
      migration_source=${history%:*}; migration_output=${history#*:}; \
      for file in "$migration_source"/*.sql "$migration_source"/meta/_journal.json; do \
        test -s "$migration_output/${file#"$migration_source"/}"; \
      done; \
    done

# The server bundle embeds the ClickHouse migrations, keyed by directory and
# file name (`clickhouse/0003-....sql`). Match that key: SQL comments also
# mention bare file names. Require the shared and Cloud ones, and none of the self-hosted directory's.
RUN set -eu; \
    for file in packages/app/clickhouse/*.sql packages/app/clickhouse/*.seed.ts \
      packages/cloud/clickhouse/*.sql packages/cloud/clickhouse/*.seed.ts; do \
      [ -e "$file" ] || continue; \
      dir=${file%/*}; \
      grep -rqF "${dir##*/}/${file##*/}" packages/cloud/.output/server || { echo "missing ClickHouse migration ${file}" >&2; exit 1; }; \
    done; \
    for file in packages/app/clickhouse/self-hosted/*.sql; do \
      [ -e "$file" ] || continue; \
      ! grep -rqF "clickhouse/self-hosted/${file##*/}" packages/cloud/.output/server || { echo "self-hosted ClickHouse migration ${file} in the Cloud image" >&2; exit 1; }; \
    done

# Stage 3: production
# Node 24.22.1, keep in sync with the builder and .node-version.
FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:cb606325b7ec4af55462cb0b424a53b452a5b4a894ffe841fcf1048d216fb9f8 AS runner
# The output keeps its place in the repository layout so its source maps,
# relative to the build tree, resolve to /app/packages/<package>/src. Profiles
# then name files relative to the repository root, the way source links do.
WORKDIR /app/packages/cloud
ENV NODE_ENV=production
ENV EVERR_PROFILER_SOURCE_ROOT=/app
# Become the vcs.* resource attributes that profile frames link to source with.
ARG VCS_REPOSITORY_URL_FULL
ARG VCS_REF_HEAD_REVISION
ENV VCS_REPOSITORY_URL_FULL=$VCS_REPOSITORY_URL_FULL
ENV VCS_REF_HEAD_REVISION=$VCS_REF_HEAD_REVISION
# Nitro includes the runtime dependencies in its standalone output.
COPY --from=build /app/packages/cloud/.output ./.output
ARG SERVICE_VERSION
ENV SERVICE_VERSION=$SERVICE_VERSION

EXPOSE 3000
CMD [".output/server/index.mjs"]
