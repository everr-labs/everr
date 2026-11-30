---------------------------- MODULE AlertDelivery ----------------------------
(***************************************************************************)
(* The alert notification chain in packages/app/src/server/alerting.       *)
(*                                                                         *)
(* One rule, a few instances, each firing once and resolving once. Every   *)
(* notifying journal row (alert_events, kind = 'notifying') must end in    *)
(* one outcome: a delivery or a terminal. The jobs that race to decide it: *)
(*                                                                         *)
(*   process  delivery/process-event.ts   processAlertEvent                *)
(*            delivery/suppression.ts     deferSuppressedEvent             *)
(*   flush    delivery/flush-group.ts     flushAlertGroup                  *)
(*            delivery/grouping.ts        groupNotificationPlan,           *)
(*                                        memberVerdict, nextGroupFlush*   *)
(*   cancel   data/alerting/rules/lifecycle.server.ts closeRuleLifecycle   *)
(*            data/alerting/rules/repository.ts pauseRule, deleteRule      *)
(*   evaluate evaluation/rule.ts          evaluateAlertRule (transitions)  *)
(*                                                                         *)
(* Granularity: one PostgreSQL transaction is one step, and so is one read *)
(* or write outside a transaction. The ClickHouse history write after a    *)
(* commit is folded into that commit (no crash between them is modeled).   *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Inst,       \* instance fingerprints of the one rule, e.g. {"a", "b"}
    SIL,        \* instances the one silence matches (its matchers)
    DIRECT,     \* TRUE: rule names its own channels (direct group, cascaded on delete)
                \* FALSE: org default destination (group survives a delete)
    MaxT,       \* last clock tick explored
    W,          \* ALERTING_DEFAULT_GROUP_WAIT_SECS, in ticks
    IV          \* ALERTING_DEFAULT_GROUP_INTERVAL_SECS, in ticks

IDLE == 1000            \* IDLE_GROUP_FLUSH_AT (year 9999)
NONE == 1001            \* lastFlushedAt IS NULL

Ev == Inst \X {"fire", "resolve"}          \* instance_fired / instance_resolved
Keys == Ev \X {"main", "defer"}            \* process-event job keys: eventId, eventId:<suffix>
Fire(i) == <<i, "fire">>
Res(i) == <<i, "resolve">>

VARIABLES
    rule,       \* alert_definitions: "active" | "paused" | "deleted"
    inst,       \* alert_instances.status per fingerprint: "inactive" | "firing" | "gone"
    created,    \* alert_events row exists
    stamp,      \* alert_events.processed_at: 0 is NULL, else a distinct stamp value
    seq,        \* per-event counter that makes every new stamp distinct
    silence,    \* the one silence: "none" | "active" | "canceled" | "over"
    released,   \* the cancel enqueued a release job for this held event
    chans,      \* the group's channels exist (the rule's named ones, or the default tier's)
    gexists,    \* alert_notification_groups row exists
    gnext,      \* .next_flush_at
    glast,      \* .last_flushed_at
    mem,        \* alert_notification_group_events per event: "none" | "unflushed" | "flushed"
    fq,         \* pending flush-group jobs, by run_at (job key is group + flushAt)
    now,        \* the clock
    q,          \* a process-event job is queued, per key
    pc,         \* the running process-event job's step, per key ("idle" when none)
    retry,      \* deferSuppressedEvent's shouldRetry, per key
    fl,         \* the running flush (flush jobs share one partition queue: one at a time)
    delivered,  \* the event is linked to an alert_deliveries row (alert_delivery_events)
    term,       \* the event has a notification_suppressed terminal in ClickHouse
    dupTerm,    \* a terminal was written for an event that already had one: the
                \* history table is a plain MergeTree, so that is a second row
    superseded, \* a fire whose own resolve replaced it inside one flush: the
                \* flap path ends that episode through the resolve's outcome
    repeatPage, \* a delivery was created that announced nothing new
    lateResolve \* a delivery announced a resolve whose fire was never announced

vars == <<rule, inst, created, stamp, seq, silence, released, chans, gexists, gnext, glast, mem,
          fq, now, q, pc, retry, fl, delivered, term, dupTerm, superseded, repeatPage, lateResolve>>

FlIdle == [pc |-> "idle", rows |-> {}, flushed |-> {}, ruleActive |-> "active",
           rstamp |-> [e \in Ev |-> 0], cands |-> {}, drop |-> {}, todo |-> {},
           cur |-> Fire(CHOOSE i \in Inst : TRUE), retry |-> FALSE, members |-> {},
           channels |-> TRUE, unannounced |-> {}]

Init ==
    /\ rule = "active"
    /\ inst = [i \in Inst |-> "inactive"]
    /\ created = [e \in Ev |-> FALSE]
    /\ stamp = [e \in Ev |-> 0]
    /\ seq = [e \in Ev |-> 0]
    /\ silence = "none"
    /\ released = [e \in Ev |-> FALSE]
    /\ chans = TRUE
    /\ gexists = FALSE
    /\ gnext = IDLE
    /\ glast = NONE
    /\ mem = [e \in Ev |-> "none"]
    /\ fq = {}
    /\ now = 0
    /\ q = [k \in Keys |-> FALSE]
    /\ pc = [k \in Keys |-> "idle"]
    /\ retry = [k \in Keys |-> FALSE]
    /\ fl = FlIdle
    /\ delivered = [e \in Ev |-> FALSE]
    /\ term = [e \in Ev |-> FALSE]
    /\ dupTerm = FALSE
    /\ superseded = [e \in Ev |-> FALSE]
    /\ repeatPage = FALSE
    /\ lateResolve = FALSE

Min(a, b) == IF a < b THEN a ELSE b
Max(a, b) == IF a > b THEN a ELSE b

\* A fresh processed_at value for e. Returns the new stamp; callers bump seq.
NewStamp(e) == seq[e] + 1
StampNew(S) ==
    /\ stamp' = [e \in Ev |-> IF e \in S THEN NewStamp(e) ELSE stamp[e]]
    /\ seq' = [e \in Ev |-> IF e \in S THEN NewStamp(e) ELSE seq[e]]

\* One terminal decision over the events in S.
Terminate(S) ==
    /\ term' = [e \in Ev |-> term[e] \/ e \in S]
    /\ dupTerm' = (dupTerm \/ \E e \in S : term[e])

\* grouping.ts nextGroupFlushAt
NextGroupFlushAt(n, last, t) ==
    IF last = NONE THEN (IF n < IDLE THEN n ELSE t + W)
    ELSE Min(n, Max(t, last + IV))

\* grouping.ts nextGroupFlushState
NextFlushState(pending, hasUnflushed, t) ==
    IF ~hasUnflushed THEN [next |-> IDLE, enqueue |-> FALSE]
    ELSE LET cand == IF pending < IDLE THEN pending ELSE t
         IN [next |-> IF cand > t THEN cand ELSE t + IV, enqueue |-> TRUE]

-----------------------------------------------------------------------------
(* evaluation/rule.ts: one evaluation's transaction, under the definition  *)
(* row lock and the `active` re-check. for_secs = 0, so fire is immediate. *)

RuleFires(i) ==
    /\ rule = "active" /\ inst[i] = "inactive" /\ ~created[Fire(i)]
    /\ inst' = [inst EXCEPT ![i] = "firing"]
    /\ created' = [created EXCEPT ![Fire(i)] = TRUE]
    /\ q' = [q EXCEPT ![<<Fire(i), "main">>] = TRUE]
    /\ UNCHANGED <<rule, stamp, seq, silence, released, chans, gexists, gnext, glast, mem, fq, now,
                   pc, retry, fl, delivered, term, dupTerm, superseded, repeatPage, lateResolve>>

RuleResolves(i) ==
    /\ rule = "active" /\ inst[i] = "firing" /\ ~created[Res(i)]
    /\ inst' = [inst EXCEPT ![i] = "inactive"]
    /\ created' = [created EXCEPT ![Res(i)] = TRUE]
    /\ q' = [q EXCEPT ![<<Res(i), "main">>] = TRUE]
    /\ UNCHANGED <<rule, stamp, seq, silence, released, chans, gexists, gnext, glast, mem, fq, now,
                   pc, retry, fl, delivered, term, dupTerm, superseded, repeatPage, lateResolve>>

-----------------------------------------------------------------------------
(* rules/repository.ts pauseRule / deleteRule -> closeRuleLifecycle.       *)
(* One transaction each. Canceled events get their terminal from the       *)
(* projection job; folded in here.                                         *)

Cancelable == {e \in Ev : created[e] /\ stamp[e] = 0}

UserPausesRule ==
    /\ rule = "active"
    /\ rule' = "paused"
    /\ StampNew(Cancelable)
    /\ Terminate(Cancelable)
    /\ inst' = [i \in Inst |-> IF inst[i] = "firing" THEN "inactive" ELSE inst[i]]
    /\ UNCHANGED <<created, silence, released, chans, gexists, gnext, glast, mem, fq, now, q, pc,
                   retry, fl, delivered, superseded, repeatPage, lateResolve>>

\* resumeRule: `active = true` and a new evaluation; events, instances and
\* groups are left as they are.
UserResumesRule ==
    /\ rule = "paused"
    /\ rule' = "active"
    /\ UNCHANGED <<inst, created, stamp, seq, silence, released, chans, gexists, gnext, glast, mem, fq,
                   now, q, pc, retry, fl, delivered, term, dupTerm, superseded, repeatPage,
                   lateResolve>>

\* orphanedDirectChainsFilter: unflushed memberships in the rule's direct group.
Orphaned == IF DIRECT /\ gexists THEN {e \in Ev : mem[e] = "unflushed"} ELSE {}

UserDeletesRule ==
    /\ rule \in {"active", "paused"}
    /\ rule' = "deleted"
    /\ StampNew(Cancelable)
    /\ Terminate(Cancelable \cup Orphaned)
    /\ inst' = [i \in Inst |-> "gone"]
    \* ON DELETE CASCADE takes a direct group and its memberships.
    /\ IF DIRECT
         THEN /\ gexists' = FALSE /\ gnext' = IDLE /\ glast' = NONE
              /\ mem' = [e \in Ev |-> "none"]
         ELSE UNCHANGED <<gexists, gnext, glast, mem>>
    /\ UNCHANGED <<created, silence, released, chans, fq, now, q, pc, retry, fl, delivered,
                   superseded, repeatPage, lateResolve>>

-----------------------------------------------------------------------------
(* Silences: one window whose matchers select the instances in SIL.        *)
(* A held event's deferred job waits for run_at = the original ends_at     *)
(* ("over"). expireSilence (cancel) collapses the window and, in the same  *)
(* transaction, enqueues a release job for each event held right now      *)
(* (silence_id = id AND processed_at IS NULL). A release and the deferred  *)
(* job re-run the same decision, so one per-event flag stands for both.    *)

SilenceStarts ==
    /\ silence = "none" /\ silence' = "active"
    /\ UNCHANGED <<rule, inst, created, stamp, seq, released, chans, gexists, gnext, glast, mem, fq,
                   now, q, pc, retry, fl, delivered, term, dupTerm, superseded, repeatPage, lateResolve>>

UserCancelsSilence ==
    /\ silence = "active" /\ silence' = "canceled"
    /\ released' = [e \in Ev |-> released[e] \/ (q[<<e, "defer">>] /\ stamp[e] = 0)]
    /\ UNCHANGED <<rule, inst, created, stamp, seq, chans, gexists, gnext, glast, mem, fq,
                   now, q, pc, retry, fl, delivered, term, dupTerm, superseded, repeatPage, lateResolve>>

\* The window reaches its original ends_at.
SilenceEnds ==
    /\ silence \in {"active", "canceled"} /\ silence' = "over"
    /\ UNCHANGED <<rule, inst, created, stamp, seq, released, chans, gexists, gnext, glast, mem, fq,
                   now, q, pc, retry, fl, delivered, term, dupTerm, superseded, repeatPage, lateResolve>>

\* Channel deletes and creates: a direct group resolves the rule's channel
\* names at flush time; a default group reads its tier's channels.
UserRemovesChannels ==
    /\ chans /\ chans' = FALSE
    /\ UNCHANGED <<rule, inst, created, stamp, seq, silence, released, gexists, gnext, glast, mem, fq,
                   now, q, pc, retry, fl, delivered, term, dupTerm, superseded, repeatPage, lateResolve>>

UserAddsChannels ==
    /\ ~chans /\ chans' = TRUE
    /\ UNCHANGED <<rule, inst, created, stamp, seq, silence, released, gexists, gnext, glast, mem, fq,
                   now, q, pc, retry, fl, delivered, term, dupTerm, superseded, repeatPage, lateResolve>>

TimePasses ==
    /\ now < MaxT /\ now' = now + 1
    /\ UNCHANGED <<rule, inst, created, stamp, seq, silence, released, chans, gexists, gnext, glast,
                   mem, fq, q, pc, retry, fl, delivered, term, dupTerm, superseded, repeatPage, lateResolve>>

\* maintenance/cleanup.ts: the hourly sweep deletes a paged fire's membership
\* once its instance no longer fires. Nothing else would: a resolve can end
\* at process time without joining the group, a flush that read the instance
\* as firing reinserts it, and a pause resets instances. It writes no history.
CleanupSweeps ==
    LET stale(e) == e[2] = "fire" /\ mem[e] = "flushed" /\ inst[e[1]] # "firing" IN
    /\ \E e \in Ev : stale(e)
    /\ mem' = [e \in Ev |-> IF stale(e) THEN "none" ELSE mem[e]]
    /\ UNCHANGED <<rule, inst, created, stamp, seq, silence, released, chans, gexists, gnext, glast,
                   fq, now, q, pc, retry, fl, delivered, term, dupTerm, superseded, repeatPage, lateResolve>>

-----------------------------------------------------------------------------
(* process-event.ts processAlertEvent, one job per key. A deferred job     *)
(* waits for run_at = ends_at, or for the cancel's release job.          *)

PUnchanged == UNCHANGED <<rule, inst, created, silence, released, chans, gexists, gnext, glast, mem,
                          fq, now, fl, delivered, superseded, repeatPage, lateResolve>>

Goto(k, s) == pc' = [pc EXCEPT ![k] = s]

ProcessStarts(k) ==
    /\ q[k] /\ pc[k] = "idle"
    /\ (k[2] = "main" \/ silence = "over" \/ released[k[1]])
    /\ q' = [q EXCEPT ![k] = FALSE]
    /\ Goto(k, "read")
    /\ UNCHANGED <<stamp, seq, retry, term, dupTerm>> /\ PUnchanged

\* claimDeliverableEvent; `if (!event || event.processedAt) return`
ProcessReadsEvent(k) ==
    LET e == k[1] IN
    /\ pc[k] = "read"
    /\ Goto(k, IF stamp[e] # 0 THEN "idle"
               ELSE IF e[2] = "fire" THEN "firing" ELSE "silence")
    /\ UNCHANGED <<q, stamp, seq, retry, term, dupTerm>> /\ PUnchanged

\* eventStillFiring
ProcessChecksFiring(k) ==
    LET e == k[1] IN
    /\ pc[k] = "firing"
    /\ Goto(k, IF inst[e[1]] = "firing" THEN "silence" ELSE "endTerm")
    /\ UNCHANGED <<q, stamp, seq, retry, term, dupTerm>> /\ PUnchanged

\* silenceForEvent
ProcessChecksSilence(k) ==
    LET e == k[1] IN
    /\ pc[k] = "silence"
    /\ Goto(k, IF silence = "active" /\ e[1] \in SIL THEN "deferRead" ELSE "target")
    /\ UNCHANGED <<q, stamp, seq, retry, term, dupTerm>> /\ PUnchanged

\* deferSuppressedEvent, first read: shouldRetry
ProcessDeferReads(k) ==
    LET e == k[1] IN
    /\ pc[k] = "deferRead"
    /\ retry' = [retry EXCEPT ![k] = e[2] = "fire" /\ inst[e[1]] = "firing"]
    /\ Goto(k, "deferTx")
    /\ UNCHANGED <<q, stamp, seq, term, dupTerm>> /\ PUnchanged

\* deferSuppressedEvent's transaction. It first locks the silence row FOR
\* SHARE and re-checks that it still holds: a cancel that committed since the
\* silence was read writes nothing here, and the event is matched again. Then
\* the stamp, guarded on processed_at IS NULL (what this path read), and the
\* hold or terminal history row.
ProcessDeferCommits(k) ==
    LET e == k[1] IN
    /\ pc[k] = "deferTx"
    /\ silence = "active"
    /\ IF stamp[e] = 0
         THEN IF retry[k]
                THEN /\ q' = [q EXCEPT ![<<e, "defer">>] = TRUE]
                     /\ UNCHANGED <<stamp, seq, term, dupTerm>>
                ELSE /\ StampNew({e})
                     /\ Terminate({e})
                     /\ UNCHANGED q
         ELSE UNCHANGED <<q, stamp, seq, term, dupTerm>>
    /\ Goto(k, "idle")
    /\ UNCHANGED retry /\ PUnchanged

ProcessDeferLifted(k) ==
    /\ pc[k] = "deferTx" /\ silence # "active"
    /\ Goto(k, "silence")
    /\ UNCHANGED <<q, stamp, seq, retry, term, dupTerm>> /\ PUnchanged

\* dispatchTargetForEvent: a direct target reads the definition's spec (its
\* channel names, which exist or not); a deleted definition falls through to
\* the default destination, which exists only when DIRECT is FALSE. A default
\* target needs a tier with a channel row.
ProcessFindsTarget(k) ==
    /\ pc[k] = "target"
    /\ Goto(k, IF DIRECT THEN (IF rule = "deleted" THEN "endTerm" ELSE "dispatch")
               ELSE IF chans THEN "dispatch" ELSE "endTerm")
    /\ UNCHANGED <<q, stamp, seq, retry, term, dupTerm>> /\ PUnchanged

\* endChainWithTerminal: guarded stamp, then the terminal.
ProcessEndsChain(k) ==
    LET e == k[1] IN
    /\ pc[k] = "endTerm"
    /\ IF stamp[e] = 0
         THEN StampNew({e}) /\ Terminate({e})
         ELSE UNCHANGED <<stamp, seq, term, dupTerm>>
    /\ Goto(k, "idle")
    /\ UNCHANGED <<q, retry>> /\ PUnchanged

\* The dispatch transaction: claimNotificationGroup, membership insert
\* (ON CONFLICT DO NOTHING on (group_id, event_id)), enqueueFlushGroup, then
\* the guarded processed stamp; a lost stamp rolls everything back.
ProcessDispatches(k) ==
    LET e == k[1]
        nx == IF gexists THEN NextGroupFlushAt(gnext, glast, now) ELSE now + W
    IN
    /\ pc[k] = "dispatch"
    /\ Goto(k, "idle")
    /\ IF DIRECT /\ rule = "deleted"
         \* the group insert violates the definition FK: the job throws and
         \* Graphile retries it
         THEN /\ q' = [q EXCEPT ![k] = TRUE]
              /\ UNCHANGED <<stamp, seq, gexists, gnext, glast, mem, fq>>
         ELSE IF stamp[e] # 0
           THEN UNCHANGED <<q, stamp, seq, gexists, gnext, glast, mem, fq>>
           ELSE /\ gexists' = TRUE
                /\ gnext' = nx
                /\ glast' = IF gexists THEN glast ELSE NONE
                /\ mem' = [mem EXCEPT ![e] = IF @ = "none" THEN "unflushed" ELSE @]
                /\ fq' = fq \cup {nx}
                /\ StampNew({e})
                /\ UNCHANGED q
    /\ UNCHANGED <<rule, inst, created, silence, released, chans, now, retry, fl, delivered, term, dupTerm,
                   superseded, repeatPage, lateResolve>>

-----------------------------------------------------------------------------
(* flush-group.ts flushAlertGroup. Flush jobs of one group share one       *)
(* partition queue, so at most one runs at a time.                         *)

FUnchanged == UNCHANGED <<rule, inst, created, silence, released, chans, now, q, pc, retry,
                          delivered, superseded, repeatPage, lateResolve>>

\* The claim transaction: lock the group, check it is due, read memberships
\* joined with the definition's `active` (deliverableGroupMemberQuery).
FlushClaims(t) ==
    /\ fl.pc = "idle" /\ t \in fq /\ t <= now
    /\ fq' = fq \ {t}
    /\ LET rows == {e \in Ev : mem[e] # "none"} IN
       IF ~gexists \/ gnext > now
         THEN UNCHANGED <<fl, gnext>>
       ELSE IF rows = {}
         THEN gnext' = IDLE /\ UNCHANGED fl
       ELSE /\ fl' = [FlIdle EXCEPT
                       !.pc = "firing",
                       !.rows = rows,
                       !.flushed = {e \in rows : mem[e] = "flushed"},
                       !.ruleActive = rule,
                       !.rstamp = stamp]
            /\ UNCHANGED gnext
    /\ UNCHANGED <<stamp, seq, gexists, glast, mem, term, dupTerm>> /\ FUnchanged

\* loadFiringInstanceKeys, then memberVerdict per row.
FlushChecksFiring ==
    /\ fl.pc = "firing"
    /\ LET rows == fl.rows
           resolveIn == {e[1] : e \in {r \in rows : r[2] = "resolve"}}
           firing == {e \in rows : e[2] = "fire" /\ inst[e[1]] = "firing"}
           deliverable(e) ==
               IF fl.ruleActive # "active" THEN FALSE
               ELSE IF e[2] = "resolve" \/ e[1] \in resolveIn THEN TRUE
               ELSE e \in firing
           cands == {e \in rows : deliverable(e)}
           drop == {e \in rows \ cands : e \notin fl.flushed}
       IN fl' = [fl EXCEPT !.pc = "silence", !.cands = cands, !.drop = drop]
    /\ UNCHANGED <<stamp, seq, gexists, gnext, glast, mem, fq, term, dupTerm>> /\ FUnchanged

\* loadActiveSilences once, matchSilence per candidate.
FlushChecksSilences ==
    /\ fl.pc = "silence"
    /\ LET silenced == IF silence = "active" THEN {e \in fl.cands : e[1] \in SIL} ELSE {}
           \* Already announced: not held and not listed. A fire still firing
           \* with no resolve in the batch leaves the claimed rows, so its
           \* membership stays. Any other flushed one stays claimed, so the
           \* commit removes its row. (A candidate fire with no resolve in the
           \* batch passed FlushChecksFiring only because it was firing.)
           kept == {e \in silenced \cap fl.flushed : e[2] = "fire" /\ Res(e[1]) \notin fl.rows}
           held == silenced \ fl.flushed
       IN fl' = [fl EXCEPT !.pc = IF held = {} THEN "channels" ELSE "deferRead",
                           !.todo = held, !.rows = fl.rows \ kept,
                           !.members = fl.cands \ silenced]
    /\ UNCHANGED <<stamp, seq, gexists, gnext, glast, mem, fq, term, dupTerm>> /\ FUnchanged

\* deferSuppressedEvent from the flush, first read: shouldRetry.
FlushDeferReads ==
    /\ fl.pc = "deferRead"
    /\ \E e \in fl.todo :
         fl' = [fl EXCEPT !.pc = "deferTx", !.cur = e,
                          !.retry = e[2] = "fire" /\ inst[e[1]] = "firing"]
    /\ UNCHANGED <<stamp, seq, gexists, gnext, glast, mem, fq, term, dupTerm>> /\ FUnchanged

\* The defer transaction: the silence re-check under lock, the membership
\* delete (no row means a rule delete took the chain, and the defer writes
\* nothing), then the stamp guarded on processed_at = the dispatch stamp the
\* claim read. Then the hold or terminal row, and
\* `claimedEventIds.delete(event.id)`.
FlushDeferCommits ==
    LET e == fl.cur IN
    /\ fl.pc = "deferTx"
    /\ silence = "active"
    /\ IF stamp[e] = fl.rstamp[e] /\ mem[e] # "none"
         THEN IF fl.retry
                THEN /\ stamp' = [stamp EXCEPT ![e] = 0]
                     /\ q' = [q EXCEPT ![<<e, "defer">>] = TRUE]
                     /\ UNCHANGED <<seq, term, dupTerm>>
                ELSE /\ StampNew({e})
                     /\ Terminate({e})
                     /\ UNCHANGED q
         ELSE UNCHANGED <<q, stamp, seq, term, dupTerm>>
    /\ mem' = [mem EXCEPT ![e] = "none"]
    /\ fl' = [fl EXCEPT !.todo = @ \ {e}, !.rows = @ \ {e},
                        !.pc = IF fl.todo \ {e} = {} THEN "channels" ELSE "deferRead"]
    /\ UNCHANGED <<rule, inst, created, silence, released, chans, gexists, gnext, glast, fq,
                   now, pc, retry, delivered, superseded, repeatPage, lateResolve>>

\* The silence lifted before the defer transaction: it writes nothing, no
\* other silence matches, and the event is an ordinary member again.
FlushDeferLifted ==
    LET e == fl.cur IN
    /\ fl.pc = "deferTx" /\ silence # "active"
    /\ fl' = [fl EXCEPT !.todo = @ \ {e}, !.members = @ \cup {e},
                        !.pc = IF fl.todo \ {e} = {} THEN "channels" ELSE "deferRead"]
    /\ UNCHANGED <<stamp, seq, gexists, gnext, glast, mem, fq, term, dupTerm>> /\ FUnchanged

\* The reads before the commit: directRuleChannels (the definition) or the
\* default tier's channels, and the journal query for episodes whose fire
\* exists with no delivery link (unannouncedFireEpisodes). The model has one
\* group, whose flushes run one at a time, so this read cannot go stale
\* before the commit. In the code a rule edit can put a fire and its resolve
\* in two groups (severity, direct or default tier), whose flushes may
\* overlap; that split is out of scope.
FlushReadsChannels ==
    /\ fl.pc = "channels"
    /\ fl' = [fl EXCEPT !.pc = "commit",
                        !.channels = chans /\ (~DIRECT \/ rule # "deleted"),
                        !.unannounced = {i \in Inst : created[Fire(i)] /\ ~delivered[Fire(i)]}]
    /\ UNCHANGED <<stamp, seq, gexists, gnext, glast, mem, fq, term, dupTerm>> /\ FUnchanged

\* groupNotificationPlan over `members`, with flushedAt from the claim.
Latest(M, i) == IF Res(i) \in M THEN Res(i) ELSE Fire(i)
PlanActive(M) == {Latest(M, i) : i \in {e[1] : e \in M}} \cap {Fire(i) : i \in Inst}
PlanAnnounced(M, F) ==
    IF \E e \in M : e \notin F
      THEN {Latest(M, i) : i \in {e[1] : e \in M}}
      ELSE PlanActive(M)
\* A resolve is a flap when its fire is in the batch and was never flushed,
\* or when the journal says its fire never went out (`unannouncedEpisodes`),
\* in the batch or not: a flushed fire may have had no channel to go to.
IsFlap(M, F, U, e) ==
    /\ e[2] = "resolve"
    /\ (Fire(e[1]) \in M /\ Fire(e[1]) \notin F) \/ e[1] \in U
\* A notification needs news: one listed event not flushed before.
PlanNotify(M, F, U) ==
    LET n == {e \in PlanAnnounced(M, F) : ~IsFlap(M, F, U, e)}
    IN IF \E e \in n : e \notin F THEN n ELSE {}
PlanDroppedUnannounced(M, F, U) == {e \in PlanAnnounced(M, F) : IsFlap(M, F, U, e)}

\* The commit transaction (re-lock; a vanished group skips it), then the
\* terminals for dropped, droppedUnannounced and noChannelDrops.
FlushCommits ==
    /\ fl.pc = "commit"
    /\ LET M == fl.members
           F == fl.flushed
           U == fl.unannounced
           notify == PlanNotify(M, F, U)
           active == PlanActive(M)
           sends == notify # {} /\ fl.channels
           \* Only a member never flushed owes a no_channels terminal. Its chain
           \* ends there, so it is not reinserted: a later page must not list it.
           noChannelDrops == IF ~fl.channels THEN notify \ F ELSE {}
           memAfter == [e \in Ev |-> IF e \in active \ noChannelDrops THEN "flushed"
                                     ELSE IF e \in fl.rows THEN "none" ELSE mem[e]]
           st == NextFlushState(gnext, \E e \in Ev : memAfter[e] = "unflushed", now)
       IN
       /\ IF gexists
            THEN /\ mem' = memAfter
                 /\ gnext' = st.next
                 /\ glast' = now
                 /\ fq' = IF st.enqueue THEN fq \cup {st.next} ELSE fq
                 /\ delivered' = [e \in Ev |-> delivered[e] \/ (sends /\ e \in notify)]
                 /\ repeatPage' = (repeatPage \/ (sends /\ \A e \in notify : delivered[e]))
                 /\ lateResolve' = (lateResolve \/
                        (sends /\ \E e \in notify : e[2] = "resolve" /\ ~delivered[Fire(e[1])]))
            ELSE UNCHANGED <<mem, gnext, glast, fq, delivered, repeatPage, lateResolve>>
       \* The terminals are written only when the commit found the group. A
       \* vanished group was cascaded by a rule delete, which already gave
       \* every unflushed member its terminal (orphanedDirectChainsFilter).
       /\ Terminate(IF gexists
                      THEN fl.drop \cup PlanDroppedUnannounced(M, F, U) \cup noChannelDrops
                      ELSE {})
       /\ superseded' = [e \in Ev |-> superseded[e] \/
                            (e \in M /\ e[2] = "fire" /\ Res(e[1]) \in M)]
    /\ fl' = FlIdle
    /\ UNCHANGED <<rule, inst, created, stamp, seq, silence, released, chans, gexists, now, q, pc, retry>>

\* The end of the explored window: the clock is at MaxT and nothing can run
\* (a flush booked past MaxT never runs). Changes nothing, so a correct end
\* state is not reported as a deadlock.
WindowEnds ==
    /\ now = MaxT /\ silence # "active" /\ fl.pc = "idle"
    /\ \A k \in Keys : ~q[k] /\ pc[k] = "idle"
    /\ \A t \in fq : t > now
    /\ UNCHANGED vars

-----------------------------------------------------------------------------

Next ==
    \/ WindowEnds
    \/ \E i \in Inst : RuleFires(i) \/ RuleResolves(i)
    \/ UserPausesRule \/ UserResumesRule \/ UserDeletesRule
    \/ SilenceStarts \/ UserCancelsSilence \/ SilenceEnds \/ TimePasses
    \/ UserRemovesChannels \/ UserAddsChannels \/ CleanupSweeps
    \/ \E k \in Keys :
         \/ ProcessStarts(k) \/ ProcessReadsEvent(k) \/ ProcessChecksFiring(k)
         \/ ProcessChecksSilence(k) \/ ProcessDeferReads(k) \/ ProcessDeferCommits(k)
         \/ ProcessDeferLifted(k)
         \/ ProcessFindsTarget(k) \/ ProcessEndsChain(k) \/ ProcessDispatches(k)
    \/ \E t \in fq : FlushClaims(t)
    \/ FlushChecksFiring \/ FlushChecksSilences \/ FlushDeferReads
    \/ FlushDeferCommits \/ FlushDeferLifted
    \/ FlushReadsChannels \/ FlushCommits

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* The promises.                                                           *)

\* Nothing left to run: no queued or running job of any kind.
Quiescent ==
    /\ \A k \in Keys : ~q[k] /\ pc[k] = "idle"
    /\ fq = {} /\ fl.pc = "idle"

\* Every chain ends: once the pipeline is idle, each notifying event was
\* delivered or has its terminal. Otherwise it reads "in flight" forever,
\* and a fire in that state is a page that never went out. A fire its own
\* resolve superseded in one flush is ended by that resolve's outcome
\* (groupNotificationPlan: latest event per instance, flap terminal).
ChainsEnd ==
    Quiescent =>
        \A e \in Ev : created[e] => (delivered[e] \/ term[e] \/ superseded[e])

\* One outcome per chain: an event that went out in a notification never also
\* gets a terminal saying it was withheld.
OneOutcome == \A e \in Ev : ~(delivered[e] /\ term[e])

\* "never repeats" (docs/alert-notifications.md): every notification carries
\* at least one event no earlier notification carried.
NeverRepeats == ~repeatPage

\* A recovery is announced only after its alert was: no "Resolved" page for a
\* fire nobody was paged about.
ResolveAfterFire == ~lateResolve

\* A page waits on a silence only while the silence holds: once it is
\* canceled, every event it still holds has a release coming.
HeldOnlyWhileSilenced ==
    silence = "canceled" =>
        \A e \in Ev : (q[<<e, "defer">>] /\ stamp[e] = 0) => released[e]

\* One terminal per chain: no chain gets a second notification_suppressed
\* row, which a reader would show as two outcomes.
OneTerminal == ~dupTerm

TypeOK ==
    /\ rule \in {"active", "paused", "deleted"}
    /\ \A e \in Ev : mem[e] \in {"none", "unflushed", "flushed"}
    /\ silence \in {"none", "active", "canceled", "over"}
=============================================================================
