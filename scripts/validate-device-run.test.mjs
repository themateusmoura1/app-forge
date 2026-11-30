import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import test from "node:test";

const script = join(dirname(fileURLToPath(import.meta.url)), "validate-device-run.mjs");
const sanityIds = ["launch-navigation", "primary-journey", "input-keyboard", "persistence-relaunch", "permissions-denial", "offline-errors", "loading-empty", "crash-runtime"];

function baseReport() {
  return {
    schemaVersion: 1,
    runner: "appforge-device-runner",
    attempt: 1,
    candidateRevision: "a".repeat(40),
    charter: { path: "appforge/reviews/attempt-1-charter.json", sha256: "b".repeat(64) },
    startedAt: "2026-07-14T10:00:00.000Z",
    finishedAt: "2026-07-14T10:10:00.000Z",
    limits: { launchTimeoutSeconds: 90, actionTimeoutSeconds: 30, totalTimeoutSeconds: 1500 },
    executionAttempts: 1,
    retryReason: "",
    result: "pass",
    jobConclusion: "success",
    bootstrap: { status: "pass", evidence: "Expo Go reached the app tab bar" },
    journeys: [{ id: "primary-entry", status: "pass", evidence: "Synthetic journey completed" }],
    sanity: sanityIds.map((id) => ({ id, status: "pass", evidence: `${id} checked` })),
    artifacts: [{ type: "screenshot", path: "evidence/final.png", evidence: "Final state" }],
  };
}

function run(report) {
  const root = mkdtempSync(join(tmpdir(), "appforge-device-run-"));
  const file = join(root, "report.json");
  writeFileSync(file, `${JSON.stringify(report)}\n`);
  const result = spawnSync(process.execPath, [script, "--file", file, "--attempt", "1"], { encoding: "utf8" });
  rmSync(root, { recursive: true, force: true });
  return result;
}

test("accepts a bounded deterministic pass", () => {
  const result = run(baseReport());
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).result, "pass");
});

test("rejects a green CI conclusion when checks failed", () => {
  const report = baseReport();
  report.journeys[0].status = "fail";
  report.result = "fail";
  const result = run(report);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /jobConclusion must be failure/);
});

test("rejects cascading checks after bootstrap failure", () => {
  const report = baseReport();
  report.bootstrap = { status: "blocked", evidence: "Emulator could not launch Expo Go" };
  report.result = "blocked";
  report.jobConclusion = "failure";
  const result = run(report);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /all dependent checks must be blocked/);
});

test("accepts one classified emulator-boot retry", () => {
  const report = baseReport();
  report.executionAttempts = 2;
  report.retryReason = "emulator-boot";
  const result = run(report);
  assert.equal(result.status, 0, result.stderr);
});

test("rejects runner-infrastructure and network-bootstrap retries", () => {
  for (const retryReason of ["runner-infrastructure", "network-bootstrap"]) {
    const report = baseReport();
    report.executionAttempts = 2;
    report.retryReason = retryReason;
    const result = run(report);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /only allowed retry reason is emulator-boot/);
  }
});
