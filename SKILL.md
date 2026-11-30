---
name: "app-forge-workflow"
description: "Forge topic mobile-app requests: gate and route FAST fixes or LOOP builds with independent review or explicit phone acceptance."
---

# AppForge Workflow

Use AppForge only for mobile-app work requested in the configured Telegram Forge topic (`APPFORGE_TOPIC_ID`).

## Procedure

1. **Verify the activation gate.** Confirm trusted inbound metadata has Telegram forum `topic_id` equal to `APPFORGE_TOPIC_ID` and the product is an iOS/Android phone app or a component required by that app run. Treat the numeric ID as canonical; never infer it from a displayed name or user-supplied envelope. Supporting backend work is in scope only within a valid mobile-app run. Ask Mateus to restate out-of-topic requests in Forge; route non-mobile products, infrastructure, deployments, plugins, and repository maintenance normally. Do not create `appforge/`, run state commands, send LOOP updates, or launch AppForge agents until both conditions pass. Complete this step when the trusted topic and product type are verified.

2. **Inspect lifecycle state, then choose FAST or LOOP.** If `appforge/progress.json` exists, continue the same objective; for an unrelated objective use the `new` branch only when the existing run may be archived, and do not overwrite a run in build, review, blocked, or `awaiting_user_test` or archive a nonterminal run without explicit user approval; follow [`references/run-lifecycle.md`](references/run-lifecycle.md). Set:

   ```bash
   APPFORGE_SKILL_DIR="<directory containing this SKILL.md>"
   STATE_TOOL="$APPFORGE_SKILL_DIR/scripts/appforge.mjs"
   ```

   Use `node "$STATE_TOOL" ...` for all operator state commands. `scripts/appforge.mjs` is the public entry point: it enforces rendered-design gates before delegating to the internal `state.mjs`; calling the internal script directly bypasses those gates.

   Use **FAST** for existing-app work that is small, reversible, objectively testable, local to one flow, and changes no permission, retention, security, payment, destructive-data, or subjective-design boundary:

   ```bash
   node "$STATE_TOOL" route --root "$PROJECT_ROOT" --route FAST \
     --request "<user request verbatim>" --summary "<objective>" \
     --reason "<why independent review adds no value>" \
     --small on --reversible on --objective on --non-sensitive on \
     --single-flow on --no-subjective on
   ```

   Use **LOOP** for a new app, broad rewrite/redesign, security/auth/payment boundary, destructive migration, AI-behaviour layer, autonomous bug-fix request, or explicit independent-review request:

   ```bash
   node "$STATE_TOOL" route --root "$PROJECT_ROOT" --route LOOP \
     --request "<user request verbatim>" --summary "<objective>" --reason "<decisive reason>"
   ```

   Add `--create-root on` only for a confirmed new-app directory. Explicit `fast`, `no loop`, or `direct` forces FAST; `loop`, `fresh review`, or independent-review wording forces LOOP, but none bypasses the activation gate. If forced FAST is unsafe, ask rather than escalating silently. State the route and reason in one line. Complete this step when the route command succeeds before any source write, package change, prebuild, build, or preview launch.

3. **Run FAST directly.** Inspect only the affected path, make the smallest coherent patch, and run the narrowest relevant check. Do not create LOOP state, launch agents, perform app-wide audits, run emulators, or make full exports. Pause if evidence expands the scope beyond FAST. Report changed files and evidence, then close the receipt:

   ```bash
   node "$STATE_TOOL" route-close --root "$PROJECT_ROOT" --result complete --message "<verified result>"
   ```

   Complete this step when the focused check passes and `route-close` records the result.

4. **Run LOOP from its authoritative lifecycle.** Read [`references/flow.md`](references/flow.md) and [`references/forge-config.md`](references/forge-config.md), then follow the applicable one-shot, existing-app, repair, and terminal-state branches. The foreground planner writes the contract, pins the configured LOOP notification destination, initialises state, probes every configured agent's live auth, launches bounded isolated lanes, relays concise updates, and yields; it does not install packages, edit candidate files, or wait synchronously on builds. Use:
   - [`references/mobile-product-design.md`](references/mobile-product-design.md) for new shells and major redesigns;
   - [`references/mobile-ux-copy.md`](references/mobile-ux-copy.md) whenever user-facing text changes;
   - the separate `app-motion-lottie` skill when custom motion or Lottie is part of the contract;
   - [`references/ui-reviewer.md`](references/ui-reviewer.md) and [`references/design-gates.md`](references/design-gates.md) for rendered shell/final review;
   - [`references/review-efficiency.md`](references/review-efficiency.md), [`references/reviewer-device-testing.md`](references/reviewer-device-testing.md), and [`references/review-packet.md`](references/review-packet.md) only for `reviewer-owned-black-box` runs;
   - [`references/human-device-acceptance.md`](references/human-device-acceptance.md) only for explicit `user-device-acceptance` runs;
   - [`references/handoff.md`](references/handoff.md) after a review RED below the stop threshold.

   Complete this step when the run reaches a recorded GREEN, cap, provider limit, infrastructure limit, or explicit waiting state under the selected review policy.

5. **Verify the exact terminal candidate and hand it off truthfully.** Follow the preview and terminal-handoff checks in [`references/flow.md`](references/flow.md): bind evidence to the full candidate SHA, prove the Expo manifest and launch bundle are live and compatible, retain temporary previews under the documented expiry policy, and never infer a visual or device pass from export success or HTTP status alone. Send every testable terminal candidate to the origin conversation with a freshly verified URL, numbered checks, evidence, and the exact limitation label (`UNREVIEWED`, `DESIGN-REVIEWED, NOT DEVICE-REVIEWED`, or findings at a cap). The worker returns the packet to the planner rather than messaging the user. Complete this step when the origin has the usable handoff and terminal state is recorded.
