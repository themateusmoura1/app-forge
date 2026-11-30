# AppForge flow

This document is the authoritative lifecycle for one-shot builds, existing-app iteration, autonomous RED repair, and terminal handoffs. `SKILL.md` owns activation and FAST/LOOP routing; this file owns lifecycle order and links the branch protocols that define their evidence.

## Design goals

1. **One-shot an app**: a single request produces a working, independently reviewed app with a verified Expo Go preview.
2. **Iterate safely**: small follow-ups run FAST; substantial follow-ups start a fresh LOOP run without inheriting old state.
3. **Autonomous repair**: a RED verdict feeds a complete findings packet back to the builder, which fixes and resubmits — the loop only surfaces to the human at GREEN, a cap, or an infrastructure limit.

## Actors and lanes

Every role's agent **and model** come from `forge.yaml` (see `forge-config.md`). The reviewer's model must differ from every builder model — the harness refuses to `init` otherwise, and session provenance must prove the actual model matched the requested one.

| Role | Default agent | Lane | May | Must never |
|---|---|---|---|---|
| Planner | Aiko (foreground) | request lane | write contract, init state, run intake, launch lanes, relay updates | install packages, build, edit candidate files, grade, wait synchronously |
| Frontend builder | Takumi | isolated | implement UI/UX, integrate assets, run builder checks, start preview | grade its own work, read reviewer sessions |
| Backend builder | Takumi | isolated | implement API/data/native layer, run builder checks | grade its own work, read reviewer sessions |
| Assets generator | (builder agent + image model) | short-lived step | generate logo, splash, intro animation | block the loop on style opinions |
| Reviewer | Satoru | isolated | author charter, judge evidence, score rubric, write packet | edit candidate files, write test infrastructure, read builder sessions |
| Device runner | non-model driver | ephemeral host | boot emulator, execute chartered journeys, capture raw evidence | judge, retry product failures |
| User | Mateus | phone | supply inspiration screenshots, optional final acceptance | — |

Single-builder runs (bug fixes, small features) collapse frontend/backend into one lane via the config.

Launch isolated lanes with explicit agent IDs, `context: "isolated"`, the project `cwd`, and compact task packets. Never substitute one shared session for independent roles. Keep the same reviewer, model, and frozen rubric across attempts of one run.

**Foreground timeout rule**: after `init` and builder launch, return a started status promptly. Keep local foreground work within the current five-minute cap; after a visible acknowledgement with confirmed receipt, yield a delegated Telegram/WhatsApp turn within 60–90 seconds. If delivery is unconfirmed, return a normal final instead. Never begin package install, prebuild, or Gradle/EAS build in the foreground; give isolated workers their own bounded limits.

## State: the single source of truth

All durable state lives under `$PROJECT_ROOT/appforge/`: `contract.md`, `progress.json`, `log.md`, `status-dashboard.html`, `reviews/`, and archived runs under `runs/<run-id>/`. Use the public `scripts/appforge.mjs` entry point via `node "$STATE_TOOL" ...` as defined in `../SKILL.md`; it adds the rendered-design gates around the internal state engine. Never hand-edit generated progress, logs, dashboards, route receipts, or design-gate records. The planner authors the contract and run config; reviewers and evidence helpers produce their assigned review artifacts. Every `init`/`update` refreshes generated state and sends a best-effort notification; notification failure never corrupts state.

Event vocabulary (pass exactly one per transition via `--event-type`): `run-initialized`, `run-configured`, `run-resumed`, `intake-started`, `intake-completed`, `assets-generated`, `build-started`, `build-completed`, `review-charter-started`, `runner-started`, `runner-completed`, `runner-failed`, `review-analysis-started`, `review-completed`, `review-value-recorded`, `preview-ready`, `evidence-recorded`, `handoff-delivered`, `handoff-acknowledged`, `blocked`, `completed`, `state-updated`. Represent each semantic transition with its own event — build completion is `build-completed`, not another generic in-progress message.

The state tool enforces the machine: it rejects build re-entry from an unresolved review, freezes success criteria after build starts, keeps a unique RED count per attempt, resets the displayed verdict to PENDING on a higher attempt, and fails handoffs closed unless the preview verification file is fresh.

## Flow A — one-shot a new app

1. **Route**: `route --route LOOP --create-root on` with the verbatim request.
2. **Onboard** (one grouped question, defaults pre-filled from `forge.yaml`): finish line with the rubric axes as criterion IDs, per-role models, caps (2 attempts / 2 REDs / 2 runner failures), ai-selected token budget, update style Simple. For a new app always include `ux-copy` as an axis, rendered-screen evidence, and a one-sentence product voice. Write the resolved config to `appforge/forge.yaml`.
3. **Intake** (when `intake.inspiration_screenshots` is `ask`): post `intake-started`, request inspiration screenshots through the update channel ("Send 1–5 screenshots of apps whose look you want, or reply `skip`"). Save replies under `appforge/inspiration/`, record `intake-completed` with the file list. Screenshots go into the frontend builder's and assets generator's task packets. Contract-writing is blocked until intake completes or the user skips.
4. **Contract**: write `appforge/contract.md` — promise, users, scope, constraints, acceptance checks, stop rule, evidence, budget, exclusions, product voice.
5. **Assets**: run the assets step before or in parallel with the first build — logo, splash screen, and intro animation generated with the configured image model, guided by the product voice and inspiration screenshots. Output to `appforge/assets/` and wire into `app.json`/splash config. Record `assets-generated`. Asset defects found in review are findings like any other; regeneration happens inside the normal fix loop.
6. **Init**:

   ```bash
   node "$STATE_TOOL" init --root "$PROJECT_ROOT" --route LOOP --preset one-shot-app --summary "<goal>" \
     --planner Aiko --builder Takumi --reviewer Satoru \
     --review-policy reviewer-owned-black-box --review-depth full \
     --success "<observable success>" --criteria-ids "functionality,design,originality,security,craft,ux-copy" \
     --required-evidence "Deterministic checks, verified Expo Go preview, device-run evidence, review packet" \
     --stop-rule "<end condition>" --max-attempts 2 --max-reds 2 --max-runner-failures 2 \
     --budget-mode ai_selected --token-limit 2500000 \
     --budget-note "Checkpoint at 1,500,000 active tokens; preserve the remainder for review and one bounded remediation" \
     --log-mode simple --notify on
   ```

7. **Scaffold + runner gate**: before scaffolding, contract the exact acceptance client (channel, platform, client version, supported SDK range, evidence URL, observation time). For the default Android Store Expo Go lane, pin Expo SDK 54 and scaffold with `expo-template-blank-typescript@sdk-54`; never use an unpinned latest template. Run `node "$APPFORGE_SKILL_DIR/scripts/check-expo-sdk.mjs" --root "$PROJECT_ROOT"` immediately after scaffolding, then `npx expo install --check`; record SDK, RN version, channel, and evidence. A different SDK requires a reviewed AppForge policy update backed by a successful open on the exact handset client. Run `scripts/check-emulator-host.mjs` before any Android SDK image download. If it fails, select the maintained GitHub-hosted runner or the truthful physical-phone fallback immediately; the feature builder must not attempt software-emulated AVD variants. Fail if the client pair is incompatible — typecheck/export/doctor cannot waive this.
8. **Shell design gate, then build**: launch the isolated frontend lane first for the bounded shell packet required by `design-gates.md`. Satoru evaluates it in fresh context using `ui-reviewer.md`. A shell RED returns to the frontend builder before broad implementation. Once GREEN, launch the remaining builder work — frontend/backend per config, with only the contract, scope, budget, owned folder, and verification commands. Planner posts `build-started`, sends the started update, and yields the foreground turn.
9. **Verify + review + fix loop**: see Flow C.
10. **Deliver**: on GREEN, run `node "$STATE_TOOL" verify --root "$PROJECT_ROOT"`, then `completed` with the verified preview URL.

Choose review depth using [Choose depth in review-efficiency.md](review-efficiency.md#choose-depth), which owns the risk-based selection and journey, copy-state, and time limits. New apps use `full`; existing-app work normally uses `targeted`, but high-risk or major cross-flow work also requires `full`.

## Flow B — iterate on an existing app

- **Small change** → FAST (see SKILL.md). No AppForge state beyond the route receipt and `route-close`.
- **Substantial change or "fix this bug autonomously"** → LOOP with `--review-policy reviewer-owned-black-box`. Select `--review-depth targeted|full` using [Choose depth in review-efficiency.md](review-efficiency.md#choose-depth), not merely whether the app already exists. Same cycle as Flow A minus scaffolding; the contract scopes review to the changed flow plus directly connected states.
- **User wants to test on his phone** → LOOP with `--review-policy user-device-acceptance`: focused checks, verified preview, 3–5-item numbered phone checklist via `human-test-handoff`, then all agents stop in `awaiting_user_test` (see `human-device-acceptance.md`). This path is opt-in, not the default — the default loop closes without human intervention.

Before creating any route receipt, check `appforge/progress.json`. Same objective → continue, or `resume` only when explicitly reopened after a stop. Unrelated objective → `new` only when the old run is terminal or the user explicitly approves archiving an active run. Never resume or overwrite an old run for unrelated work; see `run-lifecycle.md`. A run in build, review, blocked, or `awaiting_user_test` is an exclusive lock — do not queue another objective or restart the builder.

## Flow C — the autonomous fix loop

Per attempt N:

1. **Builder completes** → `build-completed`. Every completed candidate must have a fresh Expo Go link or a precise blocker before review begins.
2. **Deterministic preflight** (planner-orchestrated, minimal model spend): confirm volume free space, typecheck, focused tests, export, fixture gates, and maintained-runner compatibility. Before launching any configured model lane, run `scripts/probe-agent-auth.mjs --agent <agent>`; a route/profile status is not auth evidence. Before downloading local Android images, run `scripts/check-emulator-host.mjs`; an absent or inaccessible KVM device is a deterministic remote-runner/fallback decision, not a reason to try several software AVDs. Do not start a long builder or review lane while any preflight fails.
3. **Preview verification**:

   ```bash
   node "$APPFORGE_SKILL_DIR/scripts/verify-expo-preview.mjs" \
     --preview "<exp://...>" --candidate-revision "<full Git SHA>" \
     --project-root "$PROJECT_ROOT" \
     --output "$PROJECT_ROOT/appforge/reviews/preview-live.json"
   ```

4. **Final rendered-UI gate**: give Satoru the contract, exact candidate, calibrated score anchors, and rendered artifacts — never builder reasoning. Record a protocol-v2 final packet with `design-result`. Any failed criterion, hard check, major finding, or contract violation is RED and goes directly to the builder. Repeat the narrow screenshot pass until GREEN or the RED cap. **Do not write a device charter or start any emulator/device infrastructure before this gate is GREEN.**
5. **Device charter**: only after final UI GREEN, launch Satoru with contract, criteria, candidate revision, runnable target, and generic device vocabulary — never builder reasoning. Satoru writes the pre-source charter, reports its path and SHA-256, exits. Capture provenance immediately with `capture-review-session.mjs`.
6. **Device run**: the non-model runner executes the charter on the emulator and exits. No model session stays open while CI boots or runs. Validate the report (`validate-device-run.mjs`), then record:

   ```bash
   node "$STATE_TOOL" runner-result --root "$PROJECT_ROOT" \
     --file appforge/reviews/attempt-N-device-run.json \
     --classification pass|product-assertion|runner-infrastructure|emulator-boot|network-bootstrap \
     --evidence "<summary>"
   ```

   Only `pass` or `product-assertion` proceeds to device-evidence analysis. `emulator-boot` gets exactly one automatic retry. `runner-infrastructure` and `network-bootstrap` count no RED and launch no device-review charter or device-evidence analysis. They never suppress the independent rendered-design gate. After final design review completes, go to the runner-cap handoff (Flow D) — repair the harness as separate work, never inside the feature run.
7. **Device verdict**: relaunch the same reviewer with the frozen charter and raw evidence under the configured timeout. Require one complete packet (schema v2, under `appforge/reviews/`) containing a score (1–`scale`) for **every configured rubric axis** — never a first-issue stop. The **harness computes the verdict** from the scores: GREEN requires mean >= `green_mean` and every axis >= its floor; otherwise RED. The reviewer's opinion is recorded but the computed verdict is authoritative; a packet missing an axis is invalid. Record with `review-completed`, both provenance files, and `--success-status`.
8. **Branch**:
   - **GREEN** → `verify`, `completed`, done. Classify findings with `review-value`.
   - **RED at/over the cap** → handoff escalates to the user with the full findings; the loop stops.
   - **RED below the cap** → autonomous repair, with no user involvement. Every RED records `--rejection-summary`. Follow [AppForge review handoff](handoff.md) for the authoritative hash-bound packet delivery and builder-first acknowledgment procedure; do not start remediation before it completes. Builder resolves every finding ID; attempt N+1 begins. Pass 2 reuses the frozen charter: the same reviewer verifies the finding IDs plus a narrow regression sweep.

To allow longer autonomous runs, raise `--max-attempts` / `--max-reds` at onboarding or via `configure`. The loop degrades safely: every extra attempt still requires the full deterministic preflight and a verified preview, so a broken candidate cannot burn attempts silently.

## Flow D — terminal states and handoffs

Every terminal path ends with something the user can open, labelled truthfully. Never end on a bare blocker.

| Trigger | Command | Label | Then |
|---|---|---|---|
| GREEN + `verify` passes | `update --event-type completed` | done | close receipt (automatic) |
| RED cap reached | handoff `escalated` | findings + candidate | wait for user decision |
| Reviewer provider/quota limit | `reviewer-limit-handoff` | `UNREVIEWED` | builder finishes only the current frozen patch; verified preview; stop. No retries, no scheduled wake-ups |
| Runner infrastructure cap | `runner-cap-handoff` | `NOT DEVICE-REVIEWED` | verified preview; stop; repair harness separately |
| `user-device-acceptance` | `human-test-handoff` | `UNREVIEWED` until tested | `awaiting_user_test`; all agents stop |

For every terminal state that leaves a testable candidate, the foreground planner must send the origin conversation a fresh verified URL plus the appropriate checklist or findings. This includes `UNREVIEWED`, `NOT DEVICE-REVIEWED`, RED-cap, runner-cap, reviewer/provider-limit, and infrastructure-blocked outcomes once the rendered-design gate permits handoff. Never end the origin conversation on a bare blocker while a viable preview can be served.

All handoff commands require `--preview-verification-file` from a fresh `verify-expo-preview.mjs` run and the full candidate Git SHA. They set states that reject further loop updates until the user explicitly responds (`configure --resume on` after approval). If a tunnel expires before the user opens it, refresh and resend a new handoff — never claim a stale address is live. An SDK downgrade is candidate work (fresh revision); a dead tunnel is a relaunch of the same revision under the supervisor.

User replies to a handoff: `passed` → record success, close. Failed check → fresh scoped fix from that evidence (new attempt or new run per `run-lifecycle.md`). Unrelated request → use `new` only after explicit approval to archive the waiting nonterminal run; never overwrite it.

## Caps and budgets

- **max-attempts / max-reds** (default 2/2): hard stops for the autonomous loop. First RED is fully autonomous; the cap is where the human enters.
- **max-runner-failures** (default 2): infrastructure failures only; never counts REDs.
- **One-shot token ceiling** (`--budget-mode ai_selected`): 2,500,000 active tokens by default for a whole new app, with a planner checkpoint at 1,500,000. Active tokens are uncached input plus output; cached context is reported separately and never counted again. The ceiling is checked between model lanes and before remediation. It cannot interrupt an already-running provider turn, so describe it as a lane-boundary ceiling rather than an in-flight kill switch.
- **Empirical basis (2026-07-24)**: Interview Coach used about 806,000 active tokens; the Natsu Cards formal loop used about 1,920,000. Their mean is about 1,363,000. The 1.5M checkpoint tracks that observed average; the 2.5M ceiling leaves room for independent review and one bounded remediation that neither run completed.
- **AppForge weekly planning cap** (`APPFORGE_WEEKLY_TOKEN_LIMIT` or `--weekly-token-limit`): optional self-imposed cap. Show run budget as a percentage of it, labelled exactly "AppForge weekly planning cap".
- **Account usage**: the state tool fetches the authenticated ChatGPT/Codex weekly snapshot via `openclaw status --json --usage` (cached ~5 min). It is account telemetry only. Never derive one percentage from the other, never substitute one for a missing value; say "unavailable" plainly.

Example wording: `Run ceiling: 2,500,000 active tokens; checkpoint at 1,500,000. Cached context is tracked separately. This is enforced between lanes, not as an in-flight provider kill switch.` / `ChatGPT weekly usage: 28% used, as reported by OpenClaw.`

## Notifications

Two destinations are mandatory and independent:

- **LOOP update destination:** the dedicated LOOP topic. All automatic AppForge state and stage notifications go here. Before the first LOOP state command, the foreground planner pins the three `APPFORGE_UPDATE_*` variables to the configured LOOP channel, target, and topic. Source-chat metadata must never override them.
- **Origin handoff destination:** the conversation where the user requested the run. The foreground planner retains this route separately. Workers return a structured handoff packet to the planner instead of posting the user handoff themselves.
- The origin conversation receives only the brief launch acknowledgement and actionable user input or phone-test handoffs. The full live URL and checklist are sent there, not to the LOOP update topic.
- The LOOP topic receives progress, review, runner, cap, and blocker updates. Its terminal update may say that the user handoff is ready or delivered, but omits the test URL and checklist.

Semantic and idempotent: the state tool fingerprints the last delivered event and suppresses identical resends (`--force-notify on` only for intentional reminders). `evidence-recorded` updates the dashboard silently; use `preview-ready` when there is something to open. **Simple** mode (recommended): what happened, what happens next, whether the user must act. **Detailed** adds structured fields, never raw transcripts. Stop and blocker alerts must be actionable in either mode.

Environment:

| Variable | Purpose | Default |
|---|---|---|
| `APPFORGE_UPDATE_CHANNEL` | update channel | `telegram` |
| `APPFORGE_UPDATE_TARGET` | channel/group target | falls back to `LOOP_GROUP_ID` |
| `APPFORGE_UPDATE_THREAD` | optional topic/thread | falls back to `LOOP_TOPIC_ID` |
| `OPENCLAW_BIN` | OpenClaw executable | `openclaw` |
| `APPFORGE_NOTIFY_SCRIPT` | notification helper override | workspace `send-loop-update.sh`, else bundled |
| `APPFORGE_WEEKLY_TOKEN_LIMIT` | self-imposed planning cap | unset |
| `APPFORGE_CHATGPT_USAGE` | `off` disables usage checks | on |
| `APPFORGE_CHATGPT_USAGE_CACHE_MS` | usage cache duration | 5 min |
| `APPFORGE_NOTIFY_DRY_RUN` | `1` tests wiring without sending | unset |

Use `--notify off` only for explicit private work or deterministic tests.

## Review value ledger

After each verdict, record `review-value` using [Measure value in review-efficiency.md](review-efficiency.md#measure-value), which owns the classification counts, separate verified-fix count, and five-review usefulness threshold.
