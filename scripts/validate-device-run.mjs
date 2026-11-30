#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

function fail(message) {
  console.error(`AppForge device-run error: ${message}`);
  process.exit(1);
}

function parseArgs(tokens) {
  const values = {};
  for (let index = 0; index < tokens.length; index += 2) {
    const key = tokens[index];
    const value = tokens[index + 1];
    if (!key?.startsWith("--") || !value || value.startsWith("--")) fail("usage: validate-device-run.mjs --file <report.json> --attempt <number>");
    values[key.slice(2)] = value;
  }
  return values;
}

const clean = (value) => String(value ?? "").replace(/[\r\n]+/g, " ").trim();
const sanityIds = [
  "launch-navigation",
  "primary-journey",
  "input-keyboard",
  "persistence-relaunch",
  "permissions-denial",
  "offline-errors",
  "loading-empty",
  "crash-runtime",
];
const nonWaivable = new Set(["launch-navigation", "primary-journey", "crash-runtime"]);

const args = parseArgs(process.argv.slice(2));
const file = resolve(args.file || "");
const expectedAttempt = Number(args.attempt);
if (!args.file || !Number.isInteger(expectedAttempt) || expectedAttempt < 1) fail("--file and a positive --attempt are required");
if (!existsSync(file)) fail(`missing report ${file}`);

const source = readFileSync(file, "utf8");
let report;
try {
  report = JSON.parse(source);
} catch (error) {
  fail(`invalid JSON: ${error.message}`);
}

if (report.schemaVersion !== 1) fail("schemaVersion must be 1");
if (clean(report.runner) !== "appforge-device-runner") fail("runner must be appforge-device-runner");
if (report.attempt !== expectedAttempt) fail("report attempt does not match --attempt");
if (!/^[a-f0-9]{40}$/u.test(clean(report.candidateRevision))) fail("candidateRevision must be a full lowercase Git SHA");
if (!report.charter || !clean(report.charter.path) || !/^[a-f0-9]{64}$/u.test(clean(report.charter.sha256))) fail("charter path and SHA-256 are required");

const started = Date.parse(report.startedAt);
const finished = Date.parse(report.finishedAt);
if (!Number.isFinite(started) || !Number.isFinite(finished) || finished < started) fail("valid startedAt and finishedAt timestamps are required");
const elapsedSeconds = (finished - started) / 1000;
if (elapsedSeconds > 1500) fail(`device run exceeded the 25-minute cap (${elapsedSeconds}s)`);

const limits = report.limits || {};
if (!Number.isFinite(limits.launchTimeoutSeconds) || limits.launchTimeoutSeconds > 90) fail("launchTimeoutSeconds must be at most 90");
if (!Number.isFinite(limits.actionTimeoutSeconds) || limits.actionTimeoutSeconds > 30) fail("actionTimeoutSeconds must be at most 30");
if (!Number.isFinite(limits.totalTimeoutSeconds) || limits.totalTimeoutSeconds > 1500) fail("totalTimeoutSeconds must be at most 1500");

if (![1, 2].includes(report.executionAttempts)) fail("executionAttempts must be 1 or 2");
const retryReasons = new Set(["emulator-boot"]);
if (report.executionAttempts === 2 && !retryReasons.has(clean(report.retryReason))) fail("the only allowed retry reason is emulator-boot");
if (report.executionAttempts === 1 && clean(report.retryReason)) fail("retryReason must be empty when no retry occurred");

const result = clean(report.result).toLowerCase();
if (!["pass", "fail", "blocked"].includes(result)) fail("result must be pass, fail, or blocked");
const expectedConclusion = result === "pass" ? "success" : "failure";
if (clean(report.jobConclusion).toLowerCase() !== expectedConclusion) fail(`jobConclusion must be ${expectedConclusion} when result is ${result}`);

const bootstrap = report.bootstrap || {};
const bootstrapStatus = clean(bootstrap.status).toLowerCase();
if (!["pass", "fail", "blocked"].includes(bootstrapStatus) || !clean(bootstrap.evidence)) fail("bootstrap requires status and evidence");

function validateChecks(items, label, expectedIds = null) {
  if (!Array.isArray(items) || items.length === 0) fail(`${label} must be a non-empty array`);
  const ids = new Set();
  let failed = 0;
  for (const item of items) {
    const id = clean(item?.id).toLowerCase();
    const status = clean(item?.status).toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/u.test(id) || ids.has(id)) fail(`${label} IDs must be unique lowercase IDs`);
    if (!["pass", "fail", "blocked", "waived"].includes(status)) fail(`${label} ${id} has invalid status`);
    if (!clean(item?.evidence)) fail(`${label} ${id} requires evidence`);
    if (status === "waived" && (label === "journeys" || nonWaivable.has(id))) fail(`${label} ${id} cannot be waived`);
    if (["fail", "blocked"].includes(status)) failed += 1;
    ids.add(id);
  }
  if (expectedIds) {
    const missing = expectedIds.filter((id) => !ids.has(id));
    const extra = [...ids].filter((id) => !expectedIds.includes(id));
    if (missing.length || extra.length) fail(`${label} IDs mismatch; missing=${missing.join(",") || "none"}; extra=${extra.join(",") || "none"}`);
  }
  return { failed, statuses: items.map((item) => clean(item.status).toLowerCase()) };
}

const journeys = validateChecks(report.journeys, "journeys");
const sanity = validateChecks(report.sanity, "sanity", sanityIds);
if (!Array.isArray(report.artifacts) || report.artifacts.length === 0) fail("artifacts must be a non-empty array");
for (const artifact of report.artifacts) {
  if (!clean(artifact?.type) || !clean(artifact?.path) || !clean(artifact?.evidence)) fail("every artifact requires type, path, and evidence");
}

if (bootstrapStatus !== "pass") {
  if (result !== "blocked") fail("a failed bootstrap must produce result=blocked");
  if ([...journeys.statuses, ...sanity.statuses].some((status) => status !== "blocked")) fail("all dependent checks must be blocked after bootstrap failure; do not cascade execution");
} else {
  const derived = journeys.failed + sanity.failed > 0 ? "fail" : "pass";
  if (result !== derived) fail(`result must be ${derived} for the recorded check statuses`);
}

console.log(JSON.stringify({
  valid: true,
  file,
  sha256: createHash("sha256").update(source).digest("hex"),
  attempt: report.attempt,
  candidateRevision: report.candidateRevision,
  result,
  elapsedSeconds,
  executionAttempts: report.executionAttempts,
  failedChecks: journeys.failed + sanity.failed,
}, null, 2));
