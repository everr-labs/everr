#!/usr/bin/env bash
# Check the alert-delivery model with tla-mc, for both group kinds (org
# default destination, rule-direct channels), in two modes:
#
#   code   Fixes = {}: the code as it is. One run per invariant, so each open
#          finding shows its own counterexample. Must match model/expected.txt.
#   fixed  Fixes = every proposed fix: every invariant must PASS. This is
#          what catches a NEW regression while the known findings are open.
#
#   check.sh [OUT_DIR]
#
# Exit 0 when both modes are as expected, 1 when not, 2 when a run errors.
# Counterexamples are condensed into OUT_DIR/<mode>-<kind>-<invariant>.trace.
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

ALL_FIXES='{"deleteInDeferTx", "skipFlushedInSilence", "resolveNeedsAnnouncedFire", "sendOnlyNews", "noChannelSkipsFlushed"}'
FINDINGS=(ChainsEnd OneOutcome NeverRepeats ResolveAfterFire)
ALL=(TypeOK ChainsEnd OneOutcome NeverRepeats ResolveAfterFire)

# run MODE KIND FIXES INVARIANT...  -> prints "MODE KIND NAME PASS|FAIL"
run() {
  local mode=$1 kind=$2 fixes=$3
  shift 3
  local name direct cfg raw code
  name=$([[ $# -eq 1 ]] && echo "$1" || echo all)
  direct=$([[ $kind == direct ]] && echo TRUE || echo FALSE)
  cfg="$out/$mode-$kind-$name.cfg"
  raw="$out/$mode-$kind-$name.out"
  sed -e "s/DIRECT = .*/DIRECT = $direct/" \
      -e "s/Fixes = .*/Fixes = $fixes/" \
      -e '/^INVARIANTS/,$d' "$model/AlertDelivery.cfg" >"$cfg"
  printf 'INVARIANT %s\n' "$@" >>"$cfg"
  set +e
  tla-mc -compile -workers 8 -config "$cfg" "$model/AlertDelivery.tla" >"$raw" 2>&1
  code=$?
  set -e
  case $code in
    0) echo "$mode $kind $name PASS" ;;
    12)
      local broken
      broken=$(sed -n 's/^Error: Invariant \(.*\) is violated\./\1/p' "$raw")
      node --no-warnings "$here/trace-diff.ts" "$raw" >"$out/$mode-$kind-$broken.trace"
      echo "$mode $kind $name FAIL${broken:+ ($broken)}"
      ;;
    *)
      echo "$mode $kind $name ERROR (tla-mc exit $code), see $raw" >&2
      tail -20 "$raw" >&2
      exit 2
      ;;
  esac
}

results="$out/results.txt"
: >"$results"
for kind in default direct; do
  for inv in "${FINDINGS[@]}"; do
    run code "$kind" '{}' "$inv" | tee -a "$results"
  done
done
fixed_ok=1
for kind in default direct; do
  line=$(run fixed "$kind" "$ALL_FIXES" "${ALL[@]}")
  echo "$line"
  [[ $line == *" PASS" ]] || fixed_ok=0
done

status=0
if diff -u "$model/expected.txt" "$results" >"$out/expected.diff"; then
  echo "code mode matches model/expected.txt"
else
  echo "code mode DIFFERS from model/expected.txt:"
  cat "$out/expected.diff"
  status=1
fi
if [[ $fixed_ok -eq 0 ]]; then
  echo "fixed mode FAILED: a regression beyond the known findings (see the .trace files)"
  status=1
fi
echo "output: $out"
exit $status
