# Review efficiency and proof

Rendered UI review happens before device review. On a UI RED, fix blocking findings and the weakest score first. The next UI pass reuses hash-identical evidence, rechecks every prior finding ID, renders changed screens, and runs only the directly connected visual regression set. Do not spend emulator time or regenerate a broad matrix merely to confirm an isolated visual correction.

Read this only for `reviewer-owned-black-box`, whether it is a new-app run or an existing-app LOOP selected for independent review. Use `human-device-acceptance.md` only when the run is explicitly configured as `user-device-acceptance`. The goal here is independent behavioural judgment with the smallest useful model surface. The rendered-design gates in `design-gates.md` are separate and still run when device infrastructure is unavailable.

## Choose depth

- `targeted` is the default for an existing-app independent review or another explicitly bounded device review: combine related checks into three to five user journeys, inspect at most 24 changed or directly connected copy states, and cap both device execution and Satoru evidence analysis at 15 minutes.
- AI behaviour alone does not make an existing-app review `full`; use focused contract tests for model boundaries and one representative rendered journey.
- `full` is reserved for a new app, auth/privacy/data-loss/payment risk, destructive migration, or a genuinely major cross-flow redesign: at most 12 journeys, 80 copy states, and 25 minutes.
- Deterministic tests cover combinatorics. Do not ask Satoru to narrate dozens of cases already proven by table-driven tests.

Configure the selected depth with `node "$STATE_TOOL" init|configure --review-depth targeted|full`, using the public entry point defined in `../SKILL.md`. Spawn the final reviewer turn with the matching hard worker timeout. A planning-token estimate is not a timeout.

## Preflight and launch bounded lanes

Before the charter turn, follow the preflight, independence boundary, and
bounded runner policy in [Reviewer-owned device testing](reviewer-device-testing.md).
That file owns runner readiness, allowed feature additions, failure/retry and
phone-fallback handling, journey isolation, viewport interaction, and diagnostic
capture. Keep rendered-design review ahead of device work; runner failure never
waives the UI gate.

Launch every bounded model lane with `scripts/run-agent-lane.sh`, not a finite `openclaw agent --timeout` call. The latter can time out at the client and start a fresh embedded fallback while the accepted Gateway run continues, creating duplicate writers and misleading stall signals. The launcher sets OpenClaw's internal timeout to zero and uses an outer process deadline whose signal bridge requests `chat.abort` for the accepted run; no fallback lane is started.

## Prove reviewer identity

After each Satoru turn, require the response to report the written artifact path and exact SHA-256. Capture the actual OpenClaw session:

```bash
node "$APPFORGE_SKILL_DIR/scripts/capture-review-session.mjs" \
  --root "$PROJECT_ROOT" --attempt 1 --phase charter \
  --session-key "<actual Satoru session key>" \
  --artifact appforge/reviews/attempt-1-charter.json \
  --candidate-revision "<full candidate SHA>"
```

Repeat with `--phase verdict` and `attempt-1.json`. The capture reads the configured Satoru session registry and session transcript, records provider/model/runtime/usage, and proves that the session reported the exact artifact hash. Do not create or edit these records by hand.

State accepts a verdict only when both provenance files validate. A packet whose JSON merely says `"reviewer": "Satoru"` is not independent proof.

## Record runner classification

```bash
node "$STATE_TOOL" runner-result --root "$PROJECT_ROOT" \
  --file appforge/reviews/attempt-1-device-run.json \
  --classification pass \
  --evidence "All bounded journeys and sanity axes completed"
```

Allowed failures are `product-assertion`, `runner-infrastructure`, `emulator-boot`, and `network-bootstrap`. Only `pass` or `product-assertion` may precede `review-analysis-started`.

## Measure value

After the verdict and once known-before-review status is clear, classify every finding exactly once:

```bash
node "$STATE_TOOL" review-value --root "$PROJECT_ROOT" --attempt 1 \
  --unique-material 2 --already-known 1 --infrastructure 0 \
  --false-positive 0 --fixes-verified 3 \
  --notes "Two user-visible defects escaped builder checks"
```

The four classification counts (`--unique-material`, `--already-known`, `--infrastructure`, and `--false-positive`) must sum to the packet's findings total, with each finding classified exactly once. `--fixes-verified` is a separate count of verified fixes, not a fifth classification: it may overlap those categories and must not exceed the findings total. All five counts must be non-negative integers. Usage telemetry is stored with a reliability flag; cached context is shown separately from active tokens, and inconsistent provider counters are never presented as exact cost.

Review is paying for itself when it repeatedly finds material defects that were not already known and causes verified fixes. If five comparable reviews produce no unique major or critical catch, default that class of work to deterministic checks plus targeted review only when the user explicitly requests it.
