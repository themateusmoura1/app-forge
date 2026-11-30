# AppForge run lifecycle

Treat each independent objective as a separate run. A new feature must not
inherit the attempts, RED count, verdict, contract, or token plan of an older
objective in the same project.

The active run is an exclusive project lock. While it is in build, review,
blocked, or `awaiting_user_test`, do not reconfigure it to absorb another bug or
start another builder on the same attempt. The state tool rejects build re-entry
from an unresolved review and freezes success criteria after build starts.

Every temporary preview is owned by a persistent user service and a 72-hour
expiry timer. Schedule it with `scripts/schedule-preview-expiry.mjs`; record the
exact preview service and project root. Expiry stops that service only and marks
an `awaiting_user_test` preview expired without changing the candidate,
acceptance checklist, or review truth. Refreshing the same candidate through
`human-test-handoff` replaces the address and resets verification to live.

## Choose the operation

- Use `update` for another stage or attempt of the same objective.
- Use `resume` only when the user explicitly reopens the same stopped
  objective.
- Use `new` for an unrelated objective only after checking the old run's status.
  Terminal runs archive normally; a nonterminal run requires explicit user
  approval and `--archive-active on`. Pass the current request and routing
  reason so the command validates the new route, archives the old run, then
  creates a fresh receipt and clean active state atomically.
- Use `archive` when retiring a run without starting another one yet.
- Use `route` and then `init` when the project has no active `progress.json`.

Terminal `complete` and `stopped` runs archive normally. Archiving any other
status requires explicit user approval and `--archive-active on`.

For an existing-app LOOP, follow the review policy recorded in `forge.yaml`: `reviewer-owned-black-box` runs the independent rendered and device review, while the explicit `user-device-acceptance` branch finishes with `human-test-handoff`. Reviewer provider exhaustion uses `reviewer-limit-handoff`. The two handoff paths become `awaiting_user_test` with verdict `UNREVIEWED`; no further update is accepted until explicit user feedback and `configure --resume on`. A separate request needs explicit approval to archive that waiting run before `new`; never overwrite it.

If the device runner reaches its infrastructure-failure cap, the run becomes
`blocked` with no product RED. Resume the same objective only after explicit
approval by raising the cap, for example `configure --resume on
--max-runner-failures 3`. Prefer a dedicated maintained-runner repair before
resuming; never spend a Satoru turn on incomplete evidence.

## Archive only

```bash
node "$STATE_TOOL" archive --root "$PROJECT_ROOT" \
  --run-id "2026-07-13-yohaku-brand-migration" \
  --archive-reason "Preserve the stopped branding run before unrelated work"
```

The command copies every active AppForge artifact to
`appforge/runs/<run-id>/`, hashes every file into `manifest.json`, verifies the
temporary archive, atomically renames it into place, verifies it again, and
only then removes the active copies. A cleanup failure leaves the verified
archive intact.

Verify the archive again at any time:

```bash
node "$STATE_TOOL" verify-archive --root "$PROJECT_ROOT" \
  --run-id "2026-07-13-yohaku-brand-migration"
```

## Archive and start a fresh run

Pass normal `init` fields plus the archive metadata:

```bash
node "$STATE_TOOL" new --root "$PROJECT_ROOT" \
  --run-id "2026-07-13-previous-objective" \
  --archive-reason "Start an independent feature run" \
  --route LOOP --request "<current user request verbatim>" \
  --reason "<decisive LOOP reason>" --preset custom --summary "<new goal>" \
  --planner Aiko --builder Takumi --reviewer Satoru \
     --success "<new observable success>" --criteria-ids "<new-criterion-ids>" \
     --required-evidence "<new evidence>" --stop-rule "<new stop rule>" \
     --max-attempts 2 --max-reds 2 --max-runner-failures 2 --token-limit 30000 \
     --review-policy user-device-acceptance --review-depth human \
  --weekly-token-limit "<optional AppForge weekly planning cap or unknown>" \
  --budget-mode ai_selected --budget-note "<new rationale>" \
  --log-mode simple --notify on
```

`new` validates the proposed run before it archives anything. The new active
state and route receipt start at attempt 0 with zero REDs, a PENDING verdict,
an idle device runner, an idle handoff, an empty review-value ledger, and their
own contract. The `runs/` history remains outside the active state.

## Start when no active run exists

Create the receipt before the contract or candidate changes:

```bash
node "$STATE_TOOL" route --root "$PROJECT_ROOT" --route LOOP \
  --request "<current user request verbatim>" --summary "<stable objective>" \
  --reason "<decisive LOOP reason>"
```

After onboarding fields are confirmed, write the contract and run `init` with
the exact same `--route` and `--summary`. `init` fails closed when the receipt
is missing, closed, or does not match. A completed FAST route must be closed
with `route-close`; terminal LOOP state closes its receipt automatically.

Run IDs use 3–80 lowercase letters, numbers, or hyphens and are immutable. An
existing run ID is never overwritten.
