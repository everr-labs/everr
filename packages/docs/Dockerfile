FROM node:24.22.1-alpine3.23@sha256:0468540aa58203ff9e40c2aab3907c52644ab818af6176b1c70a026137dc92a2 AS base
RUN corepack enable
WORKDIR /app

# Stage 1: install dependencies
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/docs/package.json ./packages/docs/
COPY packages/otel-errors/package.json ./packages/otel-errors/
COPY packages/otel-web/package.json ./packages/otel-web/
COPY packages/tanstack-start-otel/package.json ./packages/tanstack-start-otel/
COPY packages/ui/package.json ./packages/ui/
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts

# Stage 2: build
FROM deps AS build
ARG VITE_POSTHOG_PROJECT_TOKEN
ARG VITE_POSTHOG_HOST
# Public (origin-bound, ingest-only) browser key baked into the client bundle
# by Vite at build time. Optional: when unset, browser telemetry stays off.
ARG VITE_EVERR_PUBLIC_INGEST_KEY
ARG VITE_COMMIT_SHA
COPY packages/otel-errors ./packages/otel-errors
COPY packages/otel-web ./packages/otel-web
COPY packages/tanstack-start-otel ./packages/tanstack-start-otel
COPY packages/ui ./packages/ui
COPY packages/docs ./packages/docs
RUN pnpm --filter docs build

# Stage 3: production
FROM node:24.22.1-alpine3.23@sha256:0468540aa58203ff9e40c2aab3907c52644ab818af6176b1c70a026137dc92a2 AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nodejs
COPY --from=build /app/packages/docs/.output ./.output
EXPOSE 3000
USER nodejs
CMD ["node", ".output/server/index.mjs"]
