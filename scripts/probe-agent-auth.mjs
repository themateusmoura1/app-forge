#!/usr/bin/env node

import { spawnSync as runChildProcess } from "node:child_process";

function fail(message) {
  console.error(`AppForge auth preflight failed: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) fail(`unexpected argument ${token}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) fail(`missing value for ${token}`);
    values[token.slice(2)] = value;
    index += 1;
  }
  return values;
}

function containsExpected(value, expected) {
  if (typeof value === "string") return value.trim() === expected;
  if (Array.isArray(value)) return value.some((item) => containsExpected(item, expected));
  if (value && typeof value === "object") return Object.values(value).some((item) => containsExpected(item, expected));
  return false;
}

const args = parseArgs(process.argv.slice(2));
const agent = String(args.agent || "satoru").trim();
const expected = "APPFORGE_AUTH_OK";
const timeoutSeconds = Number(args["timeout-seconds"] || 45);
if (!/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(agent)) fail("--agent must be a valid OpenClaw agent id");
if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 10 || timeoutSeconds > 120) fail("--timeout-seconds must be between 10 and 120");

const openclaw = process.env.OPENCLAW_BIN || "openclaw";
const sessionKey = `agent:${agent}:appforge-auth-preflight-${Date.now()}`;
const result = runChildProcess(openclaw, [
  "agent",
  "--agent", agent,
  "--session-key", sessionKey,
  "--message", `Authentication preflight only. Reply exactly ${expected}.`,
  "--thinking", "off",
  "--timeout", String(timeoutSeconds),
  "--json",
], {
  encoding: "utf8",
  env: process.env,
  timeout: (timeoutSeconds + 10) * 1000,
});
if (result.status !== 0) {
  fail(String(result.stderr || result.stdout || result.error?.message || `OpenClaw exited ${result.status}`).replace(/\s+/gu, " ").trim().slice(0, 500));
}

let payload;
try {
  payload = JSON.parse(result.stdout);
} catch (error) {
  fail(`OpenClaw returned invalid JSON: ${error.message}`);
}
if (!containsExpected(payload, expected)) fail(`agent ${agent} returned successfully but did not produce the expected auth receipt`);
process.stdout.write(`${JSON.stringify({ status: "healthy", agent, sessionKey })}\n`);
