# forge.yaml — schema and validation

The run config is the contract between the user, the skill (interface), and the harness (enforcement). The skill *proposes* a config from the user's prompt; the harness *validates and enforces* it. Nothing in prompts overrides a failed validation.

## Resolution order

1. `$PROJECT_ROOT/appforge/forge.yaml` (per-run, written at onboarding)
2. Bundled default `templates/forge.yaml`
3. CLI flags passed through `node "$STATE_TOOL" ...` override individual fields (`--reviewer-model`, `--max-attempts`, ...). Use the public entry point defined in `../SKILL.md`, not the internal state engine.

## Validation rules (harness-enforced, fail closed)

1. **Model diversity**: `roles.reviewer.model` must differ from `roles.frontend.model` and `roles.backend.model`. This is what makes reviews unbiased — a convention becomes a guarantee. `init` refuses to start otherwise.
2. **Role isolation**: every role has a distinct agent id except that `frontend`/`backend` may share one agent for single-builder runs, and `assets` may reuse a builder agent. The reviewer agent never matches any builder agent.
3. **Rubric sanity**: `green_mean <= scale`, `axis_floor <= scale`, at least one axis, axes are stable lowercase ids. Per-axis floors (like `design_floor` or `security_floor`) apply to the named axis and must be >= `axis_floor`. New UI runs configure `design`, `originality`, `craft`, and `functionality` at a floor of 4/5; add `ux-copy` when copy is part of the surface.
4. **Caps**: positive integers; `max_reds <= max_attempts`.
5. **Delivery**: `artifact` must be an exact channel. The default `expo-go-store` + `android` lane is pinned to Expo SDK 54, the last handset-proven baseline. Run `node "$APPFORGE_SKILL_DIR/scripts/check-expo-sdk.mjs" --root "$PROJECT_ROOT"` immediately after scaffolding and require `verify-expo-preview.mjs --project-root ...` before handoff; both fail closed on any package or manifest mismatch. A different SDK requires a reviewed policy update backed by a successful open on the exact handset client. npm `latest`, Expo web metadata, export success, and HTTP 200 are not handset evidence.
6. **Intake**: `ask` blocks contract-writing until the intake step completes or the user explicitly skips.
7. **Budget accounting**: `budget.tokens` is the lane-boundary active-token ceiling. Active means uncached input plus output; provider cache reads are reported separately. New one-shot apps default to 2,500,000, with a planner checkpoint at 1,500,000.

## Verdict computation

There are two distinct computed verdicts:

1. The rendered-UI gate uses `independent-ui-v2`. It always measures Anthropic's four UI criteria (`design`, `originality`, `craft`, and visual `functionality`) plus configured `ux-copy`, and requires a structured professional `designerPerspective`. GREEN requires the mean and every floor, every criterion and hard check to pass, and no blocking/contract/critical/major finding. Advisory taste notes are stored but are not hidden gate conditions. See `ui-reviewer.md`.
2. The later device-evidence packet scores every configured run axis, including nonvisual axes such as security or data safety.

The device reviewer scores every configured axis in its review packet (schema v2 + `scores` block):

```json
"scores": {
  "functionality": 5,
  "design": 4,
  "originality": 4,
  "security": 4,
  "craft": 4,
  "ux-copy": 3
}
```

The **harness** — not the reviewer — computes the verdict:

- GREEN: mean >= `green_mean` AND every axis >= its floor
- RED: otherwise
- The reviewer's own GREEN/RED opinion is recorded but the computed verdict is authoritative. A packet missing any configured axis is invalid and blocks the verdict.

Score arithmetic never overrides an explicit UI hard-check failure or blocking visual finding. The loop ends only when the relevant computed gate clears its complete bar; otherwise the full packet returns to the builders.

## Role → lane mapping

| Config role | Lane | Receives |
|---|---|---|
| planner | foreground (OpenClaw request lane) | user prompt, config, state |
| frontend | isolated builder lane | contract, inspiration screenshots, assets output, UI scope |
| backend | isolated builder lane | contract, API/data/native scope |
| reviewer | isolated review lane | contract, criteria, candidate revision — never builder sessions |
| assets | short-lived generation step | product voice, app name, inspiration screenshots |

Single-builder runs (small apps, bug fixes) set `frontend` and `backend` to the same agent/model; the harness then launches one builder lane with the combined scope.

## Model control

`roles.*.model` is passed to the OpenClaw agent launch for that lane. The harness records the requested model, and `capture-review-session.mjs` verifies the *actual* provider/model in the session provenance. A mismatch between requested and actual reviewer model invalidates the verdict — requested diversity must be proven diversity.

Before a lane starts, run `scripts/probe-agent-auth.mjs --agent <agent>`. This performs a minimal real turn and requires a semantic receipt. Static route/profile status is advisory only; a successful OpenClaw status command cannot waive a failed real-turn probe.
