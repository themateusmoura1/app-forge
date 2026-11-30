import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { spawnSync as runChildProcess } from "node:child_process";

const stateTool = join(dirname(fileURLToPath(import.meta.url)), "state.mjs");
const captureTool = join(dirname(fileURLToPath(import.meta.url)), "capture-review-session.mjs");

function run(root, command, args = [], extraEnv = {}) {
  return runChildProcess(process.execPath, [stateTool, command, "--root", root, ...args], {
    encoding: "utf8",
    env: { ...process.env, APPFORGE_CHATGPT_USAGE: "off", ...extraEnv },
    timeout: 10000,
  });
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function writePreviewVerification(root, preview, candidateRevision, name = "preview-live.json") {
  const path = join(root, "appforge", "reviews", name);
  mkdirSync(dirname(path), { recursive: true });
  writeJson(path, {
    schemaVersion: 1, verifier: "appforge-expo-preview", result: "live", preview, candidateRevision, checkedAt: new Date().toISOString(),
    manifest: { url: "https://preview.example/manifest", status: 200, contentType: "application/expo+json", sha256: "c".repeat(64) },
    bundle: { url: "https://preview.example/index.bundle?platform=android", status: 200, contentType: "application/javascript", firstChunkBytes: 512 },
  });
  return `appforge/reviews/${name}`;
}

function createReviewerSession(openclawHome, sessionKey, artifactPath, artifactSha256, index) {
  const sessions = join(openclawHome, "agents", "satoru", "sessions");
  mkdirSync(sessions, { recursive: true });
  const sessionFile = join(sessions, `review-${index}.jsonl`);
  writeFileSync(sessionFile, `${JSON.stringify({
    type: "message",
    message: {
      role: "assistant",
      content: [{ type: "text", text: `Delivered ${basename(artifactPath)} with SHA-256 ${artifactSha256}` }],
      provider: "claude-cli",
      model: "claude-opus-4-8",
      usage: { input: 100, output: 60, cacheRead: 200, cacheWrite: 20, totalTokens: 160 },
    },
  })}\n`, "utf8");
  const registryPath = join(sessions, "sessions.json");
  const registry = existsSync(registryPath) ? JSON.parse(readFileSync(registryPath, "utf8")) : {};
  registry[sessionKey] = {
    sessionId: `session-${index}`,
    modelProvider: "claude-cli",
    model: "claude-opus-4-8",
    sessionFile,
    startedAt: Date.parse("2026-07-14T10:00:00.000Z") + index * 1000,
    updatedAt: Date.parse("2026-07-14T10:01:00.000Z") + index * 1000,
    runtimeMs: 60000,
  };
  writeJson(registryPath, registry);
}

function capture(root, openclawHome, args) {
  return runChildProcess(process.execPath, [captureTool, "--root", root, ...args], {
    encoding: "utf8",
    env: { ...process.env, OPENCLAW_HOME: openclawHome },
    timeout: 10000,
  });
}

const sanity = [
  "launch-navigation",
  "primary-journey",
  "input-keyboard",
  "persistence-relaunch",
  "permissions-denial",
  "offline-errors",
  "loading-empty",
  "crash-runtime",
];

test("new LOOP rejects builder-evidence-only GREEN and accepts reviewer-owned black-box evidence", (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-review-policy-"));
  const openclawHome = mkdtempSync(join(tmpdir(), "appforge-openclaw-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  t.after(() => rmSync(openclawHome, { recursive: true, force: true }));

  let result = run(root, "route", [
    "--route", "LOOP",
    "--request", "Review the mobile app",
    "--summary", "Review the mobile app",
    "--reason", "Independent runtime review required",
  ]);
  assert.equal(result.status, 0, result.stderr);

  result = run(root, "init", [
    "--route", "LOOP",
    "--preset", "custom",
    "--summary", "Review the mobile app",
    "--success", "Independent runtime review passes",
    "--criteria-ids", "functionality,craft",
    "--axis-floor", "4",
    "--required-evidence", "Reviewer-owned black-box evidence",
    "--stop-rule", "Stop after one verdict",
    "--max-attempts", "1",
    "--max-reds", "1",
    "--reviewer-model", "claude-opus-4-8",
    "--token-limit", "12000",
    "--weekly-token-limit", "unknown",
    "--notify", "off",
    "--attempt", "1",
  ]);
  assert.equal(result.status, 0, result.stderr);

  const reviews = join(root, "appforge", "reviews");
  mkdirSync(reviews, { recursive: true });
  writeJson(join(reviews, "bad-v1.json"), {
    schemaVersion: 1,
    attempt: 1,
    reviewer: "Satoru",
    coverage: "complete",
    criteria: [
      { id: "functionality", status: "pass", evidence: "Builder tests passed" },
      { id: "craft", status: "pass", evidence: "Builder tests passed" },
    ],
    findings: [],
  });

  result = run(root, "update", [
    "--event-type", "review-completed",
    "--phase", "review",
    "--verdict", "GREEN",
    "--review-file", "appforge/reviews/bad-v1.json",
    "--success-status", "met",
    "--status", "complete",
    "--owner", "Satoru",
    "--next", "Mateus",
    "--attempt", "1",
    "--message", "Should fail",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /schemaVersion 2 reviewer-owned black-box packet/);

  const charter = {
    schemaVersion: 1,
    attempt: 1,
    reviewer: "Satoru",
    createdBeforeSourceReview: true,
    testData: "synthetic",
    journeys: [{ id: "primary-entry", goal: "Complete the main journey from clean launch" }],
    sanityAxes: sanity,
  };
  const charterPath = join(reviews, "attempt-1-charter.json");
  writeJson(charterPath, charter);
  const charterSha256 = createHash("sha256").update(readFileSync(charterPath)).digest("hex");
  const charterSessionKey = "agent:satoru:subagent:charter-test";
  createReviewerSession(openclawHome, charterSessionKey, charterPath, charterSha256, 1);
  result = capture(root, openclawHome, [
    "--attempt", "1",
    "--phase", "charter",
    "--session-key", charterSessionKey,
    "--artifact", "appforge/reviews/attempt-1-charter.json",
    "--candidate-revision", "a".repeat(40),
  ]);
  assert.equal(result.status, 0, result.stderr);

  const deviceRunPath = join(reviews, "attempt-1-device-run.json");
  writeJson(deviceRunPath, {
    schemaVersion: 1,
    runner: "appforge-device-runner",
    attempt: 1,
    candidateRevision: "a".repeat(40),
    charter: {
      path: "appforge/reviews/attempt-1-charter.json",
      sha256: charterSha256,
    },
    startedAt: "2026-07-14T10:00:00.000Z",
    finishedAt: "2026-07-14T10:10:00.000Z",
    limits: { launchTimeoutSeconds: 90, actionTimeoutSeconds: 30, totalTimeoutSeconds: 1500 },
    executionAttempts: 1,
    retryReason: "",
    result: "pass",
    jobConclusion: "success",
    bootstrap: { status: "pass", evidence: "Expo Go reached the app tab bar" },
    journeys: [{ id: "primary-entry", status: "pass", evidence: "Synthetic journey completed" }],
    sanity: sanity.map((id) => ({ id, status: "pass", evidence: `${id} checked` })),
    artifacts: [{ type: "screenshot", path: "artifacts/reviewer/primary.png", evidence: "Final UI state" }],
  });
  const deviceRunSha256 = createHash("sha256").update(readFileSync(deviceRunPath)).digest("hex");

  const goodReviewPath = join(reviews, "good-v2.json");
  writeJson(goodReviewPath, {
    schemaVersion: 2,
    attempt: 1,
    reviewer: "Satoru",
    coverage: "complete",
    scores: { functionality: 5, craft: 5 },
    blackBox: {
      owner: "Satoru",
      independentExecution: true,
      sourceReviewStartedAfterBlackBox: true,
      testData: "synthetic",
      environment: "Android API 35 emulator with Expo Go 54",
      deviceRun: {
        runner: "appforge-device-runner",
        path: "appforge/reviews/attempt-1-device-run.json",
        sha256: deviceRunSha256,
      },
      charter: {
        path: "appforge/reviews/attempt-1-charter.json",
        sha256: charterSha256,
      },
      journeys: [
        { id: "primary-entry", status: "pass", evidence: "Reviewer completed the main journey" },
      ],
      sanity: sanity.map((id) => ({
        id,
        status: id === "permissions-denial" ? "waived" : "pass",
        evidence: id === "permissions-denial" ? "Fixture has no runtime permission" : `${id} passed`,
      })),
      artifacts: [
        { type: "screenshot", path: "artifacts/reviewer/primary.png", evidence: "Final UI state" },
        { type: "logcat", path: "artifacts/reviewer/logcat.txt", evidence: "No crash or ANR" },
      ],
      limitations: ["Synthetic test fixture"],
    },
    criteria: [
      { id: "functionality", status: "pass", evidence: "Reviewer-owned journey passed" },
      { id: "craft", status: "pass", evidence: "Visual and runtime evidence passed" },
    ],
    findings: [],
  });

  const missingAxisPath = join(reviews, "missing-axis-v2.json");
  const missingAxisPacket = JSON.parse(readFileSync(goodReviewPath, "utf8"));
  missingAxisPacket.scores = { functionality: 5 };
  writeJson(missingAxisPath, missingAxisPacket);
  result = run(root, "update", [
    "--event-type", "review-completed",
    "--phase", "review",
    "--verdict", "GREEN",
    "--review-file", "appforge/reviews/missing-axis-v2.json",
    "--success-status", "met",
    "--attempt", "1",
    "--message", "Missing axes must fail",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing=craft/);

  const floorReviewPath = join(reviews, "floor-fail-v2.json");
  const floorPacket = JSON.parse(readFileSync(goodReviewPath, "utf8"));
  floorPacket.scores = { functionality: 5, craft: 3 };
  floorPacket.criteria[1] = { id: "craft", status: "fail", evidence: "Craft is below its configured floor" };
  floorPacket.findings = [{
    id: "F-001",
    severity: "major",
    criterionId: "craft",
    summary: "Craft score misses the configured floor",
    evidence: "Reviewer score is 3 while the floor is 4",
    requiredFix: "Raise craft to at least 4 without regressing functionality",
  }];
  writeJson(floorReviewPath, floorPacket);
  const floorReviewSha256 = createHash("sha256").update(readFileSync(floorReviewPath)).digest("hex");
  const floorSessionKey = "agent:satoru:subagent:floor-test";
  createReviewerSession(openclawHome, floorSessionKey, floorReviewPath, floorReviewSha256, 2);
  result = capture(root, openclawHome, [
    "--attempt", "1",
    "--phase", "verdict",
    "--session-key", floorSessionKey,
    "--artifact", "appforge/reviews/floor-fail-v2.json",
    "--candidate-revision", "a".repeat(40),
  ]);
  assert.equal(result.status, 0, result.stderr);
  result = run(root, "update", [
    "--event-type", "review-completed",
    "--phase", "review",
    "--verdict", "GREEN",
    "--review-file", "appforge/reviews/floor-fail-v2.json",
    "--charter-provenance-file", "appforge/reviews/attempt-1-charter-session.json",
    "--review-provenance-file", "appforge/reviews/attempt-1-verdict-session.json",
    "--success-status", "met",
    "--attempt", "1",
    "--message", "Mean passes but floor fails",
  ], { OPENCLAW_HOME: openclawHome });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /harness-computed RED requires success-status unmet/);

  const reviewSha256 = createHash("sha256").update(readFileSync(goodReviewPath)).digest("hex");
  const verdictSessionKey = "agent:satoru:subagent:verdict-test";
  createReviewerSession(openclawHome, verdictSessionKey, goodReviewPath, reviewSha256, 3);
  result = capture(root, openclawHome, [
    "--attempt", "1",
    "--phase", "verdict",
    "--session-key", verdictSessionKey,
    "--artifact", "appforge/reviews/good-v2.json",
    "--candidate-revision", "a".repeat(40),
  ]);
  assert.equal(result.status, 0, result.stderr);

  result = run(root, "update", [
    "--event-type", "review-completed",
    "--phase", "review",
    "--verdict", "GREEN",
    "--review-file", "appforge/reviews/good-v2.json",
    "--success-status", "met",
    "--status", "complete",
    "--owner", "Satoru",
    "--next", "Mateus",
    "--attempt", "1",
    "--message", "A label alone must not prove reviewer identity",
  ], { OPENCLAW_HOME: openclawHome });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /charter reviewer provenance is required/);

  const approvedPreview = "exp://approved.example";
  const approvedPreviewReport = writePreviewVerification(root, approvedPreview, "a".repeat(40));

  result = run(root, "update", [
    "--event-type", "review-completed",
    "--phase", "review",
    "--verdict", "GREEN",
    "--review-file", "appforge/reviews/good-v2.json",
    "--charter-provenance-file", "appforge/reviews/attempt-1-charter-session.json",
    "--review-provenance-file", "appforge/reviews/attempt-1-verdict-session.json",
    "--success-status", "met",
    "--status", "complete",
    "--owner", "Satoru",
    "--next", "Mateus",
    "--attempt", "1",
    "--preview", approvedPreview,
    "--candidate-revision", "a".repeat(40),
    "--preview-verification-file", approvedPreviewReport,
    "--message", "Independent review passed",
  ], { OPENCLAW_HOME: openclawHome });
  assert.equal(result.status, 0, result.stderr);

  result = run(root, "verify");
  assert.equal(result.status, 0, result.stderr);
  const state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.run.reviewPolicy, "reviewer-owned-black-box");
  assert.equal(state.run.reviewDepth, "targeted");
  assert.equal(state.review.lastPacket.blackBox.sanityCount, 8);
  assert.equal(state.review.lastPacket.blackBox.artifactCount, 2);
  assert.equal(state.review.lastPacket.blackBox.deviceRun.result, "pass");
  assert.equal(state.review.lastPacket.blackBox.deviceRun.executionAttempts, 1);
  assert.equal(state.preview, approvedPreview);
  assert.equal(state.previewVerification.status, "live");
  assert.match(state.notification.last.text, /approved\.example/);
  assert.equal(state.review.lastPacket.provenance.verdict.sessionKey, verdictSessionKey);
  assert.equal(state.review.valueLedger[0].findingsTotal, 0);
  assert.equal(state.review.valueLedger[0].telemetryReliable, true);

  result = run(root, "review-value", [
    "--attempt", "1",
    "--unique-material", "0",
    "--already-known", "0",
    "--infrastructure", "0",
    "--false-positive", "0",
    "--fixes-verified", "0",
    "--notes", "Clean confirmation pass",
  ]);
  assert.equal(result.status, 0, result.stderr);
  const classifiedState = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(classifiedState.review.valueLedger[0].uniqueMaterial, 0);
  assert.equal(classifiedState.review.valueLedger[0].notes, "Clean confirmation pass");
});

test("runner infrastructure failures do not launch Satoru or count as RED", (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-runner-result-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  let result = run(root, "route", [
    "--route", "LOOP",
    "--request", "Review a mobile app change",
    "--summary", "Review a mobile app change",
    "--reason", "Runtime review required",
  ]);
  assert.equal(result.status, 0, result.stderr);
  result = run(root, "init", [
    "--route", "LOOP",
    "--preset", "custom",
    "--summary", "Review a mobile app change",
    "--success", "The changed flow works",
    "--criteria-ids", "functionality",
    "--required-evidence", "Device evidence",
    "--stop-rule", "Stop after review",
    "--max-attempts", "2",
    "--max-reds", "2",
    "--max-runner-failures", "3",
    "--token-limit", "12000",
    "--weekly-token-limit", "unknown",
    "--notify", "off",
    "--attempt", "1",
  ]);
  assert.equal(result.status, 0, result.stderr);

  const reviews = join(root, "appforge", "reviews");
  mkdirSync(reviews, { recursive: true });
  writeJson(join(reviews, "attempt-1-device-run.json"), {
    schemaVersion: 1,
    runner: "appforge-device-runner",
    attempt: 1,
    candidateRevision: "a".repeat(40),
    charter: { path: "appforge/reviews/attempt-1-charter.json", sha256: "b".repeat(64) },
    startedAt: "2026-07-14T10:00:00.000Z",
    finishedAt: "2026-07-14T10:05:00.000Z",
    limits: { launchTimeoutSeconds: 90, actionTimeoutSeconds: 30, totalTimeoutSeconds: 1500 },
    executionAttempts: 1,
    retryReason: "",
    result: "fail",
    jobConclusion: "failure",
    bootstrap: { status: "pass", evidence: "App launched" },
    journeys: [{ id: "primary-entry", status: "fail", evidence: "Selector expectation was wrong" }],
    sanity: sanity.map((id) => ({ id, status: "blocked", evidence: "Stopped after invalid harness assertion" })),
    artifacts: [{ type: "screenshot", path: "artifacts/final.png", evidence: "Actual destination" }],
  });

  result = run(root, "runner-result", [
    "--file", "appforge/reviews/attempt-1-device-run.json",
    "--classification", "emulator-boot",
    "--evidence", "The hosted emulator failed to boot, so one transient retry is allowed",
  ]);
  assert.equal(result.status, 0, result.stderr);
  let state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.runner.status, "infrastructure_failed");
  assert.equal(state.review.redCount, 0);

  result = run(root, "update", [
    "--event-type", "review-analysis-started",
    "--phase", "review",
    "--status", "in_progress",
    "--owner", "Satoru",
    "--next", "Aiko",
    "--message", "Should not launch",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /infrastructure failures never launch Satoru/);

  result = run(root, "update", [
    "--event-type", "runner-started",
    "--phase", "runner",
    "--status", "in_progress",
    "--owner", "Device runner",
    "--next", "Satoru",
    "--message", "Rerunning the repaired maintained harness",
  ]);
  assert.equal(result.status, 0, result.stderr);
  state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.runner.status, "idle");
  assert.equal(state.review.redCount, 0);

  result = run(root, "runner-result", [
    "--file", "appforge/reviews/attempt-1-device-run.json",
    "--classification", "runner-infrastructure",
    "--evidence", "The repaired runner exposed a second infrastructure-only defect",
  ]);
  assert.equal(result.status, 0, result.stderr);
  state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.status, "in_progress");
  assert.equal(state.phase, "preview");
  assert.equal(state.runnerFailureCount, 2);
  assert.equal(state.run.stop.maxRunnerFailures, 3);
  assert.equal(state.review.redCount, 0);

  result = run(root, "update", [
    "--event-type", "runner-started",
    "--phase", "runner",
    "--status", "in_progress",
    "--owner", "Device runner",
    "--next", "Satoru",
    "--message", "A deterministic runner defect must not be retried automatically",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not automatically retryable/);

  const legacyState = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  legacyState.schemaVersion = 11;
  delete legacyState.runnerFailureCount;
  writeJson(join(root, "appforge", "progress.json"), legacyState);
  result = run(root, "update", [
    "--event-type", "state-updated",
    "--message", "Migrate the legacy runner history",
    "--notify-stage", "off",
  ]);
  assert.equal(result.status, 0, result.stderr);
  state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.schemaVersion, 15);
  assert.equal(state.runnerFailureCount, 2);

  result = run(root, "runner-cap-handoff", [
    "--preview", "exp://runner-cap.example", "--candidate-revision", "a".repeat(40),
    "--evidence", "Builder checks passed; emulator infrastructure stopped before product execution", "--test-instructions", "Open the app and complete the primary journey",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /preview-verification-file is required/);
  const runnerCapReport = writePreviewVerification(root, "exp://runner-cap.example", "a".repeat(40), "runner-cap-preview.json");
  result = run(root, "runner-cap-handoff", [
    "--preview", "exp://runner-cap.example", "--candidate-revision", "a".repeat(40), "--preview-verification-file", runnerCapReport,
    "--evidence", "Builder checks passed; emulator infrastructure stopped before product execution", "--test-instructions", "Open the app and complete the primary journey",
  ]);
  assert.equal(result.status, 0, result.stderr);
  state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.status, "awaiting_user_test");
  assert.equal(state.verdict.result, "UNREVIEWED");
  assert.equal(state.humanTestHandoff.reason, "runner-infrastructure-cap");
  assert.match(state.notification.last.text, /NOT DEVICE-REVIEWED/);
  assert.match(state.notification.last.text, /runner-cap\.example/);
});

test("technical blockers do not ask the user for missing information", (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-technical-blocker-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  let result = run(root, "route", [
    "--route", "LOOP",
    "--request", "Review the mobile app",
    "--summary", "Review the mobile app",
    "--reason", "Independent runtime review required",
  ]);
  assert.equal(result.status, 0, result.stderr);

  result = run(root, "init", [
    "--route", "LOOP",
    "--preset", "custom",
    "--summary", "Review the mobile app",
    "--success", "Independent runtime review passes",
    "--criteria-ids", "functionality",
    "--required-evidence", "Device evidence",
    "--stop-rule", "Stop on a blocker",
    "--max-attempts", "1",
    "--max-reds", "1",
    "--token-limit", "12000",
    "--weekly-token-limit", "unknown",
    "--notify", "off",
  ]);
  assert.equal(result.status, 0, result.stderr);

  result = run(root, "update", [
    "--event-type", "blocked",
    "--phase", "blocker",
    "--status", "blocked",
    "--owner", "Aiko",
    "--next", "Aiko",
    "--message", "The deterministic runner needs repair",
  ]);
  assert.equal(result.status, 0, result.stderr);
  const state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.match(state.notification.last.text, /You need to do:\*\* Nothing/);
  assert.doesNotMatch(state.notification.last.text, /Reply with the missing decision/);
});

test("reviewer provider limit stops automation and hands an unreviewed Expo preview to the user", (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-reviewer-limit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  let result = run(root, "route", [
    "--route", "LOOP",
    "--request", "Run the app authentication fix through the loop",
    "--summary", "Fix app authentication",
    "--reason", "Authentication requires independent review",
  ]);
  assert.equal(result.status, 0, result.stderr);

  result = run(root, "init", [
    "--route", "LOOP",
    "--preset", "custom",
    "--summary", "Fix app authentication",
    "--success", "Authentication remains unlocked after device approval",
    "--criteria-ids", "authentication,data-safety",
    "--required-evidence", "Builder checks, Expo preview, and independent review",
    "--stop-rule", "Hand an unreviewed preview to the user if reviewer quota is exhausted",
    "--max-attempts", "2",
    "--max-reds", "2",
    "--token-limit", "12000",
    "--weekly-token-limit", "unknown",
    "--notify", "off",
    "--attempt", "1",
    "--phase", "review",
    "--status", "in_progress",
  ]);
  assert.equal(result.status, 0, result.stderr);

  const reviewerLimitPreviewReport = writePreviewVerification(root, "exp://review-limit.example", "a".repeat(40), "reviewer-limit-preview.json");
  result = run(root, "reviewer-limit-handoff", [
    "--preview", "exp://review-limit.example",
    "--candidate-revision", "a".repeat(40),
    "--preview-verification-file", reviewerLimitPreviewReport,
    "--provider", "Claude",
    "--evidence", "TypeScript and focused authentication tests passed; manifest and bundle returned HTTP 200",
    "--test-instructions", "Unlock once, move around the app, and confirm it stays unlocked until the app is backgrounded",
    "--message", "Satoru reached the Claude limit; Takumi's patch is ready for Mateus to test",
  ]);
  assert.equal(result.status, 0, result.stderr);

  const state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.status, "awaiting_user_test");
  assert.equal(state.phase, "preview");
  assert.equal(state.verdict.result, "UNREVIEWED");
  assert.equal(state.humanTestHandoff.reason, "reviewer-provider-limit");
  assert.equal(state.humanTestHandoff.candidateRevision, "a".repeat(40));
  assert.match(state.notification.last.text, /UNREVIEWED/);
  assert.match(state.notification.last.text, /exp:\/\/review-limit\.example/);
  assert.match(state.notification.last.text, /No reviewer will restart automatically/);

  result = run(root, "update", [
    "--event-type", "build-started",
    "--phase", "build",
    "--status", "in_progress",
    "--owner", "Takumi",
    "--next", "Satoru",
    "--message", "Should be rejected",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /stopped for human testing/);
});

test("existing-app LOOP hands a numbered physical-device checklist to the user without emulator review", (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-human-acceptance-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  let result = run(root, "route", [
    "--route", "LOOP",
    "--request", "Make a connected update to my existing mobile app",
    "--summary", "Update the existing mobile app",
    "--reason", "The existing app change needs a structured physical-device handoff",
  ]);
  assert.equal(result.status, 0, result.stderr);

  result = run(root, "init", [
    "--route", "LOOP",
    "--preset", "custom",
    "--summary", "Update the existing mobile app",
    "--review-policy", "user-device-acceptance",
    "--review-depth", "human",
    "--success", "Mateus confirms the changed journeys on his phone",
    "--criteria-ids", "functionality,navigation",
    "--required-evidence", "Focused automated checks, a verified Expo Go preview, and Mateus' checklist result",
    "--stop-rule", "Stop after handoff and wait without running agents",
    "--max-attempts", "1",
    "--max-reds", "1",
    "--token-limit", "12000",
    "--weekly-token-limit", "unknown",
    "--notify", "off",
    "--attempt", "1",
    "--phase", "build",
    "--status", "in_progress",
  ]);
  assert.equal(result.status, 0, result.stderr);

  const humanPreviewReport = writePreviewVerification(root, "exp://human-acceptance.example", "b".repeat(40), "human-preview.json");
  result = run(root, "human-test-handoff", [
    "--preview", "exp://human-acceptance.example",
    "--candidate-revision", "b".repeat(40),
    "--preview-verification-file", humanPreviewReport,
    "--evidence", "TypeScript and focused product tests passed; the Expo manifest and bundle returned HTTP 200",
    "--test-checklist-json", JSON.stringify([
      "Open the app and confirm it starts on Write",
      "Create an entry and confirm it appears in Journal",
      "Close and reopen the app and confirm the entry remains",
    ]),
    "--message", "The update passed automated checks and is ready for a phone test",
  ]);
  assert.equal(result.status, 0, result.stderr);

  const state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.status, "awaiting_user_test");
  assert.equal(state.phase, "preview");
  assert.equal(state.run.reviewPolicy, "user-device-acceptance");
  assert.equal(state.run.reviewDepth, "human");
  assert.equal(state.run.reviewLimits.timeoutMinutes, 0);
  assert.equal(state.humanTestHandoff.reason, "existing-app-user-acceptance");
  assert.equal(state.humanTestHandoff.testChecklist.length, 3);
  assert.match(state.notification.last.text, /skipped the VPS emulator/);
  assert.match(state.notification.last.text, /No agent or emulator is running/);
  assert.doesNotMatch(state.notification.last.text, /missing decision or information/);

  result = run(root, "preview-expired", [
    "--service-unit", "example-preview.service",
    "--message", "The temporary preview reached its retention limit",
  ]);
  assert.equal(result.status, 0, result.stderr);
  const expiredState = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(expiredState.previewVerification.status, "expired");
  assert.equal(expiredState.previewVerification.supervisorUnit, "example-preview.service");
  assert.match(expiredState.notification.last.text, /preview expired/i);

  const refreshedHumanPreviewReport = writePreviewVerification(root, "exp://refreshed-human-acceptance.example", "b".repeat(40), "human-preview-refreshed.json");
  result = run(root, "human-test-handoff", [
    "--preview", "exp://refreshed-human-acceptance.example",
    "--candidate-revision", "b".repeat(40),
    "--preview-verification-file", refreshedHumanPreviewReport,
    "--evidence", "The replacement Expo manifest and bundle returned HTTP 200 for the unchanged candidate",
    "--test-checklist-json", JSON.stringify(state.humanTestHandoff.testChecklist),
    "--message", "The expired temporary address was replaced for the unchanged candidate",
  ]);
  assert.equal(result.status, 0, result.stderr);
  const refreshedState = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(refreshedState.preview, "exp://refreshed-human-acceptance.example");
  assert.equal(refreshedState.humanTestHandoff.candidateRevision, "b".repeat(40));

  result = run(root, "update", [
    "--event-type", "runner-started",
    "--phase", "runner",
    "--status", "in_progress",
    "--owner", "Device runner",
    "--next", "Satoru",
    "--message", "This should not run",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /stopped for human testing/);
});

test("an unresolved review cannot be overwritten by another build or silent scope expansion", (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-overlap-guard-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  let result = run(root, "route", [
    "--route", "LOOP",
    "--request", "Run the profile build through the AppForge loop",
    "--summary", "Build the profile",
    "--reason", "Cross-flow app work",
  ]);
  assert.equal(result.status, 0, result.stderr);
  result = run(root, "init", [
    "--route", "LOOP",
    "--preset", "custom",
    "--summary", "Build the profile",
    "--success", "Profile works",
    "--criteria-ids", "profile",
    "--required-evidence", "Device evidence",
    "--stop-rule", "Stop after review",
    "--max-attempts", "2",
    "--max-reds", "2",
    "--token-limit", "12000",
    "--weekly-token-limit", "unknown",
    "--notify", "off",
    "--attempt", "1",
    "--phase", "review",
    "--status", "in_progress",
  ]);
  assert.equal(result.status, 0, result.stderr);

  result = run(root, "update", [
    "--event-type", "build-started",
    "--phase", "build",
    "--status", "in_progress",
    "--owner", "Takumi",
    "--next", "Satoru",
    "--message", "Start unrelated authentication patch",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /cannot start another build inside an unresolved review/);

  result = run(root, "configure", [
    "--criteria-ids", "profile,authentication",
    "--message", "Silently merge authentication into profile",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /run scope is frozen after build starts/);
});

test("init rejects a reviewer model shared with a builder", (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-model-diversity-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  let result = run(root, "route", [
    "--route", "LOOP",
    "--request", "Run an independent review",
    "--summary", "Independent review",
    "--reason", "The user explicitly requested LOOP",
  ]);
  assert.equal(result.status, 0, result.stderr);

  result = run(root, "init", [
    "--route", "LOOP",
    "--preset", "custom",
    "--summary", "Independent review",
    "--reviewer-model", "openai/gpt-5.6-sol",
    "--notify", "off",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /reviewer model must differ from every builder model/);
});

test("review provenance rejects a requested-versus-actual model mismatch", (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-model-proof-"));
  const openclawHome = mkdtempSync(join(tmpdir(), "appforge-model-proof-home-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  t.after(() => rmSync(openclawHome, { recursive: true, force: true }));

  let result = run(root, "route", [
    "--route", "LOOP",
    "--request", "Review the app independently",
    "--summary", "Review the app independently",
    "--reason", "Independent review requested",
  ]);
  assert.equal(result.status, 0, result.stderr);
  result = run(root, "init", [
    "--route", "LOOP",
    "--preset", "custom",
    "--summary", "Review the app independently",
    "--reviewer-model", "gpt-5",
    "--notify", "off",
    "--attempt", "1",
  ]);
  assert.equal(result.status, 0, result.stderr);

  const reviews = join(root, "appforge", "reviews");
  mkdirSync(reviews, { recursive: true });
  const artifactPath = join(reviews, "attempt-1-charter.json");
  writeJson(artifactPath, { schemaVersion: 1, attempt: 1 });
  const artifactSha256 = createHash("sha256").update(readFileSync(artifactPath)).digest("hex");
  const sessionKey = "agent:satoru:subagent:model-mismatch";
  createReviewerSession(openclawHome, sessionKey, artifactPath, artifactSha256, 9);

  result = capture(root, openclawHome, [
    "--attempt", "1",
    "--phase", "charter",
    "--session-key", sessionKey,
    "--artifact", "appforge/reviews/attempt-1-charter.json",
    "--candidate-revision", "d".repeat(40),
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /does not match requested model gpt-5/);
});

test("new-app intake blocks contract and build until files are recorded or skipped", (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-intake-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  let result = run(root, "route", [
    "--route", "LOOP",
    "--request", "Build me a new habit tracker app",
    "--summary", "Build a habit tracker",
    "--reason", "New mobile app",
    "--create-root", "on",
  ]);
  assert.equal(result.status, 0, result.stderr);
  result = run(root, "init", [
    "--route", "LOOP",
    "--summary", "Build a habit tracker",
    "--notify", "off",
  ]);
  assert.equal(result.status, 0, result.stderr);
  let state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.intake.status, "pending");
  assert.equal(state.phase, "intake");
  assert.equal(existsSync(join(root, "appforge", "contract.md")), false);

  result = run(root, "update", [
    "--event-type", "build-started",
    "--attempt", "1",
    "--phase", "build",
    "--status", "in_progress",
    "--owner", "takumi",
    "--message", "Must remain blocked",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /intake is pending/);

  result = run(root, "update", [
    "--event-type", "intake-started",
    "--message", "Send 1-5 inspiration screenshots or skip",
  ]);
  assert.equal(result.status, 0, result.stderr);
  const inspiration = join(root, "appforge", "inspiration");
  mkdirSync(inspiration, { recursive: true });
  writeFileSync(join(inspiration, "reference.png"), "fixture", "utf8");
  result = run(root, "update", [
    "--event-type", "intake-completed",
    "--intake-files-json", JSON.stringify(["appforge/inspiration/reference.png"]),
    "--message", "Inspiration recorded",
  ]);
  assert.equal(result.status, 0, result.stderr);
  state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.intake.status, "completed");
  assert.deepEqual(state.intake.files, ["appforge/inspiration/reference.png"]);
  assert.equal(existsSync(join(root, "appforge", "contract.md")), true);

  const assets = join(root, "appforge", "assets");
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(assets, "logo.png"), "fixture", "utf8");
  writeJson(join(assets, "manifest.json"), { files: ["appforge/assets/logo.png"] });
  result = run(root, "update", [
    "--event-type", "assets-generated",
    "--asset-manifest", "appforge/assets/manifest.json",
    "--message", "Assets generated",
  ]);
  assert.equal(result.status, 0, result.stderr);
  state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.assets.status, "generated");
  assert.match(state.assets.manifestSha256, /^[a-f0-9]{64}$/);
});

test("two builder lanes must both complete before review", (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-build-lanes-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  let result = run(root, "route", [
    "--route", "LOOP",
    "--request", "Run the connected app change through LOOP",
    "--summary", "Connected app change",
    "--reason", "Explicit LOOP request",
  ]);
  assert.equal(result.status, 0, result.stderr);
  result = run(root, "init", [
    "--route", "LOOP",
    "--preset", "custom",
    "--summary", "Connected app change",
    "--frontend", "takumi-fe",
    "--backend", "takumi-be",
    "--inspiration-screenshots", "skip",
    "--notify", "off",
  ]);
  assert.equal(result.status, 0, result.stderr);

  result = run(root, "update", [
    "--event-type", "build-started",
    "--attempt", "1",
    "--phase", "build",
    "--status", "in_progress",
    "--owner", "takumi-fe",
    "--message", "Frontend started",
  ]);
  assert.equal(result.status, 0, result.stderr);
  result = run(root, "update", [
    "--event-type", "build-completed",
    "--phase", "build",
    "--status", "in_progress",
    "--owner", "takumi-fe",
    "--message", "Frontend completed",
  ]);
  assert.equal(result.status, 0, result.stderr);
  let state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.build.status, "in_progress");
  assert.equal(state.build.lanes.frontend.status, "complete");
  assert.equal(state.build.lanes.backend.status, "pending");

  result = run(root, "update", [
    "--event-type", "review-started",
    "--phase", "review",
    "--status", "in_progress",
    "--owner", "satoru",
    "--message", "Review must wait",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /until every configured builder lane completes/);

  for (const eventType of ["build-started", "build-completed"]) {
    result = run(root, "update", [
      "--event-type", eventType,
      "--phase", "build",
      "--status", "in_progress",
      "--owner", "takumi-be",
      "--message", `Backend ${eventType === "build-started" ? "started" : "completed"}`,
    ]);
    assert.equal(result.status, 0, result.stderr);
  }
  state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.build.status, "complete");
  assert.equal(state.build.lanes.backend.status, "complete");
});

test("a RED handoff requires acknowledgment from every configured builder", (t) => {
  const root = mkdtempSync(join(tmpdir(), "appforge-builder-ack-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  let result = run(root, "route", [
    "--route", "LOOP",
    "--request", "Run the app fix through LOOP",
    "--summary", "App fix",
    "--reason", "Explicit LOOP request",
  ]);
  assert.equal(result.status, 0, result.stderr);
  result = run(root, "init", [
    "--route", "LOOP",
    "--preset", "custom",
    "--summary", "App fix",
    "--frontend", "takumi-fe",
    "--backend", "takumi-be",
    "--inspiration-screenshots", "skip",
    "--notify", "off",
    "--attempt", "1",
    "--phase", "review",
    "--status", "in_progress",
  ]);
  assert.equal(result.status, 0, result.stderr);

  const packetSha256 = "e".repeat(64);
  const statePath = join(root, "appforge", "progress.json");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  state.verdict = { result: "RED", reviewer: "satoru", reviewerOpinion: "RED" };
  state.run.success.status = "unmet";
  state.review.redCount = 1;
  state.review.redAttempts = [1];
  state.review.lastPacket = {
    path: "appforge/reviews/attempt-1.json",
    sha256: packetSha256,
    attempt: 1,
    reviewer: "satoru",
    findingsCount: 1,
  };
  state.handoff = {
    status: "pending",
    from: "satoru",
    to: "takumi-fe,takumi-be",
    attempt: 1,
    packetPath: "appforge/reviews/attempt-1.json",
    packetSha256,
    findingsCount: 1,
    createdAt: new Date().toISOString(),
    deliveredAt: "",
    deliveredBy: "",
    acknowledgedAt: "",
    acknowledgedBy: "",
    requiredBuilders: ["takumi-fe", "takumi-be"],
    acknowledgments: [],
  };
  writeJson(statePath, state);

  result = run(root, "update", [
    "--event-type", "handoff-delivered",
    "--handoff-status", "delivered",
    "--packet-sha256", packetSha256,
    "--delivered-by", "main",
    "--message", "Packet delivered to both builders",
  ]);
  assert.equal(result.status, 0, result.stderr);
  result = run(root, "update", [
    "--event-type", "handoff-acknowledged",
    "--handoff-status", "acknowledged",
    "--packet-sha256", packetSha256,
    "--acknowledged-by", "takumi-fe",
    "--message", "Frontend acknowledged",
  ]);
  assert.equal(result.status, 0, result.stderr);
  let updated = JSON.parse(readFileSync(statePath, "utf8"));
  assert.equal(updated.handoff.status, "delivered");
  assert.equal(updated.handoff.acknowledgments.length, 1);

  result = run(root, "update", [
    "--event-type", "handoff-acknowledged",
    "--handoff-status", "acknowledged",
    "--packet-sha256", packetSha256,
    "--acknowledged-by", "takumi-be",
    "--message", "Backend acknowledged",
  ]);
  assert.equal(result.status, 0, result.stderr);
  updated = JSON.parse(readFileSync(statePath, "utf8"));
  assert.equal(updated.handoff.status, "acknowledged");
  assert.equal(updated.handoff.acknowledgments.length, 2);
});
