---
name: verify-alert-delivery
description: Model-check the alert notification pipeline (process event, flush group, silences, rule pause and delete) with a TLA+ model and the Rust checker tla-mc, and replay its counterexamples on the real pipeline. Use when a change touches `packages/app/src/server/alerting/delivery/`, `packages/app/src/data/alerting/rules/lifecycle.server.ts`, `pauseRule`/`deleteRule`, silence expiry or release, the transition writes in `evaluation/rule.ts`, or the `alert_events` / `alert_notification_group*` schema, or when you must show that every alert notification still ends in exactly one outcome.
user-invocable: true
metadata:
  internal: true
---

# Verify alert delivery

Tests check the orders someone wrote down. This model checks every order in which the alerting jobs can interleave, for one rule with two instances, one silence and a few ticks of time.

## The promises

Each notifying journal row (`alert_events`, `kind = 'notifying'`: a fire or a resolve) is one notification chain.

| Invariant | Promise | Harm when broken |
|---|---|---|
| `ChainsEnd` | Once no job is left, every chain was delivered or has a terminal (`notification_suppressed`). | A firing alert that never pages and never says why. |
| `OneOutcome` | A chain that went out in a delivery never also gets a terminal. | History says an alert someone was paged for was suppressed. |
| `NeverRepeats` | Every notification carries at least one event no earlier one carried ("never repeats", `docs/alert-notifications.md`). | The same firing alert pages again with nothing new. |
| `ResolveAfterFire` | A resolve is announced only after its fire was. | A "Resolved" page for an alert nobody was paged about. |

A fire that its own resolve replaced inside one flush counts as ended (the flap path in `groupNotificationPlan`); that is the code's design, not a relaxation.

## Files

```
.agents/skills/verify-alert-delivery/
  model/AlertDelivery.tla    the model; each action names the code it stands for
  model/AlertDelivery.cfg    bounds: Inst {"a","b"}, SIL {"a"}, MaxT 3, W 1, IV 2, Fixes {}
  model/expected.txt         code-mode results at the sync commit
  scripts/check.sh           runs tla-mc in both modes, writes condensed traces
  scripts/trace-diff.ts      turns a tla-mc trace into "what changed at each step"
  scripts/replay.sh          runs replays/findings.replay.ts on the real pipeline
  replays/findings.replay.ts one pglite + chDB test per open finding
```

## Run

Needs `tla-mc` 0.3.0, the Rust TLA+ checker (not TLC): `cargo install tla-mc --version 0.3.0 --locked`. Node 24 runs the TypeScript helpers directly.

```bash
S="$(git rev-parse --show-toplevel)/.agents/skills/verify-alert-delivery"
"$S/scripts/check.sh" /tmp/alert-delivery-check   # about 2.5 minutes, 8 workers
"$S/scripts/replay.sh"                            # about 10 seconds, needs pnpm install
```

`check.sh` runs two modes for both group kinds (`default`: org default destination, survives a rule delete; `direct`: the rule's own channels, cascaded on delete):

- **code** (`Fixes = {}`): the code as it is, one run per invariant. The result must equal `model/expected.txt`. Today that is a FAIL for each open finding below.
- **fixed** (`Fixes` = every proposed fix): every invariant must PASS. While findings are open, this mode is what catches a new regression, because a known failure would hide it in code mode.

Exit 0 means both modes are as expected. `tla-mc -compile` builds a native checker per config (cached under `~/.cache/tla-mc`), so the first run is the slowest.

Read every result, pass or fail, with the pstack `/statechart` skill: it shows each violation as its shortest path in plain words, and charts the states when the check passes. `check.sh` also leaves `<mode>-<kind>-<invariant>.trace` files, each step listing only the variables that changed.

## Does my change touch this?

Yes if it changes any of these, or what they read or write:

| Code | Model action(s) |
|---|---|
| `server/alerting/delivery/process-event.ts` `processAlertEvent`, `endChainWithTerminal`, `processedStampGuard`, `claimNotificationGroup` | `ProcessStarts` .. `ProcessDispatches` |
| `server/alerting/delivery/suppression.ts` `eventStillFiring`, `deferSuppressedEvent` | `ProcessChecksFiring`, `ProcessDefer*`, `FlushDefer*` |
| `server/alerting/delivery/targeting.ts` `dispatchTargetForEvent` | `ProcessFindsTarget` |
| `server/alerting/delivery/flush-group.ts` `flushAlertGroup` (claim tx, firing read, silence loop, membership delete, channel read, commit tx, terminals) | `FlushClaims` .. `FlushCommits` |
| `server/alerting/delivery/grouping.ts` `groupNotificationPlan`, `memberVerdict`, `nextGroupFlushState`, `nextGroupFlushAt` | `Plan*`, `IsFlap`, `FlushChecksFiring`, `NextFlushState`, `NextGroupFlushAt` |
| `server/alerting/delivery/journal-reader.ts` `deliverableGroupMemberQuery` | `FlushClaims` (`rows`, `ruleActive`) |
| `data/alerting/rules/lifecycle.server.ts` `closeRuleLifecycle`, `cancelableNotifyingEventsFilter`, `orphanedDirectChainsFilter`; `rules/repository.ts` `pauseRule`, `resumeRule`, `deleteRule` | `UserPausesRule`, `UserResumesRule`, `UserDeletesRule` |
| `data/alerting/silences/repository.ts` `expireSilence` release enqueue; deferred `run_at = ends_at` | `SilenceEnds`, `ProcessStarts` gate |
| `server/alerting/evaluation/rule.ts` transition transaction (events + process-event enqueue) | `RuleFires`, `RuleResolves` |
| `data/alerting/delivery/tasks.ts` job keys and `jobKeyMode`; `defaults.ts` `ALERTING_DEFAULT_GROUP_BY` | `q`, `fq`, one group per rule |
| `db/schema/alerts.ts`: `alert_notification_group_events` primary key `(group_id, event_id)`, cascades | `mem` (one row per event), delete cascade |

Not here: send-delivery (`send-delivery.ts`), retention, ClickHouse writes, evaluation scheduling, the `for` clock. A change only there does not need this check.

## Using it on a change

1. Find the touched code in the table. Mirror the change in the matching action: same reads, same guard, same transaction boundary. One transaction or one statement outside a transaction is one action; do not merge two into one step or split one.
2. Run `check.sh`.
3. Code mode differs from `expected.txt`:
   - An invariant went FAIL to PASS: the change may fix a finding. Confirm with its replay (`replay.sh -t "<Invariant>"` now fails, because it asserts the bug), then do "A finding gets fixed" below.
   - A new FAIL, or a different shortest trace for a known one: read it with `/statechart`.
4. Fixed mode FAILs: the change breaks a promise beyond the known findings. Read the trace with `/statechart`.
5. Real bug or modeling error? Replay the trace on the real code: write the steps as a case in `replays/findings.replay.ts` (`runOnly(task)` holds a worker back from other queues, `deferHook` runs a job inside the flush's silence loop). If the real pipeline does it, it is a bug: report it with the steps in the code's words. Do not weaken the invariant or the model to make it pass. If the real pipeline cannot do it, find the action that allows a step the code does not, fix that action, and say what you changed.

### A finding gets fixed

Make the fixed behavior the model's normal path, delete its `Fixes` name (in the `.tla`, in `ALL_FIXES` in `check.sh`, and in the table below), delete its replay case, and regenerate `expected.txt` from the `results.txt` that `check.sh` writes. A finding stays open until both the model and its replay say so.

## Open findings at the sync commit

All four reproduce on the real pipeline (`replay.sh`: 4 passed). Each passes in the model under the fix named in the last column.

| Invariant | What happens, in the code's words | Code | `Fixes` name |
|---|---|---|---|
| `ResolveAfterFire` | An instance fires and resolves before the worker processes the fire (backlog, outage, or a retry backing off). `processAlertEvent` ends the fire with `no_longer_firing`, which promises no page. The resolve then dispatches alone, and `groupNotificationPlan` reads a lone resolve as "its fire went out earlier", so it pages "1 resolved". The same happens when `memberVerdict` drops an unflushed fire as `no_longer_firing` and its resolve arrives in a later flush. | `grouping.ts:90` (`flap` needs the fire in the same batch) | `resolveNeedsAnnouncedFire` |
| `NeverRepeats` | A flushed, still-firing alert X shares the group with a new event Y. The flush removes Y (a silence holds it, or `memberVerdict` drops it), so every remaining member is already flushed, `announced` falls back to `active`, and X pages again alone. Most common form: a silence on one instance re-pages the rule's other firing instances each time a silenced one fires. | `grouping.ts:85`, `flush-group.ts` delivery insert | `sendOnlyNews` |
| `ChainsEnd` | The flush holds a firing member under a silence: `deferSuppressedEvent` commits `processed_at = NULL` and enqueues the retry. Before the next statement deletes the membership, the silence is canceled (or ends) and the released job re-dispatches the event: its membership insert hits the existing `(group_id, event_id)` row and does nothing, and it stamps the event processed. The flush then deletes that row. The event is processed, in no group, never delivered, with no terminal: the alert never pages. | `flush-group.ts:209-221` (defer and delete are separate) | `deleteInDeferTx` |
| `OneOutcome` | A flushed fire is weighed again in a later flush. (1) A silence matches it and its instance has stopped: `deferSuppressedEvent` writes a `notification_suppressed` terminal on a fire that was delivered. (2) A direct rule is deleted mid-flush, or its channels are removed: `noChannelDrops` takes every `notify` event, flushed ones included. | `flush-group.ts:205`, `flush-group.ts:261` | `skipFlushedInSilence`, `noChannelSkipsFlushed` |

## Scope and assumptions

Verified: every interleaving of the actions above with 2 instances of 1 rule (each fires once and resolves once), 1 silence matching instance `a`, pause, resume and delete at any point, time 0..3 ticks with group wait 1 and group interval 2, `for_secs = 0`, both group kinds. About 15 million distinct states per kind in fixed mode.

Assumed or left out:

- No crash between a commit and the next step. Graphile retries and ClickHouse write failures are not modeled; terminals are recorded with the commit that owes them.
- Two jobs with the same key never run at once (a `replace` while running is modeled as one queued rerun).
- Silence expiry and cancel are one action (both release held events). One silence, created once.
- An instance fires at most once (no second episode after a resume or a resolve); `pending` (`for_secs > 0`) and muted (`suppressed`) chains are out.
- The member claim cap (`FLUSH_GROUP_MEMBER_CLAIM_CAP`) is not modeled: every flush claims all members.
- `send-delivery.ts` is out: "delivered" means linked to an `alert_deliveries` row, including one later withheld at send time.
- Channels always exist except a direct rule's after its delete.
- A pass covers these bounds, not every size.

## Sync record

Verified against commit `b075a38f5390792bf3a3922032f0870ffb6b9ad8` (2026-11-30): every action re-read against the code in the table, `check.sh` matched `expected.txt`, fixed mode passed, `replay.sh` passed 4 of 4. Proof run: dropping `isNull(alertEvents.processedAt)` from `processedStampGuard`, mirrored in `ProcessDispatches` and `ProcessEndsChain`, turned fixed mode into a `OneOutcome` FAIL (a resolve read as unprocessed, the rule paused then resumed, the unguarded dispatch still sends "Resolved"), and that trace reproduced on the real pipeline only with the guard removed.

To see what changed since: `git diff b075a38f5390792bf3a3922032f0870ffb6b9ad8 -- <paths from the table>`. Move this commit forward only after you have re-read each touched action against the code at the new commit and both scripts behave as recorded. If you only ran the check, the record stays where it is.
