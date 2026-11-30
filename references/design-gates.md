# Rendered-design gates

Rendered UI review and device review prove different things. Run UI review first even when Android infrastructure is available. The enforced reviewer behavior and score anchors are in `ui-reviewer.md`.

## Protocol-v2 packet

Satoru writes JSON under `appforge/reviews/`. This abbreviated shell example shows every required field:

```json
{
  "schemaVersion": 2,
  "reviewProtocol": "independent-ui-v2",
  "stage": "shell",
  "candidateRevision": "<40-char Git SHA>",
  "reviewer": { "agent": "satoru", "model": "anthropic/claude-opus-5" },
  "inspection": {
    "mode": "rendered-packet",
    "independentContext": true,
    "builderReasoningRead": false,
    "artifacts": ["appforge/build/rendered/attempt-1-shell/360-light-default.png"]
  },
  "scores": {
    "design": 4,
    "originality": 4,
    "craft": 4,
    "functionality": 4,
    "ux-copy": 4
  },
  "criteria": [
    { "id": "design", "score": 4, "status": "pass", "evidence": "The hierarchy and identity remain coherent across the inspected destinations." }
  ],
  "designerPerspective": {
    "currentDesignRead": "A quiet editorial reading journal built around the visual language of books.",
    "strongestDecision": "The typographic cover system gives the product a specific identity without adding ornamental UI.",
    "weakestDecision": "Tall empty states leave the core composition stranded near the top of the viewport.",
    "proposedDirection": "Preserve the editorial thesis while using the extra vertical space to create more deliberate, balanced compositions.",
    "priorityChanges": [
      {
        "area": "Empty-state composition",
        "recommendation": "Optically center the explanatory group within the available content region.",
        "rationale": "This preserves the restrained system while making tall phones feel intentionally composed.",
        "scoreImpact": "advisory"
      }
    ],
    "tasteBoundary": "The spacing weakness affected craft; preferring a more decorative illustration style did not affect the score."
  },
  "hardChecks": [
    { "id": "render-integrity", "criterionId": "craft", "status": "pass", "evidence": "No clipping or overlap is visible at either width or large text." }
  ],
  "screens": {
    "inspirationCompared": true,
    "captures": [
      {
        "path": "appforge/build/rendered/attempt-1-shell/360-light-default.png",
        "width": 360,
        "mode": "light",
        "state": "default",
        "destination": "Library",
        "largeText": false
      }
    ]
  },
  "findings": [
    {
      "id": "UI-001",
      "severity": "major",
      "criterionId": "craft",
      "blocking": true,
      "contractViolation": true,
      "observed": "The composer is clipped at the lower viewport edge with large text.",
      "requiredCorrection": "Keep the complete composer and border inside the safe viewport.",
      "acceptanceCheck": "At 360px large text, every line and all four borders are visible.",
      "screenshots": ["appforge/build/rendered/attempt-1-shell/360-light-default.png"]
    }
  ]
}
```

The real packet contains one `criteria` entry for every required score axis, the complete `designerPerspective`, every hard check for its stage, and captures covering 360px, 412px, light, dark, large text, `default`, `empty`, and `primary-action`. Final packets also include `cross-screen-coherence`; packets with supplied inspiration include `inspiration-translation` and `screens.inspirationCompared: true`.

Record shell and final packets with:

```bash
node "$STATE_TOOL" design-result --root "$PROJECT_ROOT" --stage shell \
  --file appforge/reviews/attempt-N-shell-design.json \
  --candidate-revision "<full Git SHA>"

node "$STATE_TOOL" design-result --root "$PROJECT_ROOT" --stage final \
  --file appforge/reviews/attempt-N-final-design.json \
  --candidate-revision "<full Git SHA>"
```

The wrapper validates the exact configured reviewer/model, independent-context declaration, local inspected artifacts, screen coverage, criterion evidence, professional designer perspective, hard checks, actionable findings, and candidate SHA. It computes the default-FAIL verdict and stores a hash-bound result plus unique-packet history in `appforge/design-gates.json`. Schema-v1 score-only GREENs are invalid for device work and handoff. Unique UI RED packets count against `caps.max_reds`; at the cap, another automated `build-started` is rejected.

## Truth boundary

- GREEN means the supplied renders pass every visual threshold and hard check under protocol v2.
- The stored designer perspective explains Satoru's professional design read and preferred direction. Items marked advisory are feedback, not hidden gate conditions.
- It does not prove touch behavior, keyboard behavior, native safe areas, accessibility traversal, persistence, crash freedom, or the native runtime.
- Device charter, emulator, physical-device, device-analysis, verification, and terminal-handoff events fail closed until the exact candidate's required UI gates are GREEN.
- For a new `one-shot-app` run, both shell and final gates are required. A legacy completed candidate must receive a fresh v2 final review; do not waste a review turn replaying an ordering-only shell after broad implementation already occurred.
- Runner infrastructure failure cannot suppress or weaken UI review.
