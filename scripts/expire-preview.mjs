#!/usr/bin/env node

import { spawnSync as runChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function fail(message) {
  console.error(`AppForge preview expiry error: ${message}`);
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

const args = parseArgs(process.argv.slice(2));
const unit = String(args.unit || "").trim();
const root = resolve(args.root || ".");
if (!/^[A-Za-z0-9_.@:-]+\.service$/u.test(unit)) fail("--unit must be an exact user service name");
if (!isAbsolute(root) || !existsSync(root)) fail("--root must be an existing absolute project path");

const stoppedAt = new Date().toISOString();
const stop = runChildProcess("systemctl", ["--user", "stop", unit], { encoding: "utf8", timeout: 30000 });
if (stop.status !== 0) fail(stop.stderr || stop.stdout || `systemctl exited ${stop.status}`);

const previewDir = join(root, "appforge", "preview");
const reportPath = join(previewDir, "expiry.json");
mkdirSync(previewDir, { recursive: true });
const report = { schemaVersion: 1, status: "expired", unit, stoppedAt, root };
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

const statePath = join(root, "appforge", "progress.json");
if (existsSync(statePath)) {
  let state;
  try {
    state = JSON.parse(readFileSync(statePath, "utf8"));
  } catch (error) {
    fail(`cannot inspect ${statePath}: ${error.message}`);
  }
  if (state.status === "awaiting_user_test" && state.previewVerification?.status === "live") {
    const stateTool = resolve(dirname(fileURLToPath(import.meta.url)), "state.mjs");
    const update = runChildProcess(process.execPath, [
      stateTool,
      "preview-expired",
      "--root", root,
      "--service-unit", unit,
      "--message", "The temporary Expo preview reached its retention limit and was stopped; the candidate remains available to refresh",
    ], {
      encoding: "utf8",
      env: { ...process.env, APPFORGE_CHATGPT_USAGE: "off" },
      timeout: 30000,
    });
    if (update.status !== 0) fail(update.stderr || update.stdout || `state update exited ${update.status}`);
  }
}

process.stdout.write(`${JSON.stringify(report)}\n`);
