# AppForge review packet

Use this for every `reviewer-owned-black-box` LOOP. [human-device-acceptance.md](human-device-acceptance.md) applies only to an explicitly configured `user-device-acceptance` run and does not create the device charter or device-verdict packet described here. That branch still requires the independent rendered-UI packet defined in [design-gates.md](design-gates.md). The reviewer may write charters, packets, and evidence inside `appforge/reviews/` but must not edit candidate files.

## Rule

Complete the entire configured acceptance checklist and reviewer-owned
black-box pass before choosing a verdict. Builder-authored tests and evidence
may supplement independent execution but cannot replace it.

Read `run.acceptanceCriteria` and `run.reviewPolicy` from
`appforge/progress.json`. Reviewer-owned LOOPs require schema version 2.

If the run creates or changes user-facing text, read `mobile-ux-copy.md`, ensure
the contract includes a product voice and a copy criterion such as `ux-copy`,
and list the affected rendered states in the charter before source review.

Before reading candidate source or builder-authored tests, write
`appforge/reviews/attempt-N-charter.json`:

```json
{
  "schemaVersion": 1,
  "attempt": 1,
  "reviewer": "Satoru",
  "createdBeforeSourceReview": true,
  "testData": "synthetic",
  "copyScope": ["onboarding", "save-error", "permission-denied"],
  "journeys": [
    { "id": "primary-entry", "goal": "Complete the main user promise from launch" }
  ],
  "sanityAxes": [
    "launch-navigation",
    "primary-journey",
    "input-keyboard",
    "persistence-relaunch",
    "permissions-denial",
    "offline-errors",
    "loading-empty",
    "crash-runtime"
  ]
}
```

Then write `appforge/reviews/attempt-N.json`:

```json
{
  "schemaVersion": 2,
  "attempt": 1,
  "reviewer": "Satoru",
  "coverage": "complete",
  "scores": {
    "functionality": 5,
    "design": 4,
    "originality": 4,
    "security": 4,
    "craft": 4,
    "ux-copy": 3
  },
  "blackBox": {
    "owner": "Satoru",
    "independentExecution": true,
    "sourceReviewStartedAfterBlackBox": true,
    "testData": "synthetic",
    "environment": "Android API 35 emulator with Expo Go 54",
    "deviceRun": {
      "runner": "appforge-device-runner",
      "path": "appforge/reviews/attempt-1-device-run.json",
      "sha256": "<sha256 of the validated deterministic report>"
    },
    "charter": {
      "path": "appforge/reviews/attempt-1-charter.json",
      "sha256": "<sha256 of the exact charter file>"
    },
    "journeys": [
      { "id": "primary-entry", "status": "pass", "evidence": "Observed result and artifact" }
    ],
    "sanity": [
      { "id": "launch-navigation", "status": "pass", "evidence": "Observed result" },
      { "id": "primary-journey", "status": "pass", "evidence": "Observed result" },
      { "id": "input-keyboard", "status": "pass", "evidence": "Observed result" },
      { "id": "persistence-relaunch", "status": "pass", "evidence": "Observed result" },
      { "id": "permissions-denial", "status": "waived", "evidence": "No runtime permission exists in this app" },
      { "id": "offline-errors", "status": "pass", "evidence": "Observed result" },
      { "id": "loading-empty", "status": "pass", "evidence": "Observed result" },
      { "id": "crash-runtime", "status": "pass", "evidence": "Logcat contains no crash or ANR" }
    ],
    "artifacts": [
      { "type": "screenshot", "path": "<artifact path>", "evidence": "What it proves" },
      { "type": "logcat", "path": "<artifact path>", "evidence": "What it proves" }
    ],
    "limitations": ["Headless emulator does not prove acoustic microphone input"]
  },
  "criteria": [
    { "id": "runtime", "status": "pass", "evidence": "Independent observed result" },
    { "id": "data-safety", "status": "fail", "evidence": "Exact reproduction" }
  ],
  "findings": [
    {
      "id": "F-001",
      "severity": "critical",
      "criterionId": "data-safety",
      "summary": "One concise defect statement",
      "evidence": "File/line, command output, screenshot, or reproduction",
      "requiredFix": "Observable condition that resolves this finding"
    }
  ]
}
```

## Requirements

- Match configured criterion IDs exactly once; use `pass`, `fail`, or `waived`.
- Include one integer score from 1 through the configured scale for every
  configured rubric axis, with no missing or extra axes. `state.mjs` computes
  the authoritative GREEN/RED result from the mean and floors; `--verdict`
  records the reviewer's opinion only.
- Include the validated deterministic device-run report and its SHA-256. Satoru
  authors the charter and verdict, but does not author or debug the runner.
- Match charter journey IDs exactly. Use `pass`, `fail`, or `blocked` for journeys.
- Include all eight sanity axes exactly. Launch/navigation, primary journey, and
  crash/runtime cannot be waived.
- Use synthetic data. Never put personal journal content in model or test evidence.
- When copy is in scope, match the charter's `copyScope` with rendered evidence.
  Review comprehension, accuracy, voice, consistent vocabulary, recovery text,
  accessibility, and fit. Do not substitute a source-string scan for screenshots
  or fail wording on reviewer taste alone.
- GREEN requires every non-waived black-box check to pass, plus at least one
  reviewer-owned visual artifact and one runtime artifact.
- A missing runnable environment is `blocked` and must fail a relevant criterion;
  it is never an inferred pass.
- A harness-computed RED requires at least one failed criterion and finding.
  Harness-computed GREEN requires no failed criterion or critical finding.
- Use stable finding IDs and batch every material issue before returning RED.
- Keep evidence factual; exclude private chain-of-thought and builder reasoning.
- End both the charter and verdict responses by reporting the exact artifact
  path and SHA-256. Aiko captures the actual Satoru sessions with
  `scripts/capture-review-session.mjs`; never author provenance JSON manually.

## Reviewer session proof

Before state records the verdict, capture both Satoru turns:

```bash
node "$APPFORGE_SKILL_DIR/scripts/capture-review-session.mjs" \
  --root "$PROJECT_ROOT" --attempt N --phase charter \
  --session-key "<Satoru charter session key>" \
  --artifact appforge/reviews/attempt-N-charter.json \
  --candidate-revision "<full candidate SHA>"

node "$APPFORGE_SKILL_DIR/scripts/capture-review-session.mjs" \
  --root "$PROJECT_ROOT" --attempt N --phase verdict \
  --session-key "<Satoru verdict session key>" \
  --artifact appforge/reviews/attempt-N.json \
  --candidate-revision "<full candidate SHA>"
```

Pass the resulting `attempt-N-charter-session.json` and
`attempt-N-verdict-session.json` to `node "$STATE_TOOL" update` (the public entry point defined in `../SKILL.md`) through
`--charter-provenance-file` and `--review-provenance-file`. The validator checks
the live configured-reviewer registry, provider/model/session identity, session
file hash, candidate revision, artifact path, and artifact SHA-256.

## Pass 2

Use the same reviewer, model, charter, and frozen rubric. Verify every prior
finding ID, affected criteria, and a narrow regression sweep. Add a new finding
only when remediation caused it or pass 1 missed a material contract/safety
defect. Do not begin until the builder acknowledges the exact pass-1 packet
SHA-256 as described in `handoff.md`.
