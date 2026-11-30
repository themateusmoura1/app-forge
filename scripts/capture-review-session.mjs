#!/usr/bin/env node

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { buildReviewerProvenance } from "./reviewer-provenance.mjs";

function fail(message) {
  console.error(`AppForge reviewer provenance error: ${message}`);
  process.exit(1);
}

function parseArgs(tokens) {
  const values = {};
  for (let index = 0; index < tokens.length; index += 2) {
    const key = tokens[index];
    const value = tokens[index + 1];
    if (!key?.startsWith("--") || !value || value.startsWith("--")) fail("arguments must be --key value pairs");
    values[key.slice(2)] = value;
  }
  return values;
}

const args = parseArgs(process.argv.slice(2));
const root = resolve(args.root || "");
if (!args.root || !isAbsolute(root) || !existsSync(root)) fail("--root must be an existing project root");
const attempt = Number(args.attempt);
const phase = String(args.phase || "").toLowerCase();
if (!Number.isInteger(attempt) || attempt < 1 || !["charter", "verdict"].includes(phase)) fail("--attempt and --phase charter|verdict are required");

let state;
try {
  state = JSON.parse(readFileSync(resolve(root, "appforge", "progress.json"), "utf8"));
} catch (error) {
  fail(`cannot read AppForge state: ${error.message}`);
}

const artifact = resolve(root, args.artifact || `appforge/reviews/attempt-${attempt}${phase === "charter" ? "-charter" : ""}.json`);
const reviews = resolve(root, "appforge", "reviews");
if (!artifact.startsWith(`${reviews}${sep}`)) fail("reviewer artifact must be inside appforge/reviews");
const output = resolve(root, args.output || `appforge/reviews/attempt-${attempt}-${phase}-session.json`);
if (!output.startsWith(`${reviews}${sep}`)) fail("provenance output must be inside appforge/reviews");

try {
  const requestedModel = String(state.forgeConfig?.resolved?.roles?.reviewer?.model || "").trim();
  if (!state.forgeConfig?.legacy && !requestedModel) {
    fail("resolved forge config is missing the requested reviewer model");
  }
  const record = buildReviewerProvenance({
    reviewer: state.roles?.reviewer,
    requestedModel,
    sessionKey: args["session-key"],
    attempt,
    phase,
    artifactPath: artifact,
    candidateRevision: args["candidate-revision"],
  });
  record.artifact.path = relative(root, artifact).split(sep).join("/");
  const temporary = `${output}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  renameSync(temporary, output);
  console.log(JSON.stringify({
    path: relative(root, output).split(sep).join("/"),
    reviewer: record.reviewer,
    requestedModel: record.requestedModel,
    provider: record.session.provider,
    model: record.session.model,
    runtimeMs: record.session.runtimeMs,
    usage: record.usage,
  }, null, 2));
} catch (error) {
  fail(error.message);
}
