#!/usr/bin/env bash
# Check every alert-delivery invariant with tla-mc, for both group kinds:
# `default` (org default destination, survives a rule delete) and `direct`
# (the rule's own channels, cascaded on delete).
#
#   check.sh [OUT_DIR]
#
# Exit 0 when every invariant holds, 1 when one breaks, 2 when a run errors.
# A broken invariant leaves OUT_DIR/<kind>-<invariant>.trace, each step
# listing only the variables that changed.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
model="$here/../model"
out="${1:-$(mktemp -d)}"
mkdir -p "$out"

TLA_MC_VERSION="0.3.0"
if [[ "$(tla-mc -version 2>&1 || true)" != "tla-mc $TLA_MC_VERSION" ]]; then
  echo "need tla-mc $TLA_MC_VERSION: cargo install tla-mc --version $TLA_MC_VERSION --locked" >&2
  exit 2
fi

status=0
for kind in default direct; do
  direct=$([[ $kind == direct ]] && echo TRUE || echo FALSE)
  cfg="$out/$kind.cfg"
  raw="$out/$kind.out"
  sed -e "s/DIRECT = .*/DIRECT = $direct/" "$model/AlertDelivery.cfg" >"$cfg"
  set +e
  tla-mc -compile -workers 8 -config "$cfg" "$model/AlertDelivery.tla" >"$raw" 2>&1
  code=$?
  set -e
  # A failed build prints no count, so the lookup must not trip errexit.
  states=$(grep -Eo '[0-9]+ distinct states' "$raw" | head -1 || true)
  case $code in
    0) echo "$kind PASS ($states)" ;;
    12)
      broken=$(sed -n 's/^Error: Invariant \(.*\) is violated\./\1/p' "$raw")
      if [[ -z $broken ]] && grep -q '^Error: Deadlock reached\.' "$raw"; then
        broken=deadlock
      fi
      broken=${broken:-unnamed}
      node --no-warnings "$here/trace-diff.ts" "$raw" >"$out/$kind-$broken.trace"
      echo "$kind FAIL $broken: $out/$kind-$broken.trace"
      status=1
      ;;
    *)
      echo "$kind ERROR (tla-mc exit $code), see $raw" >&2
      tail -20 "$raw" >&2
      exit 2
      ;;
  esac
done
exit $status
