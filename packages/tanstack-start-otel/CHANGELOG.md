# @everr/tanstack-start-otel

## 0.14.0

### Patch Changes

- 01ea4f7: SERVER spans now carry `user_agent.original` and `client.address`. `client.address` is the address the server resolved, so behind a proxy it reflects your `trustProxy` setting rather than a raw `X-Forwarded-For` header.

  A server function called from inside another one no longer renames the request's span to its own name.
  - @everr/otel-errors@0.14.0

## 0.13.0

### Patch Changes

- @everr/otel-errors@0.13.0

## 0.12.0

### Patch Changes

- @everr/otel-errors@0.12.0

## 0.11.0

### Patch Changes

- @everr/otel-errors@0.11.0

## 0.1.1

### Patch Changes

- Updated dependencies [5da5dff]
- Updated dependencies [99c4eb4]
- Updated dependencies [726e757]
  - @everr/otel-errors@0.2.0

## 0.1.0

### Minor Changes

- 7dca300: Add `@everr/tanstack-start-otel`: request and server-function middleware for TanStack Start,
  extracted from the app so the instrumentation can be installed rather than pasted.

### Patch Changes

- Updated dependencies [adfe27a]
  - @everr/otel-errors@0.1.0
