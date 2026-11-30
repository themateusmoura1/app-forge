#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawnSync as runStateProcess } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const innerState = process.env.APPFORGE_INNER_STATE_TOOL || resolve(here, "state.mjs");
const [command, ...args] = process.argv.slice(2);
const designProtocol = "independent-ui-v2";
const coreVisualAxes = ["design", "originality", "craft", "functionality"];
const commonHardChecks = [
  "render-integrity",
  "purpose-and-hierarchy",
  "platform-accessibility",
  "contract-required-states"
];

function fail(message) {
  console.error(`AppForge design gate error: ${message}`);
  process.exit(1);
}

function value(name) {
  const index = args.indexOf(name);
  if (index < 0 || index === args.length - 1) return "";
  return args[index + 1];
}

function projectRoot() {
  const raw = value("--root");
  if (!raw) fail("missing --root");
  return resolve(raw);
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail(`cannot read ${label} ${path}: ${error.message}`);
  }
}

function ownedReviewPath(root, input, label) {
  if (!input) fail(`missing ${label}`);
  const reviews = resolve(root, "appforge", "reviews");
  const target = isAbsolute(input) ? resolve(input) : resolve(root, input);
  const rel = relative(reviews, target);
  if (!rel || rel.startsWith("..") || rel.includes(`..${sep}`)) {
    fail(`${label} must be a file inside appforge/reviews`);
  }
  if (!existsSync(target)) fail(`missing ${label} ${target}`);
  return target;
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function same(a, b) {
  return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
}

function configFor(progress) {
  const resolved = progress.forgeConfig?.resolved;
  if (!resolved) fail("progress.json lacks resolved forge configuration");
  return resolved;
}

function requiredVisualAxes(config) {
  const configured = new Set(config.review?.rubric?.axes || []);
  const axes = [...coreVisualAxes];
  if (configured.has("ux-copy")) axes.push("ux-copy");
  return axes;
}

function requiredHardChecks(stage, inspirationRequired) {
  const checks = [...commonHardChecks];
  if (stage === "final") checks.push("cross-screen-coherence");
  if (inspirationRequired) checks.push("inspiration-translation");
  return checks;
}

function evidencePath(root, input, label) {
  if (typeof input !== "string" || !input.trim()) fail(`${label} must be a project-relative path`);
  const target = resolve(root, input);
  const rel = relative(root, target);
  if (!rel || rel.startsWith("..") || rel.includes(`..${sep}`)) fail(`${label} must stay inside the project`);
  if (!existsSync(target)) fail(`${label} does not exist: ${input}`);
  return rel;
}

function validateInspection(root, packet) {
  const inspection = packet.inspection || {};
  const modes = new Set(["browser", "rendered-packet", "browser-and-rendered-packet"]);
  if (!modes.has(inspection.mode)) fail("inspection.mode must describe how the candidate was actually inspected");
  if (inspection.independentContext !== true) fail("reviewer inspection must use independent fresh context");
  if (inspection.builderReasoningRead !== false) fail("reviewer inspection must not include builder reasoning");
  if (!Array.isArray(inspection.artifacts) || inspection.artifacts.length === 0) {
    fail("reviewer inspection requires concrete artifacts");
  }
  const artifacts = inspection.artifacts.map((item, index) => evidencePath(root, item, `inspection artifact ${index + 1}`));
  if (new Set(artifacts).size !== artifacts.length) fail("inspection artifacts must be unique");
  return new Set(artifacts);
}

function validateScreens(root, packet, stage, inspirationRequired, inspectedArtifacts) {
  const screens = packet.screens || {};
  if (!Array.isArray(screens.captures) || screens.captures.length === 0) fail(`${stage} packet lacks screenshot captures`);
  const captures = screens.captures.map((capture, index) => {
    if (!capture || typeof capture !== "object" || Array.isArray(capture)) fail(`capture ${index + 1} must be an object`);
    const path = evidencePath(root, capture.path, `capture ${index + 1}`);
    if (!inspectedArtifacts.has(path)) fail(`capture ${index + 1} was not listed as an inspected artifact`);
    const width = Number(capture.width);
    if (!Number.isInteger(width) || width < 1) fail(`capture ${index + 1} has an invalid width`);
    const mode = String(capture.mode || "").toLowerCase();
    if (!["dark", "light"].includes(mode)) fail(`capture ${index + 1} has an invalid appearance mode`);
    const state = String(capture.state || "").trim().toLowerCase();
    const destination = String(capture.destination || "").trim();
    if (!state || !destination) fail(`capture ${index + 1} must identify its state and destination`);
    if (capture.largeText !== true && capture.largeText !== false) fail(`capture ${index + 1} must declare largeText`);
    return { width, mode, state, destination, largeText: capture.largeText };
  });
  const widths = captures.map((capture) => capture.width);
  for (const required of [360, 412]) {
    if (!widths.includes(required)) fail(`${stage} packet lacks ${required}px evidence`);
  }
  const modes = captures.map((capture) => capture.mode);
  for (const required of ["dark", "light"]) {
    if (!modes.includes(required)) fail(`${stage} packet lacks ${required} appearance evidence`);
  }
  if (!captures.some((capture) => capture.largeText)) fail(`${stage} packet lacks large-text evidence`);
  const states = captures.map((capture) => capture.state);
  for (const required of ["default", "empty", "primary-action"]) {
    if (!states.includes(required)) fail(`${stage} packet lacks ${required} state`);
  }
  if (new Set(captures.map((capture) => capture.destination)).size === 0) {
    fail(`${stage} packet lacks top-level destination evidence`);
  }
  if (inspirationRequired && screens.inspirationCompared !== true) {
    fail(`${stage} packet did not compare the supplied inspiration`);
  }
}

function axisFloor(rubric, axis) {
  const key = `${axis.replaceAll("-", "_")}_floor`;
  const legacyKey = ["design", "originality"].includes(axis) ? "creativity_floor" : "";
  const raw = rubric[key] ?? (legacyKey ? rubric[legacyKey] : undefined) ?? rubric.axis_floor;
  const configuredFloor = Number(raw);
  const strictFloor = Math.ceil(Number(rubric.scale) * 0.8);
  if (!Number.isFinite(configuredFloor) || !Number.isFinite(strictFloor)) fail(`forge rubric lacks a valid floor for ${axis}`);
  return Math.max(configuredFloor, strictFloor);
}

function validateCriteria(packet, axes, scores) {
  if (!Array.isArray(packet.criteria)) fail("design packet requires criteria evidence");
  const byId = new Map();
  for (const criterion of packet.criteria) {
    const id = String(criterion?.id || "").trim().toLowerCase();
    if (!axes.includes(id)) fail(`unexpected or missing criterion id: ${id || "<empty>"}`);
    if (byId.has(id)) fail(`duplicate criterion id: ${id}`);
    if (!["pass", "fail"].includes(criterion.status)) fail(`${id} criterion status must be pass or fail`);
    if (Number(criterion.score) !== scores[id]) fail(`${id} criterion score does not match scores.${id}`);
    if (typeof criterion.evidence !== "string" || !criterion.evidence.trim()) fail(`${id} criterion lacks evidence`);
    byId.set(id, criterion);
  }
  for (const axis of axes) if (!byId.has(axis)) fail(`design packet lacks ${axis} criterion evidence`);
  return axes.filter((axis) => byId.get(axis).status === "fail");
}

function requiredPerspectiveText(perspective, field) {
  if (typeof perspective[field] !== "string" || !perspective[field].trim()) {
    fail(`designerPerspective lacks ${field}`);
  }
}

function validateDesignerPerspective(packet, scores) {
  const perspective = packet.designerPerspective;
  if (!perspective || typeof perspective !== "object" || Array.isArray(perspective)) {
    fail("design packet requires a professional designerPerspective");
  }
  for (const field of [
    "currentDesignRead",
    "strongestDecision",
    "weakestDecision",
    "proposedDirection",
    "tasteBoundary"
  ]) {
    requiredPerspectiveText(perspective, field);
  }
  if (!Array.isArray(perspective.priorityChanges)
    || perspective.priorityChanges.length < 1
    || perspective.priorityChanges.length > 3) {
    fail("designerPerspective.priorityChanges must contain one to three design moves");
  }
  for (const [index, change] of perspective.priorityChanges.entries()) {
    if (!change || typeof change !== "object" || Array.isArray(change)) {
      fail(`designerPerspective priority change ${index + 1} must be an object`);
    }
    for (const field of ["area", "recommendation", "rationale"]) {
      if (typeof change[field] !== "string" || !change[field].trim()) {
        fail(`designerPerspective priority change ${index + 1} lacks ${field}`);
      }
    }
    if (!["score-affecting", "advisory"].includes(change.scoreImpact)) {
      fail(`designerPerspective priority change ${index + 1} has an invalid scoreImpact`);
    }
  }
  if (["design", "originality"].some((axis) => Number(scores[axis]) < 4)
    && !perspective.priorityChanges.some((change) => change.scoreImpact === "score-affecting")) {
    fail("a sub-4 design or originality score requires a score-affecting designer priority change");
  }
  return perspective;
}

function validateHardChecks(packet, expectedChecks, axes) {
  if (!Array.isArray(packet.hardChecks)) fail("design packet requires hard checks");
  const byId = new Map();
  for (const check of packet.hardChecks) {
    const id = String(check?.id || "").trim().toLowerCase();
    if (!expectedChecks.includes(id)) fail(`unexpected or missing hard-check id: ${id || "<empty>"}`);
    if (byId.has(id)) fail(`duplicate hard-check id: ${id}`);
    if (!["pass", "fail"].includes(check.status)) fail(`${id} hard-check status must be pass or fail`);
    if (!axes.includes(check.criterionId)) fail(`${id} hard check has an invalid criterionId`);
    if (typeof check.evidence !== "string" || !check.evidence.trim()) fail(`${id} hard check lacks evidence`);
    byId.set(id, check);
  }
  for (const id of expectedChecks) if (!byId.has(id)) fail(`design packet lacks ${id} hard check`);
  return expectedChecks.filter((id) => byId.get(id).status === "fail");
}

function validateFindings(root, packet, axes, inspectedArtifacts) {
  if (!Array.isArray(packet.findings)) fail("design packet findings must be an array");
  const seen = new Set();
  return packet.findings.map((finding, index) => {
    const id = String(finding?.id || "").trim();
    if (!id || seen.has(id)) fail(`finding ${index + 1} requires a unique id`);
    seen.add(id);
    if (!["critical", "major", "moderate", "minor"].includes(finding.severity)) fail(`${id} has an invalid severity`);
    if (!axes.includes(finding.criterionId)) fail(`${id} has an invalid criterionId`);
    if (finding.blocking !== true && finding.blocking !== false) fail(`${id} must declare blocking`);
    if (finding.contractViolation !== true && finding.contractViolation !== false) fail(`${id} must declare contractViolation`);
    for (const field of ["observed", "requiredCorrection", "acceptanceCheck"]) {
      if (typeof finding[field] !== "string" || !finding[field].trim()) fail(`${id} lacks ${field}`);
    }
    if (!Array.isArray(finding.screenshots) || finding.screenshots.length === 0) fail(`${id} lacks screenshot evidence`);
    for (const [screenshotIndex, screenshot] of finding.screenshots.entries()) {
      const path = evidencePath(root, screenshot, `${id} screenshot ${screenshotIndex + 1}`);
      if (!inspectedArtifacts.has(path)) fail(`${id} cites a screenshot that was not inspected: ${screenshot}`);
    }
    return finding;
  });
}

function recordDesignResult() {
  const root = projectRoot();
  const stage = value("--stage").toLowerCase();
  if (!["shell", "final"].includes(stage)) fail("--stage must be shell or final");
  const candidateRevision = value("--candidate-revision").toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(candidateRevision)) fail("candidate revision must be a full 40-character Git SHA");

  const progressPath = resolve(root, "appforge", "progress.json");
  const progress = readJson(progressPath, "progress state");
  const config = configFor(progress);
  const packetPath = ownedReviewPath(root, value("--file"), "design packet");
  const packet = readJson(packetPath, "design packet");

  if (packet.schemaVersion !== 2) fail("design packet schemaVersion must be 2");
  if (packet.reviewProtocol !== designProtocol) fail(`design packet reviewProtocol must be ${designProtocol}`);
  if (!same(packet.stage, stage)) fail("design packet stage mismatch");
  if (!same(packet.candidateRevision, candidateRevision)) fail("design packet candidate revision mismatch");

  const expectedReviewer = config.roles?.reviewer || {};
  if (!same(packet.reviewer?.agent, expectedReviewer.agent)) fail("design packet reviewer agent mismatch");
  if (!same(packet.reviewer?.model, expectedReviewer.model)) fail("design packet reviewer model mismatch");

  const axes = requiredVisualAxes(config);
  const rubric = config.review.rubric;
  const scores = packet.scores || {};
  const values = axes.map((axis) => {
    const score = Number(scores[axis]);
    if (!Number.isInteger(score) || score < 1 || score > Number(rubric.scale)) {
      fail(`invalid or missing ${axis} score`);
    }
    return score;
  });
  const extra = Object.keys(scores).filter((axis) => !axes.includes(axis));
  if (extra.length) fail(`unexpected visual score axes: ${extra.join(", ")}`);

  const inspirationRequired = Boolean(progress.intake?.files?.length);
  const inspectedArtifacts = validateInspection(root, packet);
  validateScreens(root, packet, stage, inspirationRequired, inspectedArtifacts);
  const failedCriteria = validateCriteria(packet, axes, scores);
  const designerPerspective = validateDesignerPerspective(packet, scores);
  const failedHardChecks = validateHardChecks(packet, requiredHardChecks(stage, inspirationRequired), axes);
  const findings = validateFindings(root, packet, axes, inspectedArtifacts);

  const mean = values.reduce((sum, item) => sum + item, 0) / values.length;
  const floors = Object.fromEntries(axes.map((axis) => [axis, axisFloor(rubric, axis)]));
  const belowFloor = axes.filter((axis, index) => values[index] < floors[axis]);
  const blockingFindings = findings.filter((finding) =>
    finding.blocking || finding.contractViolation || ["critical", "major"].includes(finding.severity)
  );
  const reasons = [];
  if (mean < Number(rubric.green_mean)) reasons.push("mean-below-threshold");
  if (belowFloor.length) reasons.push("criterion-below-floor");
  if (failedCriteria.length) reasons.push("criterion-failed");
  if (failedHardChecks.length) reasons.push("hard-check-failed");
  if (blockingFindings.length) reasons.push("blocking-finding");
  const result = reasons.length === 0 ? "GREEN" : "RED";
  if (result === "RED" && findings.length === 0) fail("RED design packet requires at least one actionable finding");
  if ((failedCriteria.length || failedHardChecks.length || belowFloor.length) && blockingFindings.length === 0) {
    fail("failed criteria, floors, and hard checks require a blocking finding");
  }

  const gatePath = resolve(root, "appforge", "design-gates.json");
  const gates = existsSync(gatePath)
    ? readJson(gatePath, "design gate state")
    : { schemaVersion: 2, shell: null, final: null };
  gates.schemaVersion = 2;
  const packetSha256 = sha256(packetPath);
  const gateEntry = {
    protocolVersion: 2,
    reviewProtocol: designProtocol,
    result,
    candidateRevision,
    reviewer: packet.reviewer,
    scores: Object.fromEntries(axes.map((axis, index) => [axis, values[index]])),
    designerPerspective,
    floors,
    mean,
    failedCriteria,
    failedHardChecks,
    blockingFindingIds: blockingFindings.map((finding) => finding.id),
    reasons,
    packetPath: relative(root, packetPath),
    packetSha256,
    recordedAt: new Date().toISOString()
  };
  gates[stage] = gateEntry;
  if (!Array.isArray(gates.history)) gates.history = [];
  if (!gates.history.some((entry) => entry.stage === stage && entry.packetSha256 === packetSha256)) {
    gates.history.push({ stage, ...gateEntry });
    if (gates.history.length > 50) gates.history = gates.history.slice(-50);
  }
  gates.redCount = gates.history.filter((entry) => entry.result === "RED").length;
  gates.redCap = Number(progress.run?.stop?.maxReds || config.caps?.max_reds || 1);
  gates.redCapReached = gates.redCount >= gates.redCap;
  const temporary = `${gatePath}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(gates, null, 2)}\n`, "utf8");
  renameSync(temporary, gatePath);
  console.log(`Recorded ${stage} design gate: ${result}; mean=${mean.toFixed(2)}; packet=${gates[stage].packetSha256}`);
}

function requireDesignRepairAvailable(root) {
  const gatePath = resolve(root, "appforge", "design-gates.json");
  if (!existsSync(gatePath)) return;
  const gates = readJson(gatePath, "design gate state");
  if (gates.schemaVersion !== 2) return;
  const progress = readJson(resolve(root, "appforge", "progress.json"), "progress state");
  const currentRedCap = Number(progress.run?.stop?.maxReds || gates.redCap || 1);
  const redCount = Array.isArray(gates.history)
    ? gates.history.filter((entry) => entry.result === "RED").length
    : Number(gates.redCount || 0);
  if (redCount < currentRedCap) return;
  const latest = Array.isArray(gates.history) ? gates.history.at(-1) : null;
  if (latest?.result === "RED") fail(`rendered UI RED cap reached (${redCount}/${currentRedCap}); stop automation and hand off findings`);
}

function expectedCandidate(progress) {
  return (
    value("--candidate-revision") ||
    progress.previewVerification?.candidateRevision ||
    progress.humanTestHandoff?.candidateRevision ||
    ""
  ).toLowerCase();
}

function requireGreenDesign(root) {
  const progress = readJson(resolve(root, "appforge", "progress.json"), "progress state");
  const gates = readJson(resolve(root, "appforge", "design-gates.json"), "design gate state");
  const final = gates.final;
  if (gates.schemaVersion !== 2 || !final || final.protocolVersion !== 2 || final.reviewProtocol !== designProtocol) {
    fail("final rendered-design gate has not been re-reviewed under independent UI protocol v2");
  }
  if (final.result !== "GREEN") fail("final rendered-design gate is not GREEN");
  const candidate = expectedCandidate(progress);
  if (!candidate || !same(final.candidateRevision, candidate)) {
    fail("final rendered-design gate does not match the candidate being handed off");
  }
  const shellRequired = progress.run?.preset === "one-shot-app";
  if (shellRequired && (
    !gates.shell || gates.shell.protocolVersion !== 2 || gates.shell.reviewProtocol !== designProtocol || gates.shell.result !== "GREEN"
  )) {
    fail("required shell rendered-design gate has not passed independent UI protocol v2");
  }
}

if (!command) fail("missing command");

if (command === "design-result") {
  recordDesignResult();
  process.exit(0);
}

const gated = new Set([
  "verify",
  "human-test-handoff",
  "runner-cap-handoff",
  "reviewer-limit-handoff",
  "runner-result"
]);
const deviceEvents = new Set([
  "review-charter-started",
  "runner-started",
  "runner-completed",
  "runner-failed",
  "review-analysis-started",
  "review-completed"
]);
if (gated.has(command) || (command === "update" && deviceEvents.has(value("--event-type")))) {
  requireGreenDesign(projectRoot());
}
if (command === "update" && value("--event-type") === "build-started") {
  requireDesignRepairAvailable(projectRoot());
}

const result = runStateProcess(process.execPath, [innerState, command, ...args], {
  cwd: process.cwd(),
  env: process.env,
  stdio: "inherit"
});
if (result.error) fail(result.error.message);
process.exit(result.status ?? 1);
