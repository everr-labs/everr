#!/usr/bin/env bash
# Replay the model's findings on the real pipeline (pglite + chDB harness).
# Copies replays/findings.replay.ts next to the alerting pipeline tests, runs
# it with the app's own test runner, and removes it again.
#
#   replay.sh [-t "test name filter"]
#
# Every case asserts that its bug HAPPENS: a pass means the finding still
# reproduces, a failure means the code changed under it.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(git -C "$here" rev-parse --show-toplevel)"
target="$repo/packages/app/src/server/alerting/formal-replay.integration.test.ts"
trap 'rm -f "$target"' EXIT
cp "$here/../replays/findings.replay.ts" "$target"
cd "$repo/packages/app"
TZ=UTC pnpm exec vp test run --project node src/server/alerting/formal-replay.integration.test.ts "$@"
