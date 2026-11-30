import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { spawnSync as runChildProcess } from "node:child_process";

const stateTool = join(dirname(fileURLToPath(import.meta.url)), "state.mjs");
const fastChecklist = [
  "--small", "on",
  "--reversible", "on",
  "--objective", "on",
  "--non-sensitive", "on",
  "--single-flow", "on",
  "--no-subjective", "on",
];

function route(root, selectedRoute, request) {
  return runChildProcess(process.execPath, [
    stateTool,
    "route",
    "--root", root,
    "--route", selectedRoute,
    "--request", request,
    "--summary", "Test route",
    "--reason", "Route policy regression test",
    ...(selectedRoute === "FAST" ? fastChecklist : []),
  ], {
    encoding: "utf8",
    env: { ...process.env, APPFORGE_CHATGPT_USAGE: "off" },
    timeout: 10000,
  });
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "appforge-route-policy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("honours an explicit no-LOOP microphone request as FAST", (t) => {
  const root = fixture(t);
  const request = "Remove the 2 minute recording privacy limit. Remove the limit entirely, no need to go for a loop.";
  const result = route(root, "FAST", request);
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(readFileSync(join(root, "appforge", "route.json"), "utf8"));
  assert.equal(receipt.route, "FAST");
  assert.equal(receipt.explicitRouteIntent, "fast");
  assert.ok(receipt.loopSignals.includes("native-capability"));
});

test("rejects silently escalating an explicit no-LOOP request", (t) => {
  const root = fixture(t);
  const result = route(root, "LOOP", "Remove the microphone timer; don't run the loop.");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /explicitly selects FAST\/no review/);
});

test("routes small existing-app native adjustments FAST by default", (t) => {
  const root = fixture(t);
  const result = route(root, "FAST", "Change the existing microphone timer from two minutes to fifteen minutes.");
  assert.equal(result.status, 0, result.stderr);
});

test("rejects LOOP ceremony for a small request without user opt-in", (t) => {
  const root = fixture(t);
  const result = route(root, "LOOP", "Change one settings label from Save to Done.");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /requires an explicit user request/);
});

test("accepts an explicit AppForge LOOP request", (t) => {
  const root = fixture(t);
  const result = route(root, "LOOP", "Run this navigation change through the AppForge loop.");
  assert.equal(result.status, 0, result.stderr);
});

test("requires LOOP for a major app rewrite unless the user explicitly overrides it", (t) => {
  const loopRoot = fixture(t);
  const loop = route(loopRoot, "LOOP", "Rewrite the entire app navigation and authentication system.");
  assert.equal(loop.status, 0, loop.stderr);

  const fastRoot = fixture(t);
  const fast = route(fastRoot, "FAST", "Rewrite the entire app navigation and authentication system.");
  assert.equal(fast.status, 1);
  assert.match(fast.stderr, /scope is major/);
});


test("configure reopens untouched required intake when a pre-build run becomes one-shot", (t) => {
  const root = fixture(t);
  const routed = route(root, "LOOP", "Build a new reading app through the AppForge loop.");
  assert.equal(routed.status, 0, routed.stderr);

  const invoke = (command, args) => runChildProcess(process.execPath, [
    stateTool,
    command,
    "--root", root,
    ...args,
  ], {
    encoding: "utf8",
    env: { ...process.env, APPFORGE_CHATGPT_USAGE: "off" },
    timeout: 10000,
  });

  let result = invoke("init", [
    "--route", "LOOP",
    "--preset", "custom",
    "--summary", "Test route",
    "--inspiration-screenshots", "ask",
    "--notify", "off",
  ]);
  assert.equal(result.status, 0, result.stderr);

  let state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.intake.required, false);
  assert.equal(state.intake.status, "skipped");

  result = invoke("configure", [
    "--preset", "one-shot-app",
    "--message", "Restore required new-app intake",
    "--notify", "off",
  ]);
  assert.equal(result.status, 0, result.stderr);

  state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.run.preset, "one-shot-app");
  assert.equal(state.intake.required, true);
  assert.equal(state.intake.status, "pending");
  assert.equal(state.phase, "intake");

  result = invoke("update", [
    "--event-type", "intake-started",
    "--message", "Send inspiration or skip",
    "--notify", "off",
  ]);
  assert.equal(result.status, 0, result.stderr);
});

test("init prefers project forge.yaml and persists the resolved config", (t) => {
  const root = fixture(t);
  const routed = route(root, "LOOP", "Run this navigation change through the AppForge loop.");
  assert.equal(routed.status, 0, routed.stderr);

  const template = readFileSync(join(dirname(stateTool), "..", "templates", "forge.yaml"), "utf8")
    .replace("model: anthropic/claude-opus-5\n  assets:", "model: anthropic/claude-sonnet-4-5\n  assets:");
  writeFileSync(join(root, "appforge", "forge.yaml"), template, "utf8");
  const initialised = runChildProcess(process.execPath, [
    stateTool,
    "init",
    "--root", root,
    "--route", "LOOP",
    "--preset", "custom",
    "--summary", "Test route",
    "--notify", "off",
  ], {
    encoding: "utf8",
    env: { ...process.env, APPFORGE_CHATGPT_USAGE: "off" },
    timeout: 10000,
  });
  assert.equal(initialised.status, 0, initialised.stderr);
  const state = JSON.parse(readFileSync(join(root, "appforge", "progress.json"), "utf8"));
  assert.equal(state.forgeConfig.source, "project");
  assert.equal(state.forgeConfig.sourcePath, "appforge/forge.yaml");
  assert.equal(state.forgeConfig.resolved.roles.reviewer.model, "anthropic/claude-sonnet-4-5");
  assert.equal(state.run.reviewPolicy, "reviewer-owned-black-box");
  assert.equal(state.run.reviewDepth, "targeted");
});
