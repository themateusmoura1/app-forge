import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { spawnSync as runTestProcess } from "node:child_process";

const wrapper = resolve(new URL("./appforge.mjs", import.meta.url).pathname);
const root = mkdtempSync(resolve(tmpdir(), "appforge-design-gate-"));
mkdirSync(resolve(root, "appforge", "reviews"), { recursive: true });
mkdirSync(resolve(root, "appforge", "inspiration"), { recursive: true });
mkdirSync(resolve(root, "renders"), { recursive: true });

const candidate = "a".repeat(40);
const progress = {
  run: { preset: "one-shot-app", requiredEvidence: "shell and final rendered packets", stop: { maxReds: 2 } },
  intake: { files: ["appforge/inspiration/01.jpg"] },
  previewVerification: { candidateRevision: candidate },
  forgeConfig: {
    resolved: {
      roles: { reviewer: { agent: "satoru", model: "anthropic/claude-opus-5" } },
      caps: { max_reds: 2 },
      review: {
        rubric: {
          axes: ["functionality", "creativity", "craft", "ux-copy"],
          scale: 5,
          green_mean: 4,
          axis_floor: 3,
          design_floor: 4,
          originality_floor: 4,
          craft_floor: 4,
          functionality_floor: 4,
          ux_copy_floor: 4
        }
      }
    }
  }
};
writeFileSync(resolve(root, "appforge", "progress.json"), JSON.stringify(progress));
writeFileSync(resolve(root, "appforge", "inspiration", "01.jpg"), "inspiration", { flag: "w" });
const innerState = resolve(root, "inner-state.mjs");
writeFileSync(innerState, "process.exit(0);\n");

const captures = [
  { path: "renders/360-light-default.png", width: 360, mode: "light", state: "default", destination: "Library", largeText: false },
  { path: "renders/412-dark-empty.png", width: 412, mode: "dark", state: "empty", destination: "Memory", largeText: false },
  { path: "renders/360-dark-primary.png", width: 360, mode: "dark", state: "primary-action", destination: "Add Book", largeText: true },
  { path: "renders/412-light-primary.png", width: 412, mode: "light", state: "primary-action", destination: "Add Book", largeText: false }
];
for (const capture of captures) writeFileSync(resolve(root, capture.path), "png");

const axes = ["design", "originality", "craft", "functionality", "ux-copy"];
const commonChecks = [
  ["render-integrity", "craft"],
  ["purpose-and-hierarchy", "design"],
  ["platform-accessibility", "functionality"],
  ["contract-required-states", "functionality"],
  ["inspiration-translation", "originality"]
];

function packet(stage, overrides = {}) {
  const scores = Object.fromEntries(axes.map((axis) => [axis, 4]));
  Object.assign(scores, overrides.scores || {});
  const checks = [...commonChecks];
  if (stage === "final") checks.push(["cross-screen-coherence", "design"]);
  return {
    schemaVersion: 2,
    reviewProtocol: "independent-ui-v2",
    stage,
    candidateRevision: candidate,
    reviewer: { agent: "satoru", model: "anthropic/claude-opus-5" },
    inspection: {
      mode: "rendered-packet",
      independentContext: true,
      builderReasoningRead: false,
      artifacts: captures.map((capture) => capture.path)
    },
    scores,
    criteria: axes.map((axis) => ({
      id: axis,
      score: scores[axis],
      status: overrides.failedCriterion === axis ? "fail" : "pass",
      evidence: `${axis} was inspected against the contract and score anchors.`
    })),
    designerPerspective: overrides.designerPerspective || {
      currentDesignRead: "A restrained, product-specific editorial system.",
      strongestDecision: "Typography and spacing establish a clear reading hierarchy.",
      weakestDecision: "One secondary composition could use more deliberate vertical balance.",
      proposedDirection: "Preserve the editorial thesis while refining the weakest composition.",
      priorityChanges: [{
        area: "Composition",
        recommendation: "Redistribute unused vertical space in the secondary state.",
        rationale: "The adjustment improves balance without replacing the visual system.",
        scoreImpact: "advisory"
      }],
      tasteBoundary: "The composition affected refinement; alternate stylistic preferences did not affect the score."
    },
    hardChecks: checks.map(([id, criterionId]) => ({
      id,
      criterionId,
      status: overrides.failedCheck === id ? "fail" : "pass",
      evidence: `${id} was checked in the rendered evidence.`
    })),
    screens: { captures, inspirationCompared: true },
    findings: overrides.findings || []
  };
}

function finding(overrides = {}) {
  return {
    id: "UI-001",
    severity: "major",
    criterionId: "craft",
    blocking: true,
    contractViolation: false,
    observed: "The primary control is clipped at large text on the narrow viewport.",
    requiredCorrection: "Keep the complete control inside the viewport at large text.",
    acceptanceCheck: "Re-render 360px large text and verify every edge and label is visible.",
    screenshots: [captures[2].path],
    ...overrides
  };
}

function writePacket(name, contents) {
  const path = resolve(root, "appforge", "reviews", name);
  writeFileSync(path, JSON.stringify(contents));
  return `appforge/reviews/${name}`;
}

function run(args, env = {}) {
  return runTestProcess(process.execPath, [wrapper, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
}

function record(stage, contents) {
  const file = writePacket(`${stage}.json`, contents);
  return run(["design-result", "--root", root, "--stage", stage, "--file", file, "--candidate-revision", candidate]);
}

let result = run(["human-test-handoff", "--root", root, "--candidate-revision", candidate], { APPFORGE_INNER_STATE_TOOL: innerState });
assert.notEqual(result.status, 0, "handoff must fail without design evidence");

const legacy = packet("shell");
legacy.schemaVersion = 1;
result = record("shell", legacy);
assert.notEqual(result.status, 0, "legacy score-only packets must fail closed");

const missingPerspective = packet("shell");
delete missingPerspective.designerPerspective;
result = record("shell", missingPerspective);
assert.notEqual(result.status, 0, "a score-only packet without professional design direction must fail closed");

const ungroundedLowDesign = packet("shell", {
  scores: { design: 2 },
  designerPerspective: {
    currentDesignRead: "The intended visual concept is not yet coherent.",
    strongestDecision: "The typography hints at an editorial direction.",
    weakestDecision: "Several foundational layers need redesign.",
    proposedDirection: "Reframe hierarchy, composition, and component language.",
    priorityChanges: [{
      area: "Visual system",
      recommendation: "Rebuild the hierarchy and component language.",
      rationale: "Multiple foundational decisions currently conflict.",
      scoreImpact: "advisory"
    }],
    tasteBoundary: "This describes evidence, not merely a preferred style."
  }
});
result = record("shell", ungroundedLowDesign);
assert.notEqual(result.status, 0, "a sub-4 design score must identify a score-affecting design move");

result = record("shell", packet("shell"));
assert.equal(result.status, 0, result.stderr);

result = record("final", packet("final", { findings: [finding()] }));
assert.equal(result.status, 0, result.stderr);
let gates = JSON.parse(readFileSync(resolve(root, "appforge", "design-gates.json"), "utf8"));
assert.equal(gates.final.result, "RED", "a major finding must override high average scores");
assert.deepEqual(gates.final.reasons, ["blocking-finding"]);

result = run(["update", "--root", root, "--event-type", "runner-started"], { APPFORGE_INNER_STATE_TOOL: innerState });
assert.notEqual(result.status, 0, "a device lifecycle event must be blocked while final UI is RED");
result = run(["update", "--root", root, "--event-type", "build-completed"], { APPFORGE_INNER_STATE_TOOL: innerState });
assert.equal(result.status, 0, "non-device lifecycle events must remain available while UI is RED");

result = record("final", packet("final", {
  failedCheck: "render-integrity",
  findings: [finding({ severity: "moderate" })]
}));
assert.equal(result.status, 0, result.stderr);
gates = JSON.parse(readFileSync(resolve(root, "appforge", "design-gates.json"), "utf8"));
assert.equal(gates.final.result, "RED", "a failed hard check must block GREEN");
assert.ok(gates.final.reasons.includes("hard-check-failed"));
assert.equal(gates.redCount, 2);
assert.equal(gates.redCapReached, true);
result = run(["update", "--root", root, "--event-type", "build-started"], { APPFORGE_INNER_STATE_TOOL: innerState });
assert.notEqual(result.status, 0, "the UI RED cap must stop another automated repair cycle");

const resumedProgress = JSON.parse(readFileSync(resolve(root, "appforge", "progress.json"), "utf8"));
resumedProgress.run.stop.maxReds = 3;
writeFileSync(resolve(root, "appforge", "progress.json"), JSON.stringify(resumedProgress));
result = run(["update", "--root", root, "--event-type", "build-started"], { APPFORGE_INNER_STATE_TOOL: innerState });
assert.equal(result.status, 0, "an explicitly raised runtime RED cap must reopen the design repair cycle");

result = record("final", packet("final"));
assert.equal(result.status, 0, result.stderr);
result = run(["human-test-handoff", "--root", root, "--candidate-revision", candidate], { APPFORGE_INNER_STATE_TOOL: innerState });
assert.equal(result.status, 0, result.stderr);
result = run(["runner-result", "--root", root], { APPFORGE_INNER_STATE_TOOL: innerState });
assert.equal(result.status, 0, "device work may begin only after shell and final UI protocol v2 GREEN");

gates = JSON.parse(readFileSync(resolve(root, "appforge", "design-gates.json"), "utf8"));
assert.equal(gates.schemaVersion, 2);
assert.equal(gates.shell.protocolVersion, 2);
assert.equal(gates.final.result, "GREEN");
assert.equal(gates.redCap, 3, "recorded gate state must follow the resumed runtime cap");
assert.deepEqual(Object.keys(gates.final.scores), axes);
assert.equal(gates.final.designerPerspective.priorityChanges[0].scoreImpact, "advisory");
console.log("appforge independent UI design-gate tests passed");
